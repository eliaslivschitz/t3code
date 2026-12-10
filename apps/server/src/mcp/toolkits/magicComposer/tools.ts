import {
  MagicComposerAssessResult,
  MagicComposerBacktestInput,
  MagicComposerBacktestResult,
  MagicComposerRouteToolInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  MagicComposer.MagicComposer,
];

const MagicRouteTool = Tool.make("t3_magic_route", {
  description:
    "Dry run of Magic Composer: split `text` into tasks and show where each would go (here, an open thread, a fork, or a new thread in this or a system project) with model and confidence. Sends nothing.",
  parameters: MagicComposerRouteToolInput,
  success: MagicComposerAssessResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileMagicComposerOff);

const MagicBacktestTool = Tool.make("t3_magic_backtest", {
  description:
    "Score Magic Composer on history: replay the opening message of recent user-started threads in this project and its system projects as a new draft here, and report how many land in the project they really went to. One Decision Engine call per thread.",
  parameters: MagicComposerBacktestInput,
  success: MagicComposerBacktestResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileMagicComposerOff);

export const MagicComposerToolkit = Toolkit.make(MagicRouteTool, MagicBacktestTool);
