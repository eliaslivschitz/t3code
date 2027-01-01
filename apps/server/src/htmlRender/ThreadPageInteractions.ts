import {
  CommandId,
  MessageId,
  RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  THREAD_PAGE_MESSAGE_ID_PREFIX,
  THREAD_PAGE_REQUEST_ID_PREFIX,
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
  chatAsks,
  chatQuestion,
  closingChat,
  completeFlush,
  failFlush,
  hasPending,
  questionsForChat,
  readStoredPage,
  recordInteraction,
  settleChat,
  viewState,
  withChatQuestions,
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
    /**
     * Asks in the chat too what the page marks as blocking the agent's work, and returns the items
     * asked there. The question outlives the turn; from then on the page and the chat share one answer.
     */
    readonly askInChat: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<string>>;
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

  /**
   * Brings the page and its question in the chat in step: an answer given there lands on the page,
   * one the agent got from the page closes the question, and what is blocking now is asked.
   */
  const syncChat = Effect.fn("ThreadPageInteractions.syncChat")(function* (threadId: ThreadId) {
    const { thread, runs, runtimeRequests } = yield* orchestrator.getThreadRecords(
      threadId,
      ["runs", "runtimeRequests"],
      // The question stands in the newest turn, and one still in the queue has no place for it.
      { latestStartedRunOnly: true },
    );
    const run = runs.find(
      ({ rootNodeId, status }) => rootNodeId !== null && status !== "rolled_back",
    );
    const putAway = thread.archivedAt !== null || thread.settledOverride === "settled";
    const { page, questions, now } = yield* modify(threadId, (stored, context) => {
      const declared = questionsIn(context);
      const request = runtimeRequests.find(({ id }) => id === stored.inChat?.requestId);
      const settled = settleChat(stored, request, declared);
      const questions = run === undefined || putAway ? [] : questionsForChat(settled, declared);
      const page = chatAsks(settled, questions) ? settled : closingChat(settled);
      return [{ page, questions, now: context.now }, page === stored ? undefined : page] as const;
    });
    if (!chatAsks(page, questions)) {
      if (page.inChat !== undefined) {
        const { requestId } = page.inChat;
        yield* orchestrator.dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`server:${requestId}:dismiss`),
          threadId,
          requestId,
        });
      }
      const requestId = RuntimeRequestId.make(`${THREAD_PAGE_REQUEST_ID_PREFIX}${threadId}:${now}`);
      yield* modify(
        threadId,
        (stored) => [undefined, withChatQuestions(stored, requestId, questions)] as const,
      );
      if (run?.rootNodeId != null && questions.length > 0) {
        yield* orchestrator.dispatch({
          type: "user_input_request.record",
          commandId: CommandId.make(`server:${requestId}:ask`),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          requestId,
          questions: questions.map(chatQuestion),
        });
      }
    }
    return questions.map(({ itemId }) => itemId);
  });

  /** What could not be synced is tried again with the next look at the page. */
  const trySyncChat = (threadId: ThreadId) =>
    syncChat(threadId).pipe(
      // The reader may answer in the chat just as the question there is being closed.
      Effect.retry({ times: 1 }),
      Effect.catch((cause) =>
        Effect.logWarning("thread page questions could not be synced with the chat", {
          threadId,
          cause,
        }).pipe(Effect.as([])),
      ),
    );

  /** The chat asks nothing, and nothing has to be asked there. */
  const quiet = ({ page, context }: { page: StoredPage; context: PageContext }) =>
    page.inChat === undefined && questionsForChat(page, questionsIn(context)).length === 0;

  const followChat = (threadId: ThreadId) =>
    read(threadId).pipe(
      Effect.flatMap((stored) =>
        quiet(stored) ? Effect.void : trySyncChat(threadId).pipe(Effect.asVoid),
      ),
    );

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
        // Answers about the page belong to the session that wrote it, whatever the hook rules say.
        freshContext: false,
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
    // An answer given in the chat since then takes the place of an older one that waits here.
    yield* followChat(threadId);
    const first = yield* sendBatch(threadId);
    const sent = first === "retried" ? (yield* sendBatch(threadId)) !== "failed" : first === "sent";
    yield* followChat(threadId);
    return sent;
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
    const stored = yield* read(threadId);
    const { page, context } = quiet(stored)
      ? stored
      : yield* flushes
          .withLock(threadId, trySyncChat(threadId))
          .pipe(Effect.andThen(read(threadId)));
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
    const apply = modify(threadId, (page, context) => {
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
    // The agent may be acknowledging an answer from the chat that the page does not show yet.
    return yield* flushes.withLock(
      threadId,
      followChat(threadId).pipe(Effect.andThen(apply), Effect.tap(followChat(threadId))),
    );
  });

  const askInChat = Effect.fn("ThreadPageInteractions.askInChat")(function* (threadId: ThreadId) {
    return yield* flushes.withLock(threadId, trySyncChat(threadId));
  });

  return ThreadPageInteractions.of({ state, interact, flush, ack, askInChat });
});

/** One instance for the WebSocket routes and the MCP tools: layers memoize by reference. */
export const layer = Layer.effect(ThreadPageInteractions, make).pipe(
  Layer.provide(HtmlRender.layer),
);
