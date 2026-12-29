import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectWorkView } from "@t3tools/project-dashboard-dom/tasks";
import { projectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import Storage from "expo-sqlite/kv-store";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";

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
  // A second abandon or restore waits until the first one answers.
  const changeInFlight = useRef(false);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Each read asks Git about every linked branch, so it runs only while Tasks shows.
  const tasks = useEnvironmentQuery(
    view === "tasks" ? serverEnvironment.beadsTasks({ environmentId, input: { projectId } }) : null,
  );
  const branchAction = useAtomCommand(
    serverEnvironment.beadsBranchAction,
    "change a bead's branch link",
  );
  const ownerAction = useAtomCommand(
    serverEnvironment.beadsOwnerAction,
    "change a bead as the owner",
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
  /** Reads the tasks again while they show, and drops the last change's error. */
  const refresh = () => {
    if (page.tasks.pending) return;
    setChangeError(null);
    if (view === "tasks" && connected) tasks.refresh();
  };
  /** One branch change or close at a time; the tasks are read again after it answers. */
  const change = (send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (!canOperate || !connected || changeInFlight.current) return;
    changeInFlight.current = true;
    setChangeError(null);
    setChanging(true);
    // Started inside a promise, so even a throw before it returns resets the flags below.
    void Promise.resolve()
      .then(send)
      .then((outcome) => {
        if (outcome._tag === "Failure" && isAtomCommandInterrupted(outcome)) return;
        if (outcome._tag === "Failure") {
          const error = squashAtomCommandFailure(outcome);
          setChangeError(error instanceof Error ? error.message : gt`An error occurred.`);
        }
        tasks.refresh();
      })
      .catch(() => setChangeError(gt`An error occurred.`))
      .finally(() => {
        changeInFlight.current = false;
        setChanging(false);
      });
  };
  const onAction = (action: ProjectPageAction): boolean => {
    switch (action.kind) {
      case "work-view":
        Storage.setItemSync(WORK_VIEW_KEY, action.view);
        setView(action.view);
        return true;
      case "tasks-refresh":
        refresh();
        return true;
      case "branch-action": {
        const { kind: _kind, ...request } = action;
        change(() => branchAction({ environmentId, input: { projectId, ...request } }));
        return true;
      }
      case "task-close":
        change(() =>
          ownerAction({
            environmentId,
            input: { projectId, issueId: action.issueId, action: "close" },
          }),
        );
        return true;
      case "task-keep":
        change(() =>
          ownerAction({
            environmentId,
            input: { projectId, issueId: action.issueId, action: "keep" },
          }),
        );
        return true;
      default:
        return false;
    }
  };
  /** The tasks are being read or changed, so the page's own refresh waits. */
  const refreshing = view === "tasks" && page.tasks.pending;
  return { view, page, onAction, refresh, refreshing };
}
