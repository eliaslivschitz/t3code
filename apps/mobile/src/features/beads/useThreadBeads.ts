import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
import { useGT } from "gt-react-native";
import { Alert } from "react-native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "../settings/settings-navigation";

type BeadsOwnerAction = BeadsOwnerActionInput["action"];

export interface ThreadBeadsLabels {
  readonly openCount: (count: number) => string;
  readonly thisThread: string;
  readonly noTasks: string;
  readonly open: string;
  readonly inProgress: string;
  readonly blocked: string;
  readonly deferred: string;
  readonly done: string;
  readonly cannotOpen: string;
  readonly notRunning: string;
  readonly startsLater: string;
  readonly refresh: string;
  readonly settings: string;
  readonly youClose: string;
  readonly goToPrompt: string;
  readonly closeTask: string;
  readonly reopenTask: string;
  readonly letAgentsClose: string;
}

export function beadsStatusLabel(status: string, labels: ThreadBeadsLabels): string {
  switch (status) {
    case "closed":
      return labels.done;
    case "in_progress":
      return labels.inProgress;
    case "blocked":
      return labels.blocked;
    case "deferred":
      return labels.deferred;
    default:
      return labels.open;
  }
}

export function useThreadBeadsLabels(): ThreadBeadsLabels {
  const gt = useGT();
  return {
    openCount: (count) => gt`${{ count }} open`,
    thisThread: gt`This thread`,
    noTasks: gt`No tasks from this thread yet`,
    open: gt({ context: "task status" })`Open`,
    inProgress: gt({ context: "task status" })`In progress`,
    blocked: gt({ context: "task status" })`Blocked`,
    deferred: gt({ context: "task status" })`Deferred`,
    done: gt({ context: "task status" })`Done`,
    cannotOpen: gt`Beads cannot open this database`,
    notRunning: gt`Beads is not running`,
    startsLater: gt`It starts the next time a thread or agent uses it.`,
    refresh: gt`Refresh`,
    settings: gt`Beads settings`,
    youClose: gt`You close it`,
    goToPrompt: gt`Go to its prompt`,
    closeTask: gt`Close task`,
    reopenTask: gt`Reopen task`,
    letAgentsClose: gt`Let agents close it`,
  };
}

/** What the thread's Beads menu and pane share: the status once this project has a database, and its actions. */
export interface ThreadBeads {
  readonly status: BeadsProjectStatus;
  readonly onOpenMessage: (messageId: MessageId) => void;
  readonly onRefresh: () => void;
  readonly onSettings: () => void;
  readonly onRestart: () => void;
  /** Null when this client may not close or reopen tasks. */
  readonly onOwnerAction: ((issue: BeadsThreadIssue, action: BeadsOwnerAction) => void) | null;
}

/** Null until this project is known to have a Beads database. */
export function useThreadBeads(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  /** Brings the thread back on screen, for a surface that covers it. */
  readonly onOpenTask?: (() => void) | undefined;
}): ThreadBeads | null {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, projectId, threadId, onOpenTask } = input;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const restart = useAtomCommand(serverEnvironment.beadsRestart);
  const ownerAction = useAtomCommand(serverEnvironment.beadsOwnerAction);
  const enabled = config?.settings.beads.enabled === true && projectId !== null && canRead;
  const query = useEnvironmentQuery(
    enabled && projectId !== null
      ? serverEnvironment.beadsProjectStatus({
          environmentId,
          input: threadId === null ? { projectId } : { projectId, threadId },
        })
      : null,
  );
  const status: BeadsProjectStatus | null = enabled ? query.data : null;
  if (status === null || !beadsIsSetUp(status.state)) return null;

  return {
    status,
    onOpenMessage: (messageId) => {
      if (threadId === null) return;
      requestThreadMessageJump(scopedThreadKey(environmentId, threadId), messageId);
      onOpenTask?.();
    },
    onRefresh: query.refresh,
    onSettings: () => openSettings(navigation, "SettingsBeads"),
    onRestart: () => {
      if (!canOperate) {
        query.refresh();
        return;
      }
      void restart({ environmentId, input: { projectId: status.projectId } }).then(query.refresh);
    },
    onOwnerAction: canOperate
      ? (issue, action) =>
          void ownerAction({
            environmentId,
            input: { projectId: status.projectId, issueId: issue.id, action },
          }).then((result) => {
            query.refresh();
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              Alert.alert(
                gt`Could not change ${{ title: issue.title }}`,
                error instanceof Error ? error.message : undefined,
              );
            }
          })
      : null,
  };
}
