import type { McpSchema } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as ServerSettings from "../serverSettings.ts";

import type { McpInvocationScope } from "./McpInvocationContext.ts";
import type { SearchableTool } from "./McpToolExposure.ts";

/**
 * The T3 MCP toolkit as the server itself can call it, without an HTTP round trip. `McpHttpServer`
 * fills it in once its tools are registered. Callers bring the `McpInvocationScope` they act as.
 */
export interface InProcessToolbox {
  /** The tools `scope` is offered, as `tools/list` would list them, with `EnabledWhen` already applied. */
  readonly visibleTools: (
    scope: McpInvocationScope,
  ) => Effect.Effect<ReadonlyArray<Omit<SearchableTool, "isEnabled">>>;
  /** Runs one tool as `scope`. A refused or malformed call fails with `InvalidParams`. */
  readonly call: (
    scope: McpInvocationScope,
    name: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<McpSchema.CallToolResult, McpSchema.InternalError | McpSchema.InvalidParams>;
}

// The MCP and speech layers share one registration per server, including in-process tests.
export class Registry extends Context.Service<Registry, Ref.Ref<InProcessToolbox | undefined>>()(
  "t3/mcp/InProcessToolbox/Registry",
) {}

export const layer = Layer.effect(Registry, Ref.make<InProcessToolbox | undefined>(undefined));

export const settingsFlags = (serverSettings: ServerSettings.ServerSettingsService["Service"]) =>
  serverSettings.getSettings.pipe(
    Effect.map((settings) => {
      const activeKey =
        settings.decisionEngine.engine === "jev"
          ? settings.decisionEngine.jevKey
          : settings.decisionEngine.geminiKey;
      const decisionEngine = typeof activeKey !== "string" || activeKey.length > 0;
      const composer = settings.magicComposer;
      const pipeline = composer.pipeline;
      const agentOnlyPipeline =
        pipeline !== undefined &&
        pipeline.length > 0 &&
        pipeline.every((stage) => stage === "agent");
      const agentModel = composer.agentModelSelection;
      return {
        agentFeedback: settings.agentFeedback.mode,
        workflows: settings.workflowsEnabled,
        threadGroups: settings.threadGroupsEnabled,
        continuityMemory: settings.enableContinuityMemory,
        decisionEngine,
        beads: settings.beads.enabled,
        magicComposer:
          composer.enabled &&
          (decisionEngine ||
            (agentOnlyPipeline && agentModel !== undefined && agentModel !== null)),
      };
    }),
    Effect.orElseSucceed(() => ({
      agentFeedback: "off" as const,
      workflows: false,
      continuityMemory: false,
      decisionEngine: false,
      beads: false,
      magicComposer: false,
      threadGroups: false,
    })),
  );
