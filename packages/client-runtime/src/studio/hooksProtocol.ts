import type { DecisionLogEntry } from "@t3tools/contracts/decisionLog";
import type { LifecycleHookRun } from "@t3tools/contracts/lifecycleHooks";
import type { StallWatchdogStatus } from "@t3tools/contracts/stallWatchdog";

export interface StudioHookOps {
  "hooks.cancel": { readonly input: { readonly hookRunId: string }; readonly output: null };
  /** One of `hooks.decisions`, with what the engine was told and asked. */
  "hooks.decision": {
    readonly input: { readonly threadId: string; readonly id: string };
    readonly output: DecisionLogEntry | null;
  };
}
export interface StudioHookTopics {
  /** Newest first. The server keeps no push for these, so they are read again every few seconds. */
  readonly "hooks.runs": {
    readonly input: { readonly limit?: number };
    readonly data: readonly LifecycleHookRun[];
  };
  /** What the Decision Engine was asked about one chat, newest first. Read again like the runs. */
  readonly "hooks.decisions": {
    readonly input: { readonly threadId: string };
    readonly data: readonly DecisionLogEntry[];
  };
  /** How the watch over stalled chats is doing. `counts24h.errors` are checks that failed. */
  readonly "hooks.watchdog": {
    readonly input: null;
    readonly data: Pick<StallWatchdogStatus, "health" | "lastError" | "counts24h">;
  };
}
