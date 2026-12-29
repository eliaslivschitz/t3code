// oxlint-disable effecttsgo/global-date, effecttsgo/global-random, effecttsgo/global-timers -- Runs in the client beside the page, outside an Effect runtime.
import {
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  type ThreadPageInteraction,
  type ThreadPageItemState,
  type ThreadPageSpeech,
  type ThreadPageState,
} from "@t3tools/contracts/threadPage";
import type { ThreadPageRequest, ThreadPageShown } from "@t3tools/shared/threadPage";

import { squashAtomCommandFailure, type AtomCommandResult } from "./state/runtime.ts";

export interface ThreadPageSpeechSource {
  /** What was heard for this interaction; taking it marks that speech as used. */
  readonly take: (heldMs: number | undefined) => Promise<ThreadPageSpeech | undefined>;
  /** Gives back speech whose interaction the server did not take. */
  readonly restore: (speech: ThreadPageSpeech) => void;
}

export interface ThreadPageRelayOptions {
  /** Names the page, the same for every view of it. */
  readonly key: string;
  readonly read: () => Promise<AtomCommandResult<ThreadPageState, unknown>>;
  readonly interact: (
    interaction: ThreadPageInteraction,
    speech: ThreadPageSpeech | undefined,
  ) => Promise<AtomCommandResult<ThreadPageState, unknown>>;
  readonly flush: () => Promise<AtomCommandResult<ThreadPageState, unknown>>;
  readonly speech: ThreadPageSpeechSource;
  readonly wait?: (ms: number) => Promise<void>;
  /** Previously saved state shown immediately until the server replies. */
  readonly initialState?: ThreadPageState | null;
  /** Called whenever the server returns a new state revision. */
  readonly onState?: (state: ThreadPageState) => void;
}

export interface ThreadPageRelay {
  readonly subscribe: (listener: () => void) => () => void;
  /** What to post into the page; `null` until there is something to say about it. */
  readonly shown: () => ThreadPageShown | null;
  /** Keep the current document mounted while a reload would submit unfinished text. */
  readonly editing: () => boolean;
  readonly refresh: () => Promise<void>;
  /** Settles once the server has everything the reader did, or can never take it. */
  readonly request: (request: ThreadPageRequest) => Promise<void>;
  /** The reader closed the page: what they did here goes to the agent without waiting. */
  readonly leave: () => void;
}

interface HeldRelay extends ThreadPageRelay {
  /** Goes on for another view of the same page. */
  readonly adopt: (options: ThreadPageRelayOptions) => void;
  /** Whether it holds something of the reader's that the server does not have yet. */
  readonly unsaved: () => boolean;
}

/** Something the reader did, held until the server has it. */
interface Owed {
  readonly interaction: ThreadPageInteraction;
  /** Taken as the reader acts, so that a wait for the server does not move the words. */
  readonly said: Promise<ThreadPageSpeech | undefined>;
  /** The reader's send; its interaction only carries what they said before it. */
  readonly sends: boolean;
  /** How often the agent's thread did not take that send. */
  refused: number;
}

// Quick at first, then every ten seconds for as long as it takes: until the server has it, what the
// reader did exists only here.
const FIRST_DELAYS_MS = [1_000, 3_000, 8_000];
const DELAY_MS = 10_000;
// About ten minutes, for a thread that may never take a message. The server has the choices by then.
const MAX_REFUSALS = 60;
// Failed tries after which the page says that something is not saved, rather than being saved.
const TRIES_UNTIL_UNSENT = 4;

