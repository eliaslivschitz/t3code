import type { MagicComposerOverride, ProjectId } from "@t3tools/contracts";
import { resolveEffectiveMagicComposerForScope } from "@t3tools/shared/magicComposer";
import { isMagicComposerOn, magicComposerFlow } from "@t3tools/shared/magicComposerFlow";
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

const isAgentOnlyFlow = (composer: Parameters<typeof magicComposerFlow>[0]): boolean => {
  const flow = magicComposerFlow(composer);
  const startWire = flow.wires.find((wire) => wire.from === "from-thread" && wire.out === "out");
  if (startWire === undefined) return false;
  const nodes = new Map(flow.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const queue = [startWire.to];
  let sawAgent = false;
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes.get(id);
    if (node === undefined) continue;
    if (node.type === "engine" || node.type === "question" || node.type === "split") return false;
    if (node.type === "agent") {
      if (node.params.model == null) return false;
      sawAgent = true;
    }
    for (const wire of flow.wires) {
      if (wire.from === id && wire.out !== "know") queue.push(wire.to);
    }
  }
  return sawAgent;
};

export const settingsFlags = (
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  scope?: {
    readonly projectId?: ProjectId | null | undefined;
    readonly threadOverride?: MagicComposerOverride | null | undefined;
  },
) =>
  serverSettings.getSettings.pipe(
    Effect.map((settings) => {
      const activeKey =
        settings.decisionEngine.engine === "jev"
          ? settings.decisionEngine.jevKey
          : settings.decisionEngine.geminiKey;
      const decisionEngine = typeof activeKey !== "string" || activeKey.length > 0;
      const composer = resolveEffectiveMagicComposerForScope(settings, {
        projectId: scope?.projectId,
        threadOverride: scope?.threadOverride,
        lockedPaths: serverSettings.managedPolicy?.lockedSettings,
      }).settings;
      return {
        agentFeedback: settings.agentFeedback.mode,
        workflows: settings.workflowsEnabled,
        threadGroups: settings.threadGroupsEnabled,
        continuityMemory: settings.enableContinuityMemory,
        decisionEngine,
        beads: settings.beads.enabled,
        magicComposer:
          isMagicComposerOn(composer, "existing") && (decisionEngine || isAgentOnlyFlow(composer)),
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
