import { McpServerAvailabilityMode, McpServerName } from "@t3tools/contracts/agentTools";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OnDemandMcpServers from "../../OnDemandMcpServers.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    OnDemandMcpServers.OnDemandMcpServers,
  ],
};

const McpServersListTool = Tool.make("t3_mcp_servers_list", {
  ...shared,
  description:
    "List MCP servers configured for this thread with their availability (`always`, `on-demand`, `off`) and sign-in status. Uses local state only; starts no servers.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    cursor: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: Schema.Struct({
    servers: Schema.Array(
      Schema.Struct({
        name: McpServerName,
        availability: McpServerAvailabilityMode,
        definedBy: Schema.Literals(["settings", "project"]),
        transport: Schema.Literals(["http", "stdio"]),
        authStatus: Schema.Literals([
          "connected",
          "needs_reauth",
          "not_connected",
          "not_applicable",
        ]),
        hasCustomOAuth: Schema.Boolean,
      }),
    ),
    nextCursor: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const McpToolsListTool = Tool.make("t3_mcp_tools_list", {
  ...shared,
  description:
    "List tools on one `on-demand` MCP server for this thread. Pass `tool` (exact name) to fetch its input schema before calling it.",
  parameters: Schema.Struct({
    server: McpServerName,
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    tool: Schema.optionalKey(TrimmedNonEmptyString),
    cursor: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: Schema.Struct({
    server: McpServerName,
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.String,
        inputSchema: Schema.optionalKey(Schema.Unknown),
        schemaTruncated: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    totalTools: Schema.Number,
    nextCursor: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const McpToolCallTool = Tool.make("t3_mcp_tool_call", {
  ...shared,
  description:
    "Call a tool on an `on-demand` MCP server for this thread (inspect its schema with `t3_mcp_tools_list` first).",
  parameters: Schema.Struct({
    server: McpServerName,
    tool: TrimmedNonEmptyString,
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  success: Schema.Struct({
    server: McpServerName,
    tool: Schema.String,
    isError: Schema.Boolean,
    content: Schema.Array(Schema.Unknown),
    structuredContent: Schema.optionalKey(Schema.Unknown),
    truncated: Schema.optionalKey(Schema.Boolean),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OnDemandMcpToolkit = Toolkit.make(
  McpServersListTool,
  McpToolsListTool,
  McpToolCallTool,
);
