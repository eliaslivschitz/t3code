import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as ContinuityMemoryService from "../../../continuityMemory/ContinuityMemoryService.ts";
import {
  isOutsideOwnerMemory,
  type OwnerThreadCandidate,
} from "../../../continuityMemory/ownerMessage.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertLiveCaller, loadCaller, readCaller } from "../../threadAccess.ts";
import { ContinuityMemoryToolkit } from "./tools.ts";

const mapMemoryError = (error: ContinuityMemoryService.ContinuityMemoryError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "invalid_input"
        ? "invalid_request"
        : error.code === "disabled"
          ? "capability_denied"
          : "orchestration_error",
    message: error.message,
  });

const assertOwnerAccess = (thread: OwnerThreadCandidate | undefined) =>
  isOutsideOwnerMemory(thread)
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Owner continuity memory is not available in private, guest-shared or subagent threads.",
        }),
      )
    : Effect.void;

export const layer = McpToolAccess.toLayer(ContinuityMemoryToolkit, {
  memory_remember: McpToolAccess.actsAsCaller(({ text, kind, sourceRef }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertLiveCaller(caller);
      yield* assertNotLinked(caller, "write owner continuity memory");
      yield* assertOwnerAccess(caller.caller);
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      const originRef = threadId ? `t3:mcp:${threadId}` : "t3:mcp";
      const service = yield* ContinuityMemoryService.ContinuityMemoryService;
      const saved = yield* service
        .remember({
          byAgent: true,
          text,
          kind,
          sourceRef,
          originRef,
          projectId: caller.caller?.projectId ?? null,
        })
        .pipe(Effect.mapError(mapMemoryError));
      return {
        id: saved.id,
        sourceRef: saved.sourceRef,
        version: saved.version,
        kind: saved.kind,
        text: saved.text,
      };
    }),
  ),
  memory_forget: McpToolAccess.actsAsCaller(({ idOrSourceRef }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertLiveCaller(caller);
      yield* assertNotLinked(caller, "forget owner continuity memory");
      yield* assertOwnerAccess(caller.caller);
      const service = yield* ContinuityMemoryService.ContinuityMemoryService;
      return yield* service
        .forget({ byAgent: true, idOrSourceRef })
        .pipe(Effect.mapError(mapMemoryError));
    }),
  ),
  memory_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const caller = yield* readCaller();
      yield* assertOwnerAccess(caller.caller);
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* ContinuityMemoryService.ContinuityMemoryService;
      const result = yield* service
        .status(scope.thread?.threadId ?? null)
        .pipe(Effect.mapError(mapMemoryError));
      return {
        enabled: result.enabled,
        activeCount: result.activeCount,
        lastTurn:
          result.lastTurn === null
            ? null
            : {
                status: result.lastTurn.status,
                failedBackends: result.lastTurn.failedBackends,
                injectedIds: result.lastTurn.injectedIds,
                bytes: result.lastTurn.bytes,
              },
        backends: result.backends,
      };
    }),
  ),
});
