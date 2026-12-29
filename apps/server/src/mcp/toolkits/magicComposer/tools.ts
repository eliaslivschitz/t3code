import {
  MagicComposerComposeInput,
  MagicComposerComposeResult,
} from "@t3tools/contracts/magicComposer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const MagicComposeTool = Tool.make("t3_magic_compose", {
  description:
    'When the owner leaves routing open, call once with the full unmodified request in `text`, including all topics. Pass `entryPoint: "quick-assistant"` when forwarding a message dictated via the quick Assistant button. `consultOnly: true` returns the routing decision without sending or approval; subagents must use it. Skip explicit thread sends. Approval may be needed to start or message a thread. On `continue_here`, work here. Never resend sent, pending, partial, or uncertain work through another tool.',
  parameters: MagicComposerComposeInput,
  success: MagicComposerComposeResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    MagicComposer.MagicComposer,
  ],
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileMagicComposerOff);

export const MagicComposerToolkit = Toolkit.make(MagicComposeTool);
