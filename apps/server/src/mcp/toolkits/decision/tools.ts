import {
  DecisionEngineDecideInput,
  DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as DecisionEngine from "../../../decisionEngine/DecisionEngine.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DecideTool = Tool.make("t3_decide", {
  description:
    "Ask the Decision Engine (Gemini Decision 2 by default) for noul (yes/no probability), choice (pick an option), or score (0..N-1), with confidence. Pass state for text or media blocks for images, audio, video, or PDFs. Media and large batches require Gemini.",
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
