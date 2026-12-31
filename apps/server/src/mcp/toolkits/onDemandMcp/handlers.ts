import { OWNER_MEMORY_MCP_SERVERS } from "@t3tools/contracts/threadPrivacy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";

import * as ProjectService from "../../../project/ProjectService.ts";
import { isOutsideOwnerMemory } from "../../../continuityMemory/ownerMessage.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OnDemandMcpServers from "../../OnDemandMcpServers.ts";
import { assertFullAccess, assertLiveCaller, loadCaller, readCaller } from "../../threadAccess.ts";
import { OnDemandMcpToolkit } from "./tools.ts";

const resolveWorkspaceCwd = Effect.fn("OnDemandMcpToolkit.resolveWorkspaceCwd")(function* (
  worktreePath: string | null,
  projectId: ProjectId | null,
) {
  if (worktreePath !== null) return worktreePath;
  if (projectId === null) return undefined;
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects
    .getById(projectId)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  return Option.isSome(project) ? (project.value.workspaceRoot ?? undefined) : undefined;
});

const requireOnDemandExecutionCaller = Effect.fn(
  "OnDemandMcpToolkit.requireOnDemandExecutionCaller",
)(function* (what: string) {
  const caller = yield* loadCaller();
  yield* assertLiveCaller(caller);
  yield* assertNotLinked(caller, what);
  yield* assertFullAccess(
    caller,
    `Only a live full-access/default thread can ${what}. This thread runs in ${caller.limits.runtimeMode}/${caller.limits.interactionMode}.`,
  );
  const thread = caller.scope.thread;
  if (thread === undefined || caller.caller === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "On-demand MCP execution requires an active T3 thread session.",
    });
  }
  const cwd = yield* resolveWorkspaceCwd(caller.caller.worktreePath, caller.caller.projectId);
  return {
    providerSessionId: thread.providerSessionId,
    projectId: caller.caller.projectId,
    threadOverrides: caller.caller.toolOverrides,
    isGuestShared: isOutsideOwnerMemory(caller.caller),
    cwd,
  };
});

export const layer = McpToolAccess.toLayer(OnDemandMcpToolkit, {
  t3_mcp_servers_list: McpToolAccess.readsAsCaller(({ query, cursor }) =>
    Effect.gen(function* () {
      const caller = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      yield* McpInvocationContext.requireThreadScope(scope, "t3_mcp_servers_list");
      const service = yield* OnDemandMcpServers.OnDemandMcpServers;
      return yield* service.listServers({
        projectId: caller.caller?.projectId ?? null,
        threadOverrides: caller.caller?.toolOverrides,
        query,
        cursor,
      });
    }),
  ),
  t3_mcp_tools_list: McpToolAccess.actsAsCaller(({ server, query, tool, cursor }) =>
    Effect.gen(function* () {
      const target = yield* requireOnDemandExecutionCaller("connect to an on-demand MCP server");
      if (target.isGuestShared && OWNER_MEMORY_MCP_SERVERS.has(server)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Personal memory server "${server}" is not accessible in guest-shared threads.`,
        });
      }
      const service = yield* OnDemandMcpServers.OnDemandMcpServers;
      return yield* service.listTools({
        ...target,
        server,
        query,
        tool,
        cursor,
      });
    }),
  ),
  t3_mcp_tool_call: McpToolAccess.actsAsCaller(({ server, tool, arguments: args }) =>
    Effect.gen(function* () {
      const target = yield* requireOnDemandExecutionCaller("call an on-demand MCP tool");
      if (target.isGuestShared && OWNER_MEMORY_MCP_SERVERS.has(server)) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `Personal memory server "${server}" is not accessible in guest-shared threads.`,
        });
      }
      const service = yield* OnDemandMcpServers.OnDemandMcpServers;
      return yield* service.callTool({
        ...target,
        server,
        tool,
        arguments: args ?? {},
      });
    }),
  ),
});
