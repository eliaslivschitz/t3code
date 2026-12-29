import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import type { LifecycleHookFlow } from "@t3tools/contracts/lifecycleHooks";
import * as Struct from "effect/Struct";

const SETTINGS = "Ask the owner to change it in Settings → Hooks.";

export interface HookCaller {
  /**
   * The threads the caller's work comes from, its own included: what launched or messaged it, and
   * what those came from. Empty for an MCP client outside any thread.
   */
  readonly originThreadIds: ReadonlySet<ThreadId>;
  readonly subagent: boolean;
  /** A thread or run a hook or workflow started, or anything that came from one. */
  readonly hookOrigin: boolean;
}

export type HookRequest =
  | { readonly kind: "read" }
  | { readonly kind: "notify" }
  | {
      readonly kind: "upsert";
      readonly rule: LifecycleHookFlow;
      readonly existing: LifecycleHookFlow | undefined;
    }
  | { readonly kind: "toggle"; readonly existing: LifecycleHookFlow; readonly enabled: boolean }
  | { readonly kind: "delete"; readonly existing: LifecycleHookFlow }
  | { readonly kind: "cancel"; readonly runThreadId: ThreadId };

// A thread the caller came from counts as its own, so it cannot hand a rule's change to another
// thread it started.
const governs = (caller: HookCaller, rule: LifecycleHookFlow) =>
  rule.scope.type === "thread" && caller.originThreadIds.has(rule.scope.threadId);

const unchangedParts = (rule: LifecycleHookFlow) => Struct.omit(rule, ["enabled", "outcomes"]);

/** A rule on the caller's own thread may only start doing more: on, or on for more outcomes. */
const tightens = (existing: LifecycleHookFlow, next: LifecycleHookFlow) =>
  (next.enabled || !existing.enabled) &&
  existing.outcomes.every((outcome) => next.outcomes.includes(outcome)) &&
  canonicalJsonDigest(unchangedParts(existing)) === canonicalJsonDigest(unchangedParts(next));

const notThreadScope = (rule: LifecycleHookFlow) =>
  `Rule "${rule.id}" has ${rule.scope.type} scope, and MCP edits only thread-scope rules. ${SETTINGS}`;

const ownThread = (change: string) =>
  `This rule governs the calling thread or one it came from, so MCP cannot ${change}. It may only create a rule, turn one on, or add outcomes. ${SETTINGS}`;

/** Why a hooks call is refused, or undefined when allowed. Checks run in this order. */
export const hookRefusal = (caller: HookCaller, request: HookRequest): string | undefined => {
  if (caller.subagent || caller.hookOrigin) {
    return `Subagents and threads a hook started cannot use hooks. ${SETTINGS}`;
  }
  switch (request.kind) {
    case "read":
    case "notify":
      return undefined;
    case "upsert": {
      const { rule, existing } = request;
      if (rule.scope.type !== "thread") {
        return `MCP edits only thread-scope hook rules, not ${rule.scope.type} ones. ${SETTINGS}`;
      }
      if (existing === undefined) return undefined;
      if (existing.scope.type !== "thread") return notThreadScope(existing);
      return governs(caller, existing) && !tightens(existing, rule)
        ? ownThread("change it any other way")
        : undefined;
    }
    case "toggle":
      if (request.existing.scope.type !== "thread") return notThreadScope(request.existing);
      return governs(caller, request.existing) && request.existing.enabled && !request.enabled
        ? ownThread("turn it off")
        : undefined;
    case "delete":
      if (request.existing.scope.type !== "thread") return notThreadScope(request.existing);
      return governs(caller, request.existing) ? ownThread("delete it") : undefined;
    case "cancel":
      return caller.originThreadIds.has(request.runThreadId)
        ? `This hook run belongs to the calling thread or one it came from, so MCP cannot cancel it. ${SETTINGS}`
        : undefined;
  }
};
