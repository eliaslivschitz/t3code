import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PhoneBridgeError } from "@t3tools/contracts/phoneBridge";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const ImageGenToolFailure = Schema.Union([PhoneBridgeError, OrchestratorMcpFailure]);

export const T3ImageGenerateInput = Schema.Struct({
  prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "Text prompt for Stable Diffusion 2.1.",
  }),
  negativePrompt: Schema.optional(Schema.String).annotate({
    description: "Negative prompt (default empty).",
  }),
  steps: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))).annotate({
    description: "DDIM steps (default 20).",
  }),
  seed: Schema.optional(Schema.Int).annotate({
    description: "RNG seed; -1 picks a random seed (default -1).",
  }),
  clientId: Schema.optional(Schema.String).annotate({
    description:
      "T3Code+ clientId from android_devices. Omit to use the most recently connected capable phone.",
  }),
});

const T3ImageGenerateResult = Schema.Struct({
  clientId: Schema.String,
  deviceName: Schema.String,
  wallMs: Schema.Number,
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
});

export const T3ImageGenerateTool = Tool.make("t3_image_generate", {
  description:
    "Generate an image on the connected T3Code+ Galaxy Z Fold 8 NPU with on-device Stable Diffusion 2.1. First run may download ~876 MB of model weights. Not available on desktop, T3 Lite, or other phones.",
  parameters: T3ImageGenerateInput,
  success: T3ImageGenerateResult,
  failure: ImageGenToolFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PhoneBridgeBroker.PhoneBridgeBroker,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Generate image on phone")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ImageGenToolkit = Toolkit.make(T3ImageGenerateTool);
