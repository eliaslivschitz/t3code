import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Atom from "effect/reactivity/Atom";

/** Changes when a thread's agent starts, stops, waits for the person or goes on. */
export const threadWorkSignal =
  (
    snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
  ) =>
  (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId };
  }) =>
    Atom.make((get) => {
      const thread = get(snapshotAtom(target.environmentId))?.threads.find(
        ({ id }) => id === target.input.threadId,
      );
      if (thread === undefined) return null;
      return [
        thread.activeRunId,
        thread.latestRunId,
        thread.latestRunStartedAt != null,
        thread.latestRunCompletedAt != null,
        thread.activityRunStatus === "waiting",
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []),
      ].join(" ");
    });
