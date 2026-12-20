import {
  OrchestratorMcpFailure,
  type PhoneBridgeDeviceSummary,
  type PhoneBridgeRequestCaller,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PhoneBridgeBroker from "../../PhoneBridgeBroker.ts";
import { ImageGenToolkit } from "./tools.ts";

const IMAGE_GEN_TIMEOUT_MS = 600_000;

const IMAGE_GEN_UNAVAILABLE =
  "No T3Code+ Fold 8 with on-device image generation is connected. Open T3Code+ on a supported Galaxy Z Fold and connect to this environment.";

type ImageGenBridgeResult = {
  readonly pngBase64: string;
  readonly width: number;
  readonly height: number;
  readonly wallMs: number;
  readonly mimeType: "image/png";
};

type ImageGenStatus = {
  readonly modelsReady: boolean;
};

const isCapablePlus = (device: PhoneBridgeDeviceSummary) =>
  device.appVariant === "plus" && device.capabilities.includes("imageGen");

export const selectImageGenPhone = Effect.fn("imageGen.selectPhone")(function* (clientId?: string) {
  const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
  const connected = yield* broker.listDevices;
  const capable = connected.filter(isCapablePlus);
  if (clientId !== undefined) {
    const match = capable.find((device) => device.clientId === clientId);
    if (match !== undefined) return match;
    const connectedMatch = connected.find((device) => device.clientId === clientId);
    if (connectedMatch !== undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Device "${clientId}" does not support on-device image generation. Use T3Code+ on a Galaxy Z Fold 8.`,
      });
    }
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: IMAGE_GEN_UNAVAILABLE,
    });
  }
  if (capable.length === 0) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: IMAGE_GEN_UNAVAILABLE,
    });
  }
  const chosen = capable[0];
  if (chosen === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: IMAGE_GEN_UNAVAILABLE,
    });
  }
  return chosen;
});

const callerText = (value: string | null | undefined, max: number) => {
  const text = value
    ?.replace(/[\s\u0000-\u001F\u007F]+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return text ? text : undefined;
};

const resolvePhoneBridgeCaller = Effect.fn("imageGen.resolveCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const shell =
    scope.thread === undefined
      ? null
      : yield* threads
          .getThreadShell(scope.thread.threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
  const descriptor = Option.isSome(environment)
    ? yield* environment.value.getDescriptor.pipe(Effect.catchCause(() => Effect.succeed(null)))
    : null;
  const caller: PhoneBridgeRequestCaller = {
    threadId: scope.thread?.threadId ?? scope.client?.senderThread?.threadId,
    threadTitle: callerText(shell?.title ?? scope.client?.senderThread?.title, 100),
    environmentId: scope.client?.senderThread?.environmentId ?? scope.environmentId,
    environmentName:
      scope.client?.senderThread !== undefined
        ? (callerText(scope.client.label, 80) ?? callerText(descriptor?.label, 80))
        : callerText(descriptor?.label, 80),
    provider: callerText(shell?.modelSelection.instanceId ?? scope.thread?.providerInstanceId, 80),
    model: callerText(shell?.modelSelection.model, 80),
    clientLabel: callerText(scope.client?.label, 80),
    subagent: scope.thread?.subagent === true ? true : undefined,
    reason: callerText(shell?.goal?.objective, 160),
  };
  return Object.values(caller).some((value) => value !== undefined) ? caller : undefined;
});

const invokeImageGen = Effect.fn("imageGen.invoke")(function* (input: {
  readonly clientId: string;
  readonly params: Record<string, unknown>;
  readonly caller?: PhoneBridgeRequestCaller;
}) {
  const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
  return yield* broker.invoke({
    clientId: input.clientId,
    method: "imageGen",
    params: input.params,
    timeoutMs: IMAGE_GEN_TIMEOUT_MS,
    ...(input.caller !== undefined ? { caller: input.caller } : {}),
  });
});

export const layer = McpToolAccess.toLayer(ImageGenToolkit, {
  t3_image_generate: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const device = yield* selectImageGenPhone(input.clientId);
        const caller = yield* resolvePhoneBridgeCaller();
        const invoke = (params: Record<string, unknown>) =>
          invokeImageGen({
            clientId: device.clientId,
            params,
            ...(caller === undefined ? {} : { caller }),
          });
        const status = (yield* invoke({ action: "status" })) as ImageGenStatus;
        if (status.modelsReady !== true) {
          yield* invoke({ action: "install" });
        }
        const generated = (yield* invoke({
          action: "generate",
          prompt: input.prompt,
          negativePrompt: input.negativePrompt ?? "",
          steps: input.steps ?? 20,
          seed: input.seed ?? -1,
        })) as ImageGenBridgeResult;
        return {
          clientId: device.clientId,
          deviceName: device.deviceName,
          wallMs: generated.wallMs,
          screenshot: {
            mimeType: "image/png" as const,
            data: generated.pngBase64,
            width: generated.width,
            height: generated.height,
          },
        };
      }),
    { linkedCallers: "allowed" },
  ),
});
