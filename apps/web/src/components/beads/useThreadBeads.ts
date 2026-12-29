import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  beadsIsSetUp,
  type BeadsOwnerActionInput,
  type BeadsProjectStatus,
  type BeadsThreadIssue,
} from "@t3tools/contracts/beads";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { CheckIcon, CircleDotIcon, CircleIcon } from "lucide-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

export type BeadsOwnerAction = BeadsOwnerActionInput["action"];

/** The thread's Beads status while Beads is on and readable here; null otherwise. */
export function useThreadBeadsStatus(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  threadId: ThreadId,
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const enabled =
    useEnvironmentSettings(environmentId, (settings) => settings.beads.enabled) &&
    canRead &&
    projectId !== null;
  const query = useEnvironmentQuery(
    enabled
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId, threadId } })
      : null,
  );
  return {
    enabled,
    status: enabled ? query.data : null,
    refresh: query.refresh,
  };
}

/** The status once this project has a Beads database; null before, so no entry shows. */
export function useSetUpThreadBeads(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  threadId: ThreadId,
) {
  const { status, refresh } = useThreadBeadsStatus(environmentId, projectId, threadId);
  return status !== null && beadsIsSetUp(status.state) ? { status, refresh } : null;
}

/** Restart and the owner's close, reopen and release, for a viewer who may operate the thread. */
export function useThreadBeadsActions(
  environmentId: EnvironmentId,
  status: BeadsProjectStatus,
  refresh: () => void,
) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const restart = useAtomCommand(serverEnvironment.beadsRestart, { label: "restart beads" });
  const ownerAction = useAtomCommand(serverEnvironment.beadsOwnerAction, {
    label: "change a bead as the owner",
  });
  return {
    onRestart: () => {
      if (!canOperate) {
        refresh();
        return;
      }
      void restart({ environmentId, input: { projectId: status.projectId } }).then(refresh);
    },
    /** Null when this client may not close or reopen tasks. */
    onOwnerAction: canOperate
      ? (issue: BeadsThreadIssue, action: BeadsOwnerAction) =>
          void ownerAction({
            environmentId,
            input: { projectId: status.projectId, issueId: issue.id, action },
          }).then((result) => {
            refresh();
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add({
                type: "error",
                title: gt`Could not change ${{ title: issue.title }}`,
                description: error instanceof Error ? error.message : gt`An error occurred.`,
              });
            }
          })
      : null,
  };
}

/** The open tasks first, as the menu, the pane and the header count read them. */
export function splitBeadsTasks(status: BeadsProjectStatus) {
  return {
    openTasks: status.thread.filter((issue) => issue.status !== "closed"),
    doneTasks: status.thread.filter((issue) => issue.status === "closed"),
  };
}

/** A task's status icon and label, as the menu and the pane show them. */
export function useBeadsTaskStatus(status: string) {
  const gt = useGT();
  return status === "closed"
    ? ([CheckIcon, gt({ context: "task status" })`Done`] as const)
    : status === "in_progress"
      ? ([CircleDotIcon, gt({ context: "task status" })`In progress`] as const)
      : status === "blocked"
        ? ([CircleIcon, gt({ context: "task status" })`Blocked`] as const)
        : status === "deferred"
          ? ([CircleIcon, gt({ context: "task status" })`Deferred`] as const)
          : ([CircleIcon, gt({ context: "task status" })`Open`] as const);
}
