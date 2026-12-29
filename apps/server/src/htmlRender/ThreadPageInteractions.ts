import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_PAGE_MESSAGE_ID_PREFIX,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  ThreadPageInteractionError,
  type ThreadPageInteractInput,
  type ThreadPageState,
} from "@t3tools/contracts/threadPage";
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
import { forkParked } from "../serverActivation.ts";
import * as HtmlRender from "./HtmlRender.ts";
import {
  applyAcks,
  applyConcierge,
  beginFlush,
  completeFlush,
  failFlush,
  hasPending,
  prunePatches,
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
      /** The batch being answered; an item the reader has since followed up on is left alone. */
      batchId?: string,
    ) => Effect.Effect<
      {
        readonly updated: ReadonlyArray<string>;
        readonly unknown: ReadonlyArray<string>;
        readonly stale: ReadonlyArray<string>;
      },
      ThreadPageInteractionError
    >;
    /** Threads holding an interaction the concierge has not seen. */
    readonly awaitingConcierge: Queue.Dequeue<ThreadId>;
    readonly conciergeTurn: (
      threadId: ThreadId,
    ) => Effect.Effect<ConciergeTurn | undefined, ThreadPageInteractionError>;
    readonly completeConciergeTurn: (
      threadId: ThreadId,
      turn: ConciergeTurn,
      outcome: ConciergeOutcome | "failed",
    ) => Effect.Effect<void, ThreadPageInteractionError>;
  }
>()("t3/htmlRender/ThreadPageInteractions") {}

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
  // Threads already waiting for the concierge, so a burst of taps wakes it once.
  const queued = new Set<ThreadId>();

  const admit = Effect.fn("ThreadPageInteractions.admit")(function* (threadId: ThreadId) {
    const now = yield* Clock.currentTimeMillis;
    for (const [id, times] of recent) {
      if (times.every((at) => now - at >= RATE_WINDOW_MS)) recent.delete(id);
    }
    const window = (recent.get(threadId) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    if (window.length >= RATE_LIMIT) {
      return yield* fail("rate-limited", "Too many interactions at once. Try again in a moment.");
    }
    recent.set(threadId, [...window, now]);
  });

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
          const stored = readStoredPage(state);
          // An item the page stopped marking loses its changes for good, even if the id returns.
          const page = source === undefined ? stored : prunePatches(stored, known);
          const [result, next] = change(page, { declared, known, source, now });
          const kept = next ?? (page === stored ? undefined : page);
          return [
            result,
            kept === undefined ? undefined : writeStoredPage({ ...kept, threadId }),
          ] as const;
        }),
      ),
      Effect.mapError(() => fail("storage", "The thread page's reactions could not be saved.")),
    );

  const view = (page: StoredPage, context: PageContext) =>
    viewState(page, context.declared, context.now);

  const read = (threadId: ThreadId) =>
    modify(threadId, (page, context) => [{ page, context }, undefined] as const);

  const sendBatch = Effect.fn("ThreadPageInteractions.sendBatch")(function* (
    threadId: ThreadId,
    seen: ReadonlySet<string> | undefined,
  ) {
    const begun = yield* modify(threadId, (page, context) => {
      const next = beginFlush(page, context.declared, THREAD_PAGE_ACK_TOOL_NAME, seen);
      return [
        next?.flushing === undefined
          ? undefined
          : { flushing: next.flushing, retried: page.flushing !== undefined },
        next === page ? undefined : next,
      ] as const;
    });
    if (begun === undefined) return "nothing" as const;
    const { flushing } = begun;
    const sent = yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:thread-page:${threadId}:${flushing.batchId}`),
        messageId: MessageId.make(
          `${THREAD_PAGE_MESSAGE_ID_PREFIX}${threadId}:${flushing.batchId}`,
        ),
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
      yield* modify(threadId, (page) => [undefined, failFlush(page)] as const);
      return "failed" as const;
    }
    yield* modify(
      threadId,
      (page, context) => [undefined, completeFlush(page, context.now)] as const,
    );
    return begun.retried ? ("retried" as const) : ("sent" as const);
  });

  /**
   * Sends what is asked for. A batch left over from a failed send goes first under its own id;
   * only then is there room for the one this call is about.
   */
  const flushOnce = Effect.fn("ThreadPageInteractions.flushOnce")(function* (
    threadId: ThreadId,
    seen?: ReadonlySet<string>,
  ) {
    const first = yield* sendBatch(threadId, seen);
    if (first !== "retried") return first === "sent";
    return (yield* sendBatch(threadId, seen)) !== "failed";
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

  // A page promises to send itself, also when the server stopped in between and nobody opens it.
  yield* forkParked(
    htmlRender.threadPageStates.pipe(
      Effect.flatMap((states) =>
        Effect.forEach(states, (raw) => {
          const page = readStoredPage(raw);
          return page.threadId !== undefined && hasPending(page)
            ? armAutoSend(page.threadId)
            : Effect.void;
        }),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("thread pages with unsent reactions could not be read", { cause }),
      ),
    ),
  );

  const wakeConcierge = (threadId: ThreadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      queued.add(threadId);
      return Queue.offer(awaitingConcierge, threadId).pipe(Effect.asVoid);
    });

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
    yield* admit(threadId);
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
      yield* wakeConcierge(threadId);
      if (outcome.state.pending > 0) yield* armAutoSend(threadId);
    }
    return outcome.state;
  });

  const flush = Effect.fn("ThreadPageInteractions.flush")(function* (threadId: ThreadId) {
    yield* admit(threadId);
    yield* flushes.withLock(threadId, flushOnce(threadId));
    return yield* state(threadId);
  });

  const ack = Effect.fn("ThreadPageInteractions.ack")(function* (
    threadId: ThreadId,
    acks: ReadonlyArray<ThreadPageAck>,
    batchId?: string,
  ) {
    return yield* modify(threadId, (page, context) => {
      const applied = applyAcks(
        page,
        acks,
        new Set([...context.known, THREAD_PAGE_WHOLE_PAGE_ITEM_ID]),
        batchId,
      );
      return [
        { updated: applied.updated, unknown: applied.unknown, stale: applied.stale },
        applied.updated.length === 0 ? undefined : applied.page,
      ] as const;
    });
  });

  const conciergeTurn = Effect.fn("ThreadPageInteractions.conciergeTurn")(function* (
    threadId: ThreadId,
  ) {
    // From here on a new interaction wakes the concierge again, since this read may miss it.
    queued.delete(threadId);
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
    function* (threadId: ThreadId, turn: ConciergeTurn, outcome: ConciergeOutcome | "failed") {
      const forward = yield* modify(threadId, (page, context) => {
        const next = applyConcierge(page, turn, outcome, context.declared, context.now);
        // The same page when the reader has overtaken the concierge, which is then asked again.
        return [next !== page && outcome !== "failed" && outcome.forwardNow, next] as const;
      });
      if (forward) {
        // Up to what the concierge was asked: an interaction that arrived since gets its own decision.
        const asked = new Set(turn.events.map((event) => event.id));
        yield* flushes.withLock(threadId, flushOnce(threadId, asked));
      }
      const { page, context } = yield* read(threadId);
      if (view(page, context).pending > 0) yield* armAutoSend(threadId);
      if (unansweredEvents(page, context.now).length > 0) yield* wakeConcierge(threadId);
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
