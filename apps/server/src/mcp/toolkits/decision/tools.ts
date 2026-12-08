import {
  DecisionEngineDecideInput,
  DecisionEngineDecideResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DecisionEngine from "../../../decisionEngine/DecisionEngine.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DecideTool = Tool.make("t3_decide", {
  description:
    "Ask the Decision Engine (Jev, Gemini fallback) noul, choice, or score questions about a state; returns structured answers with probabilities and confidence.",
  parameters: DecisionEngineDecideInput,
  success: DecisionEngineDecideResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DecisionEngine.DecisionEngine,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileDecisionEngineUnconfigured);

export const DecisionToolkit = Toolkit.make(DecideTool);