const UNREAD: ThreadPageState = {
  items: [],
  patches: [],
  pending: 0,
  sendFailed: false,
  awaiting: false,
  revision: "",
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const newId = () => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

/** A page that is gone, or an item it no longer has, will not come back on a retry. */
const isFinal = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "reason" in error &&
  (error.reason === "unknown-item" || error.reason === "no-page");

/** The server's items with the answers still on their way to it, for a page that loads meanwhile. */
const withAnswers = (
  items: ReadonlyArray<ThreadPageItemState>,
  owed: ReadonlyArray<ThreadPageInteraction>,
) => {
  const answers = new Map<string, string>();
  for (const { itemId, kind, value } of owed) if (kind === "answer") answers.set(itemId, value);
  const known = new Set(items.map(({ itemId }) => itemId));
  const added = [...answers.keys()].filter((itemId) => !known.has(itemId));
  const blank = { emoji: [], comments: [], thinking: false, failed: false, pending: false };
  return [...items, ...added.map((itemId) => ({ itemId, ...blank }))].map((item) => {
    const answer = answers.get(item.itemId);
    return answer === undefined ? item : { ...item, answer };
  });
};

/** Relays that still owe the server something: a page opened again goes on from there. */
const owing = new Map<string, HeldRelay>();

/** Whether a restart of the app would lose something the reader did on a thread page. */
export const holdsThreadPageAnswers = () => [...owing.values()].some((relay) => relay.unsaved());

/**
 * Stands between a thread page and the server: it carries what the reader does there, one request
 * at a time in the reader's order, and holds what the page shows about it. The page only names
 * items; the caller's commands supply the thread. Whatever the server did not take is kept and
 * tried again under the same id, also after the page was closed.
 */
function createThreadPageRelay(options: ThreadPageRelayOptions): HeldRelay {
  const { key, wait = sleep } = options;
  let commands = options;
  const listeners = new Set<() => void>();
  let served: ThreadPageState | null = options.initialState ?? null;
  let shown: ThreadPageShown | null = null;
  let autoSendAt: number | undefined;
  let owed: ReadonlyArray<Owed> = [];
  let tries = 0;
  let working: Promise<void> | null = null;
  let wake = () => {};
  /** Items the server no longer finds on the page. */
  const gone = new Set<string>();
  /** What the reader was last seen typing, by kind and item, until the page reports it as done. */
  const drafts = new Map<string, ThreadPageInteraction>();
  const editing = () => drafts.size > 0;
  /** How far down the page the reader is. */
  let place = 0;
  // Set by what the reader did here since the last send, so only that is sent as they leave.
  let acted = false;
  let asked = 0;
  let applied = 0;

  const buildShown = (): ThreadPageShown => {
    const state = served ?? UNREAD;
    const interactions = owed.filter(({ sends }) => !sends).map(({ interaction }) => interaction);
    const itemIds = [...new Set(interactions.map(({ itemId }) => itemId))];
    const sends = interactions.length < owed.length;
    const failing = tries >= TRIES_UNTIL_UNSENT;
    return {
      ...state,
      items: withAnswers(state.items, interactions),
      ...(served === null ? { unread: true } : {}),
      ...(autoSendAt === undefined ? {} : { autoSendAt }),
      unsent: failing ? itemIds : [],
      inFlight: failing ? [] : itemIds,
      queued: interactions.map(({ id }) => id),
      gone: [...gone],
      sending: sends && !failing,
      sendsOnLeave: acted,
      sendFailed: state.sendFailed || (sends && failing && state.pending > 0),
      place,
    };
  };

  if (served !== null) {
    autoSendAt = served.autoSendInMs === undefined ? undefined : Date.now() + served.autoSendInMs;
    shown = buildShown();
  }

  const publish = () => {
    shown = buildShown();
    for (const listener of listeners) listener();
  };

  /** Replies can land out of order; an older one says nothing new and is dropped. */
  const accept = (order: number, state: ThreadPageState) => {
    if (order < applied) return false;
    applied = order;
    if (served?.revision !== state.revision) {
      served = state;
      autoSendAt = state.autoSendInMs === undefined ? undefined : Date.now() + state.autoSendInMs;
      commands.onState?.(state);
      publish();
    }
    return true;
  };

  const refresh = async () => {
    const order = (asked += 1);
    const result = await commands.read();
    if (result._tag === "Success") {
      accept(order, result.value);
      // The server is there, so what it is owed need not wait out its delay.
      wake();
    }
  };

  /** `null` once the server took it, otherwise why it did not. */
  const call = async (run: ThreadPageRelayOptions["flush"]) => {
    const order = (asked += 1);
    const result = await run();
    if (result._tag !== "Success") return { error: squashAtomCommandFailure(result) };
    // The dropped reply was the one that knew of this request, so ask again before moving on.
    if (!accept(order, result.value)) await refresh();
    return null;
  };

  const deliver = async (next: Owed) => {
    const { interaction, sends } = next;
    const words = await next.said;
    if (!sends || words !== undefined) {
      const failure = await call(() => commands.interact(interaction, words));
      if (failure !== null) return failure;
    }
    if (!sends) return null;
    const failure = await call(commands.flush);
    // The server answers also when the agent's thread did not take the message.
    if (failure !== null || served?.sendFailed !== true) return failure;
    next.refused += 1;
    // Given up, the page goes on saying that it was not sent, and offers to send it again.
    return next.refused < MAX_REFUSALS ? { error: undefined } : null;
  };

  // Oldest first, but a send that did not get through goes after what the reader did since: they
  // may have taken back what it was to send.
  const nextOwed = () => owed.find(({ sends }) => !sends) ?? owed[0];

  const work = async () => {
    owing.set(key, relay);
    for (let next = nextOwed(); next !== undefined; next = nextOwed()) {
      const failure = await deliver(next);
      const final = failure !== null && isFinal(failure.error);
      if (failure === null || final) {
        owed = owed.filter((held) => held !== next);
        tries = 0;
        if (final && !next.sends) gone.add(next.interaction.itemId);
        publish();
        const words = final ? await next.said : undefined;
        if (words !== undefined) commands.speech.restore(words);
        if (final) await refresh();
        continue;
      }
      const delay = FIRST_DELAYS_MS[tries] ?? DELAY_MS;
      tries += 1;
      if (tries === TRIES_UNTIL_UNSENT) publish();
      const woken = new Promise<void>((resolve) => {
        wake = resolve;
      });
      await Promise.race([wait(delay), woken]);
    }
    working = null;
    if (owing.get(key) === relay) owing.delete(key);
  };

  const add = (interaction: ThreadPageInteraction, heldMs: number | undefined, sends: boolean) => {
    const said = commands.speech.take(heldMs).catch(() => undefined);
    owed = [...owed, { interaction, said, sends, refused: 0 }];
  };

  /** Delivers what is owed, without waiting out a delay. */
  const start = () => {
    tries = 0;
    wake();
    working ??= work();
    publish();
    return working;
  };

  const interact = (interaction: ThreadPageInteraction, heldMs: number | undefined) => {
    const { id, itemId, kind } = interaction;
    acted = true;
    // Taking an answer back takes back what was typed over it too.
    drafts.delete(`${kind === "clear" ? "answer" : kind} ${itemId}`);
    gone.delete(itemId);
    // The page repeats an interaction to have it tried again.
    if (!owed.some((held) => held.interaction.id === id)) add(interaction, heldMs, false);
    return start();
  };

  const saveDrafts = () => {
    const hadDrafts = editing();
    for (const draft of drafts.values()) {
      const item = shown?.items.find(({ itemId }) => itemId === draft.itemId);
      // Typed and taken back to what is saved already: there is nothing new to tell.
      const before = draft.kind === "answer" ? (item?.answer ?? "") : "";
      if (draft.value !== before) void interact(draft, undefined);
    }
    drafts.clear();
    if (hadDrafts) for (const listener of listeners) listener();
  };

  const flush = () => {
    saveDrafts();
    // Everything the reader did so far is ahead of this, so it goes with it.
    acted = false;
    if (owed.at(-1)?.sends !== true) {
      const itemId = THREAD_PAGE_WHOLE_PAGE_ITEM_ID;
      add({ id: newId(), itemId, kind: "tap", value: "" }, undefined, true);
    }
    return start();
  };

  const relay: HeldRelay = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    shown: () => shown,
    editing,
    refresh,
    request: async (request) => {
      if (request.type === "interact") await interact(request.interaction, request.heldMs);
      else if (request.type === "draft") {
        const { kind, itemId, value } = request.interaction;
        const key = `${kind} ${itemId}`;
        const wasEditing = editing();
        if (kind === "comment" && !value) drafts.delete(key);
        else drafts.set(key, request.interaction);
        if (wasEditing !== editing()) for (const listener of listeners) listener();
      } else if (request.type === "place") place = request.y;
      else if (request.type === "flush") await flush();
      else if (request.type === "ready") {
        // A page that loaded again knows of nothing before, the words the reader was in the middle
        // of included, and what it shows need not have moved since.
        if (request.loaded !== false && shown !== null) {
          // On the phone an older server's script asks beside the app's own, also amid the typing.
          if (request.loaded === true) saveDrafts();
          publish();
        }
        await refresh();
      }
    },
    leave: () => {
      saveDrafts();
      if (acted && (owed.length > 0 || (served?.pending ?? 0) > 0)) void flush();
    },
    adopt: (next) => {
      commands = next;
    },
    unsaved: () => owed.some(({ sends }) => !sends),
  };
  return relay;
}

/** The relay for a page that is opening: the one from before while it still owes the server. */
export function openThreadPageRelay(options: ThreadPageRelayOptions): ThreadPageRelay {
  const held = owing.get(options.key);
  held?.adopt(options);
  return held ?? createThreadPageRelay(options);
}
