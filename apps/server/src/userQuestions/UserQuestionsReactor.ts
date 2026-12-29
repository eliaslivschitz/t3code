import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isSubagentThreadPayload, parseMessagePayload } from "./heuristics.ts";
import * as UserQuestionsService from "./UserQuestionsService.ts";

const TERMINAL_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled"]);

export class UserQuestionsReactor extends Context.Service<
  UserQuestionsReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/userQuestions/UserQuestionsReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const questions = yield* UserQuestionsService.UserQuestionsService;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const sql = yield* SqlClient.SqlClient;
  // Recovery replays terminal updates predating this server boot.
  const since = yield* DateTime.now;

  const trackConfig = Effect.gen(function* () {
    if (Option.isNone(serverSettings)) return undefined;
    const settings = yield* serverSettings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
    const node = settings?.magicComposer.flow?.nodes.find((one) => one.type === "trackQuestion");
    if (!node) return undefined;
    const rule = typeof node.params.rule === "string" ? node.params.rule : "";
    const minWords = typeof node.params.minWords === "number" ? node.params.minWords : undefined;
    return { rule, minWords };
  });

  const terminalRun = (event: OrchestrationV2DomainEvent): OrchestrationV2Run | null => {
    if (event.type !== "run.updated") return null;
    const run = event.payload;
    if (!TERMINAL_STATUSES.has(run.status) || run.completedAt === null) return null;
    return DateTime.isGreaterThanOrEqualTo(run.completedAt, since) ? run : null;
  };

  const processRun = Effect.fn("UserQuestionsReactor.processRun")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const threadRows = yield* sql<{
      readonly project_id: string;
      readonly title: string;
      readonly payload_json: string;
    }>`
      SELECT project_id, title, payload_json
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
      LIMIT 1
    `;
    const thread = threadRows[0];
    if (!thread || isSubagentThreadPayload(thread.payload_json)) return;

    const msgRows = yield* sql<{
      readonly message_id: string;
      readonly role: string;
      readonly created_at: string;
      readonly payload_json: string;
    }>`
      SELECT message_id, role, created_at, payload_json
      FROM orchestration_v2_projection_messages INDEXED BY orchestration_v2_projection_messages_run_idx
      WHERE run_id = ${run.id} AND thread_id = ${threadId}
      ORDER BY created_at ASC
    `;
    let userMsg:
      | { readonly messageId: string; readonly createdAt: string; readonly text: string }
      | undefined;
    let assistantText = "";
    for (const row of msgRows) {
      const payload = parseMessagePayload(row.payload_json);
      if (payload === undefined) continue;
      if (
        row.role === "user" &&
        payload.createdBy === "user" &&
        !payload.hasNotification &&
        payload.text !== ""
      ) {
        userMsg = { messageId: row.message_id, createdAt: row.created_at, text: payload.text };
      } else if (row.role === "assistant" && payload.text !== "") {
        assistantText = payload.text;
      }
    }
    if (userMsg === undefined) return;
    const tracked = yield* trackConfig;
    yield* questions.settleRun({
      threadId,
      runId: RunId.make(run.id),
      projectId: ProjectId.make(thread.project_id),
      threadTitle: thread.title,
      messageId: MessageId.make(userMsg.messageId),
      userText: userMsg.text,
      assistantText,
      runStatus: run.status,
      createdAt: userMsg.createdAt,
      ...(tracked === undefined
        ? {}
        : {
            source: "magicComposer" as const,
            rule: tracked.rule,
            ...(tracked.minWords === undefined ? {} : { minWords: tracked.minWords }),
          }),
    });
  });

  const handle: UserQuestionsReactor["Service"]["handle"] = Effect.fn(
    "UserQuestionsReactor.handle",
  )(
    function* (event) {
      const run = terminalRun(event);
      if (run === null) return;
      yield* processRun(event.threadId, run);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("tracking user question on run completion failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: UserQuestionsReactor["Service"]["start"] = Effect.fn("UserQuestionsReactor.start")(
    function* () {
      const threads = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
          terminalRun(event) === null ? Effect.void : threads.run(event.threadId, handle(event)),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("user questions event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return UserQuestionsReactor.of({ start, handle });
});

export const layer = Layer.effect(UserQuestionsReactor, make);
