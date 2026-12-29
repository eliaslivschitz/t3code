import type { LifecycleHookRun } from "@t3tools/contracts/lifecycleHooks";
import type { StallWatchdogStatus } from "@t3tools/contracts/stallWatchdog";

export interface StudioHookOps {
  "hooks.cancel": { readonly input: { readonly hookRunId: string }; readonly output: null };
}
export interface StudioHookTopics {
  /** Newest first. The server keeps no push for these, so they are read again every few seconds. */
  readonly "hooks.runs": {
    readonly input: { readonly limit?: number };
    readonly data: readonly LifecycleHookRun[];
  };
  /** How the watch over stalled chats is doing. `counts24h.errors` are checks that failed. */
  readonly "hooks.watchdog": {
    readonly input: null;
    readonly data: Pick<StallWatchdogStatus, "health" | "lastError" | "counts24h">;
  };
}
