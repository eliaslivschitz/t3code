import {
  CommandId,
  MessageId,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  ThreadPageInteractionError,
  type ThreadId,
  type ThreadPageInteractInput,
  type ThreadPageState,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  THREAD_PAGE_ACK_TOOL_NAME,
  parseThreadPageItems,
  type ThreadPageItemDeclaration,
} from "@t3tools/shared/threadPage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as HtmlRender from "./HtmlRender.ts";
import {
  applyAcks,
  applyConcierge,
  beginFlush,
  completeFlush,
  readStoredPage,
  recordInteraction,
  unansweredEvents,
  viewState,
  writeStoredPage,
  type ConciergeOutcome,
  type StoredEvent,
  type StoredPage,
  type ThreadPageAck,
} from "./threadPageState.ts";

const RATE_WINDOW_MS = 10_000;
const RATE_LIMIT = 40;
const MAX_PAGE_TITLE_CHARS = 200;

export interface ConciergeTurn {
  readonly events: ReadonlyArray<StoredEvent>;
  readonly page: StoredPage;
  readonly declared: ReadonlyArray<ThreadPageItemDeclaration>;
  readonly title: string | undefined;
}

export class ThreadPageInteractions extends Context.Service<
  ThreadPageInteractions,
  {
    readonly state: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadPageState, ThreadPageInteractionError>;
    /** Records the interaction and wakes the concierge; the reply arrives in a later state. */
    readonly interact: (
      input: ThreadPageInteractInput,
    ) => Effect.Effect<ThreadPageState, ThreadPageInteractionError>;
    /**
     * Sends everything not yet sent as one message queued behind the thread's running turn. A
     * failed send keeps its batch, so the next call sends the same message under the same id.
     */
    readonly flush: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadPageState, ThreadPageInteractionError>;
    readonly ack: (
      threadId: ThreadId,
      acks: ReadonlyArray<ThreadPageAck>,
    ) => Effect.Effect<
      { readonly updated: ReadonlyArray<string>; readonly unknown: ReadonlyArray<string> },
      ThreadPageInteractionError
    >;
    /** Threads holding an interaction the concierge has not seen. */
    readonly awaitingConcierge: Queue.Dequeue<ThreadId>;
    readonly conciergeTurn: (
      threadId: ThreadId,
    ) => Effect.Effect<ConciergeTurn | undefined, ThreadPageInteractionError>;
    readonly completeConciergeTurn: (
      threadId: ThreadId,
      eventIds: ReadonlyArray<string>,
      outcome: ConciergeOutcome | "failed",
    ) => Effect.Effect<void, ThreadPageInteractionError>;
  }
>()("t3/htmlRender/ThreadPageInteractions") {}

// Names a batch by what is in it, so sending the same interactions twice is one command.
const fingerprint = (text: string) => {
  let low = 0x811c9dc5;
  let high = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    low = Math.imul(low ^ code, 0x01000193);
    high = Math.imul(high ^ code, 0x811c9dc5) + index;
  }
  return [low, high].map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
};

const pageTitle = (source: string) => {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(source)?.[1]?.replace(/\s+/g, " ").trim();
  return title ? title.slice(0, MAX_PAGE_TITLE_CHARS) : undefined;
};

const fail = (reason: ThreadPageInteractionError["reason"], message: string) =>
  new ThreadPageInteractionError({ reason, message });

