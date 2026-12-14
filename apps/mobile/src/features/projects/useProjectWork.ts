import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import type { ProjectWorkView } from "@t3tools/project-dashboard-dom/tasks";
import { projectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import Storage from "expo-sqlite/kv-store";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ProjectPageAction } from "./project-page-bridge";
import type { ProjectWorkPage } from "./project-tasks-bridge";

const WORK_VIEW_KEY = "t3code:project-work-view";

/**
 * A project page's Topics and Tasks switch, kept on this device, and the tasks view's data and
 * actions. `onAction` handles the page's tasks actions and says whether it took one.
 */
export function useProjectWork(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  connected: boolean,
) {
  const gt = useGT();
  const labels = projectTaskLabels(useMessages());
  const [view, setView] = useState<ProjectWorkView>(() =>
    Storage.getItemSync(WORK_VIEW_KEY) === "tasks" ? "tasks" : "topics",
  );
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Each read asks Git about every linked branch, so it runs only while Tasks shows.
  const tasks = useEnvironmentQuery(
    view === "tasks" ? serverEnvironment.beadsTasks({ environmentId, input: { projectId } }) : null,
  );
  const branchAction = useAtomCommand(
    serverEnvironment.beadsBranchAction,
    "change a bead's branch link",
  );
  const page: ProjectWorkPage = {
    view,
    tasks: {
      data: tasks.data,
      pending: tasks.isPending || changing,
      error: changeError ?? tasks.error,
      labels,
      canChange: canOperate && connected,
      canRefresh: connected,
    },
  };
  const onAction = (action: ProjectPageAction): boolean => {
    switch (action.kind) {
      case "work-view":
        Storage.setItemSync(WORK_VIEW_KEY, action.view);
        setView(action.view);
        return true;
      case "tasks-refresh":
        setChangeError(null);
        if (connected) tasks.refresh();
        return true;
      case "branch-action": {
        if (!canOperate || !connected) return true;
        const { kind: _kind, ...request } = action;
        setChangeError(null);
        setChanging(true);
        void branchAction({ environmentId, input: { projectId, ...request } }).then((outcome) => {
          setChanging(false);
          if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
            const error = squashAtomCommandFailure(outcome);
            setChangeError(error instanceof Error ? error.message : gt`An error occurred.`);
          }
          tasks.refresh();
        });
        return true;
      }
      default:
        return false;
    }
  };
  /** The page's own refresh, which reads the tasks again while they show. */
  const refresh = () => {
    if (view === "tasks" && connected) tasks.refresh();
  };
  return { view, page, onAction, refresh };
}
