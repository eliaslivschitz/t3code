import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { useRightPanelStore } from "../rightPanelStore";

/**
 * Starts a scratch thread whose browser fills the panel, for a page opened outside any thread.
 * Prefers `environmentId` when it has a scratch folder, else the primary environment's unless `exact`.
 */
export function useStartBrowserThread(primaryEnvironmentId: EnvironmentId | null) {
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openThread = useNewThreadHandler();
  return async (
    environmentId: EnvironmentId | null,
    failureTitle: string,
    /** Called when nothing else reported the failure; opening the scratch project reports its own. */
    reportFailure: () => void,
    exact = false,
  ): Promise<ScopedThreadRef | null> => {
    const target =
      environmentId !== null && scratchWorkspaceRootFor(environmentId) !== null
        ? environmentId
        : exact
          ? null
          : scratchEnvironmentId(primaryEnvironmentId);
    if (target === null) {
      reportFailure();
      return null;
    }
    const project = await openScratchProject(target, failureTitle);
    if (!project) return null;
    const opened = await openThread(scopeProjectRef(project.environmentId, project.id));
    if (!opened) {
      reportFailure();
      return null;
    }
    const threadRef = scopeThreadRef(project.environmentId, opened.threadId);
    useRightPanelStore.getState().requestMaximize(threadRef);
    return threadRef;
  };
}
