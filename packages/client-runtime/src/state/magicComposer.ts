import {
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type MagicComposerDraftFill,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

const CLIENT_CONTROL_ONLY_RE =
  /^(?:ok(?:ay)?|yes|no|yep|nope|sure|continue|go|go ahead|proceed|done|thanks|thank you|thx|lgtm|approved?|confirm(?:ed)?|cancel|stop|כן|לא|סבבה|אוקיי|אוקי|המשך|תמשיך|מאשר|מאושר|תודה|ביטול|עצור)[.!?]*$/i;

/**
 * 0ms client-side fast-path guard so short messages, slash/bang commands, and simple control replies
 * never trigger a WebSocket round-trip to `magicComposer.assess`.
 */
export function shouldSkipClientMagicAssess(text: string, targetKind: "existing" | "new"): boolean {
  const trimmed = text.trim();
  const minLength = targetKind === "existing" ? 32 : 16;
  if (trimmed.length < minLength) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return true;
  if (CLIENT_CONTROL_ONLY_RE.test(trimmed)) return true;
  return false;
}

export function mergeDraftFillWithExplicitChoices(
  fill: MagicComposerDraftFill | undefined,
  explicit: {
    readonly project?: boolean;
    readonly model?: boolean;
    readonly effort?: boolean;
  },
): MagicComposerDraftFill | null {
  if (!fill) return null;
  const projectId = !explicit.project ? fill.projectId : undefined;
  const envMode = !explicit.project ? fill.envMode : undefined;
  const modelSelection = !explicit.model ? fill.modelSelection : undefined;
  const effort = !explicit.effort ? fill.effort : undefined;
  if (
    projectId === undefined &&
    envMode === undefined &&
    modelSelection === undefined &&
    effort === undefined
  ) {
    return null;
  }
  return {
    ...(projectId !== undefined ? { projectId } : {}),
    ...(envMode !== undefined ? { envMode } : {}),
    ...(modelSelection !== undefined ? { modelSelection } : {}),
    ...(effort !== undefined ? { effort } : {}),
  };
}

export function createMagicComposerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    assess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:assess",
      tag: WS_METHODS.magicComposerAssess,
    }),
    launchThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:launch-thread",
      tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
    }),
  };
}
