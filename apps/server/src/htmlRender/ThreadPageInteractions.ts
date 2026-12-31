import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_PAGE_MESSAGE_ID_PREFIX,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  ThreadPageInteractionError,
  type ThreadPageInteractInput,
  type ThreadPageState,
} from "@t3tools/contracts/threadPage";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { THREAD_PAGE_ACK_TOOL_NAME, parseThreadPageItems } from "@t3tools/shared/threadPage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as HtmlRender from "./HtmlRender.ts";
import { readThreadPageQuestions } from "./threadPageQuestions.ts";
import {
  applyAcks,
  autoSendInMs,
  beginFlush,
  completeFlush,
  failFlush,
  hasPending,
  readStoredPage,
  recordInteraction,
  viewState,
  writeStoredPage,
  type StoredPage,
  type ThreadPageAck,
} from "./threadPageState.ts";

const RATE_WINDOW_MS = 10_000;
const RATE_LIMIT = 40;

export class ThreadPageInteractions extends Context.Service<
  ThreadPageInteractions,
  {
    readonly state: (
      threadId: ThreadId,
    ) => Effect.Effect<ThreadPageState, ThreadPageInteractionError>;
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
  }
>()("t3/htmlRender/ThreadPageInteractions") {}

const fail = (reason: ThreadPageInteractionError["reason"], message: string) =>
  new ThreadPageInteractionError({ reason, message });

const make = Effect.gen(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const autoSends = yield* FiberMap.make<ThreadId>();
  const flushes = yield* KeyedLock.make<ThreadId>();
  const recent = new Map<ThreadId, ReadonlyArray<number>>();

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
    /** A page can hold megabytes of media, so each request reads only what it needs of it. */
    readonly source: string | undefined;
    readonly now: number;
  }

  const declaredIn = ({ source }: PageContext) =>
    source === undefined ? [] : parseThreadPageItems(source);
  const knownIn = (context: PageContext) => new Set(declaredIn(context).map((item) => item.id));
  const questionsIn = ({ source }: PageContext) =>
    source === undefined ? [] : readThreadPageQuestions(source);
  const view = (page: StoredPage, context: PageContext) =>
    viewState(page, context.now, questionsIn(context));

  /** `change` returns its result and, when the page's state moved, the state to store. */
  const modify = <A>(
    threadId: ThreadId,
    change: (page: StoredPage, context: PageContext) => readonly [A, StoredPage | undefined],
  ) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        htmlRender.modifyThreadPageState(threadId, ({ state, source }) => {
          const [result, next] = change(readStoredPage(state), { source, now });
          return [
            result,
            next === undefined ? undefined : writeStoredPage({ ...next, threadId }),
          ] as const;
        }),
      ),
      Effect.mapError(() => fail("storage", "The thread page's reactions could not be saved.")),
    );

  const read = (threadId: ThreadId) =>
    modify(threadId, (page, context) => [{ page, context }, undefined] as const);

  const sendBatch = Effect.fn("ThreadPageInteractions.sendBatch")(function* (threadId: ThreadId) {
    const begun = yield* modify(threadId, (page, context) => {
      const next = beginFlush(page, declaredIn(context), THREAD_PAGE_ACK_TOOL_NAME);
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

  /** A batch left over from a failed send goes first under its own id, then whatever came since. */
  const flushOnce = Effect.fn("ThreadPageInteractions.flushOnce")(function* (threadId: ThreadId) {
    const first = yield* sendBatch(threadId);
    if (first !== "retried") return first === "sent";
    return (yield* sendBatch(threadId)) !== "failed";
  });

  // The idle clock lives in the sidecar, so a restart or a new interaction only moves the time
  // this loop reads next; it never needs interrupting.
  const autoSend = Effect.fn("ThreadPageInteractions.autoSend")(function* (threadId: ThreadId) {
    while (true) {
      const { page, context } = yield* read(threadId);
      const dueIn = autoSendInMs(page, context.now);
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
    const outcome = yield* modify<"no-page" | "unknown-item" | ThreadPageState>(
      threadId,
      (page, context) => {
        if (context.source === undefined) return ["no-page", undefined] as const;
        const recorded = recordInteraction(page, interaction, knownIn(context), context.now);
        if (recorded._tag === "UnknownItem") return ["unknown-item", undefined] as const;
        return recorded._tag === "Nothing"
          ? ([view(page, context), undefined] as const)
          : ([view(recorded.page, context), recorded.page] as const);
      },
    );
    if (outcome === "no-page") return yield* fail("no-page", "This thread has no page yet.");
    if (outcome === "unknown-item") {
      return yield* fail(
        "unknown-item",
        interaction.itemId === THREAD_PAGE_WHOLE_PAGE_ITEM_ID
          ? "The page did not accept that."
          : "That item is no longer on the page. Reload the page.",
      );
    }
    if (outcome.pending > 0) yield* armAutoSend(threadId);
    return outcome;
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
        new Set([...knownIn(context), THREAD_PAGE_WHOLE_PAGE_ITEM_ID]),
        batchId,
      );
      return [
        { updated: applied.updated, unknown: applied.unknown, stale: applied.stale },
        applied.updated.length === 0 ? undefined : applied.page,
      ] as const;
    });
  });

  return ThreadPageInteractions.of({ state, interact, flush, ack });
});

/** One instance for the WebSocket routes and the MCP tools: layers memoize by reference. */
export const layer = Layer.effect(ThreadPageInteractions, make).pipe(
  Layer.provide(HtmlRender.layer),
);