const make = Effect.gen(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const awaitingConcierge = yield* Queue.unbounded<ThreadId>();
  const autoSends = yield* FiberMap.make<ThreadId>();
  const flushes = yield* KeyedLock.make<ThreadId>();
  const recent = new Map<ThreadId, ReadonlyArray<number>>();

  interface PageContext {
    readonly declared: ReadonlyArray<ThreadPageItemDeclaration>;
    readonly known: ReadonlySet<string>;
    readonly source: string | undefined;
    readonly now: number;
  }

  /** `change` returns its result and, when the page's state moved, the state to store. */
  const modify = <A>(
    threadId: ThreadId,
    change: (page: StoredPage, context: PageContext) => readonly [A, StoredPage | undefined],
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        htmlRender.modifyThreadPageState(threadId, ({ state, source }) => {
          const declared = source === undefined ? [] : parseThreadPageItems(source);
          const known = new Set(declared.map((item) => item.id));
          const [result, next] = change(readStoredPage(state), { declared, known, source, now });
          return [result, next === undefined ? undefined : writeStoredPage(next)] as const;
        }),
      ),
      Effect.mapError(() => fail("storage", "The thread page's reactions could not be saved.")),
    );

  const view = (page: StoredPage, context: PageContext) =>
    viewState(page, context.declared, context.now);

  const read = (threadId: ThreadId) =>
    modify(threadId, (page, context) => [{ page, context }, undefined] as const);

  const flushOnce = Effect.fn("ThreadPageInteractions.flushOnce")(function* (threadId: ThreadId) {
    const flushing = yield* modify(threadId, (page, context) => {
      const begun = beginFlush(page, context.declared, THREAD_PAGE_ACK_TOOL_NAME, fingerprint);
      return [begun?.flushing, begun === page ? undefined : begun] as const;
    });
    if (flushing === undefined) return false;
    const sent = yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:thread-page:${threadId}:${flushing.batchId}`),
        messageId: MessageId.make(`thread-page:${threadId}:${flushing.batchId}`),
        threadId,
        text: flushing.text,
        attachments: [],
        // The reader's own input, relayed for them: no "not the user" note in front of it.
        createdBy: "user",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      })
      .pipe(Effect.result);
    if (sent._tag === "Failure") {
      yield* Effect.logWarning("thread page reactions could not be sent", {
        threadId,
        batchId: flushing.batchId,
        cause: sent.failure,
      });
      yield* modify(threadId, (page) => [undefined, { ...page, sendFailed: true }] as const);
      return false;
    }
    yield* modify(
      threadId,
      (page, context) => [undefined, completeFlush(page, context.now)] as const,
    );
    return true;
  });

  // The idle clock lives in the sidecar, so a restart or a new interaction only moves the time
  // this loop reads next; it never needs interrupting.
  const autoSend = Effect.fn("ThreadPageInteractions.autoSend")(function* (threadId: ThreadId) {
    while (true) {
      const { page, context } = yield* read(threadId);
      const dueIn = view(page, context).autoSendInMs;
      if (dueIn === undefined || page.sendFailed) return;
      if (dueIn > 0) {
        yield* Effect.sleep(dueIn);
        continue;
      }
      if (!(yield* flushes.withLock(threadId, flushOnce(threadId)))) return;
    }
  });

  const armAutoSend = (threadId: ThreadId) =>
    FiberMap.run(autoSends, threadId, autoSend(threadId).pipe(Effect.ignore), {
      onlyIfMissing: true,
    }).pipe(Effect.asVoid);

  const state = Effect.fn("ThreadPageInteractions.state")(function* (threadId: ThreadId) {
    const { page, context } = yield* read(threadId);
    const current = view(page, context);
    if (current.pending > 0) yield* armAutoSend(threadId);
    return current;
  });

  const interact = Effect.fn("ThreadPageInteractions.interact")(function* (
    input: ThreadPageInteractInput,
  ) {
    const { threadId, interaction } = input;
    const now = yield* Clock.currentTimeMillis;
    const window = (recent.get(threadId) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    if (window.length >= RATE_LIMIT) {
      return yield* fail("rate-limited", "Too many interactions at once. Try again in a moment.");
    }
    recent.set(threadId, [...window, now]);
    const outcome = yield* modify<
      "no-page" | "unknown-item" | { readonly state: ThreadPageState; readonly recorded: boolean }
    >(threadId, (page, context) => {
      if (context.source === undefined) return ["no-page", undefined] as const;
      const recorded = recordInteraction(
        page,
        interaction,
        input.speech,
        context.known,
        context.now,
      );
      if (recorded._tag === "UnknownItem") return ["unknown-item", undefined] as const;
      return recorded._tag === "Duplicate"
        ? ([{ state: view(page, context), recorded: false }, undefined] as const)
        : ([{ state: view(recorded.page, context), recorded: true }, recorded.page] as const);
    });
    if (outcome === "no-page") return yield* fail("no-page", "This thread has no page yet.");
    if (outcome === "unknown-item") {
      return yield* fail(
        "unknown-item",
        interaction.itemId === THREAD_PAGE_WHOLE_PAGE_ITEM_ID
          ? "The page did not accept that."
          : "That item is no longer on the page. Reload the page.",
      );
    }
    if (outcome.recorded) {
      yield* Queue.offer(awaitingConcierge, threadId);
      if (outcome.state.pending > 0) yield* armAutoSend(threadId);
    }
    return outcome.state;
  });

  const flush = Effect.fn("ThreadPageInteractions.flush")(function* (threadId: ThreadId) {
    yield* flushes.withLock(threadId, flushOnce(threadId));
    return yield* state(threadId);
  });

  const ack = Effect.fn("ThreadPageInteractions.ack")(function* (
    threadId: ThreadId,
    acks: ReadonlyArray<ThreadPageAck>,
  ) {
    return yield* modify(threadId, (page, context) => {
      const applied = applyAcks(
        page,
        acks,
        new Set([...context.known, THREAD_PAGE_WHOLE_PAGE_ITEM_ID]),
      );
      return [
        { updated: applied.updated, unknown: applied.unknown },
        applied.updated.length === 0 ? undefined : applied.page,
      ] as const;
    });
  });

  const conciergeTurn = Effect.fn("ThreadPageInteractions.conciergeTurn")(function* (
    threadId: ThreadId,
  ) {
    const { page, context } = yield* read(threadId);
    const events = unansweredEvents(page, context.now);
    return events.length === 0
      ? undefined
      : ({
          events,
          page,
          declared: context.declared,
          title: context.source === undefined ? undefined : pageTitle(context.source),
        } satisfies ConciergeTurn);
  });

  const completeConciergeTurn = Effect.fn("ThreadPageInteractions.completeConciergeTurn")(
    function* (
      threadId: ThreadId,
      eventIds: ReadonlyArray<string>,
      outcome: ConciergeOutcome | "failed",
    ) {
      yield* modify(
        threadId,
        (page, context) =>
          [
            undefined,
            applyConcierge(page, eventIds, outcome, context.declared, context.now),
          ] as const,
      );
      if (outcome !== "failed" && outcome.forwardNow) {
        yield* flushes.withLock(threadId, flushOnce(threadId));
      }
    },
  );

  return ThreadPageInteractions.of({
    state,
    interact,
    flush,
    ack,
    awaitingConcierge,
    conciergeTurn,
    completeConciergeTurn,
  });
});

/** One instance for the WebSocket routes, the MCP tools and the concierge: layers memoize by reference. */
export const layer = Layer.effect(ThreadPageInteractions, make).pipe(
  Layer.provide(HtmlRender.layer),
);
