import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { MagicComposerToolkit } from "./tools.ts";

const toMcpFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

const callerThread = Effect.gen(function* () {
  const caller = yield* loadCaller();
  yield* assertLiveCaller(caller);
  yield* assertNotLinked(caller, "spend this environment's Decision Engine key");
  if (caller.caller === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "Magic Composer tools run from a thread.",
    });
  }
  return { thread: caller.caller, threads: caller.threads };
});

export const layer = McpToolAccess.toLayer(MagicComposerToolkit, {
  t3_magic_route: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { thread, threads } = yield* callerThread;
      const composer = yield* MagicComposer.MagicComposer;
      if (input.newThreadProjectId !== undefined) {
        return yield* composer
          .assess({
            text: input.text,
            target: { kind: "new", projectId: input.newThreadProjectId },
            dryRun: true,
          })
          .pipe(Effect.mapError(toMcpFailure));
      }
      const threadId = input.threadId ?? thread.id;
      if (threadId !== thread.id) {
        const target = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (target === null || target.deletedAt !== null || target.projectId !== thread.projectId) {
          return yield* new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: "Route from a thread in the calling thread's project.",
          });
        }
      }
      return yield* composer
        .assess({ text: input.text, target: { kind: "existing", threadId }, dryRun: true })
        .pipe(Effect.mapError(toMcpFailure));
    }),
  ),
  t3_magic_backtest: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { thread } = yield* callerThread;
      const composer = yield* MagicComposer.MagicComposer;
      return yield* composer
        .backtest({ ...input, projectId: thread.projectId })
        .pipe(Effect.mapError(toMcpFailure));
    }),
  ),
});
