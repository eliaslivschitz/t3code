import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  beadsIsSetUp,
  type BeadsProjectStatus,
  type BeadsThreadIssue,
  type EnvironmentId,
  type MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "../settings/settings-navigation";

export interface ThreadBeadsMenuLabels {
  readonly beads: string;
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
}

function statusLabel(status: string, labels: ThreadBeadsMenuLabels): string {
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

/**
 * The thread's tasks as sentences that open their prompt, then Git as one nested row, then a
 * quiet footer. `flattenSections` draws each titled section as a heading row over its tasks, for
 * Android's menu, which would otherwise nest a titled section as a submenu.
 */
export function buildThreadBeadsMenu(input: {
  readonly status: BeadsProjectStatus;
  readonly gitMenu: AppBarMenu | null;
  readonly labels: ThreadBeadsMenuLabels;
  readonly onOpenMessage: (messageId: MessageId) => void;
  readonly onRefresh: () => void;
  readonly onSettings: () => void;
  readonly onRestart: () => void;
  readonly flattenSections?: boolean;
}): AppBarMenu {
  const { status, gitMenu, labels } = input;
  const running = status.state === "running";
  const openTasks = running ? status.thread.filter((issue) => issue.status !== "closed") : [];
  const doneTasks = running ? status.thread.filter((issue) => issue.status === "closed") : [];

  const taskItem = (issue: BeadsThreadIssue): AppBarMenuItem => {
    const { sourceMessageId } = issue;
    return {
      id: `beads-task:${issue.id}`,
      title: issue.title,
      subtitle: `${statusLabel(issue.status, labels)} · P${issue.priority}`,
      disabled: sourceMessageId === null,
      onPress: () => {
        if (sourceMessageId !== null) input.onOpenMessage(sourceMessageId);
      },
    };
  };
  const section = (
    id: string,
    title: string,
    items: ReadonlyArray<AppBarMenuItem>,
  ): ReadonlyArray<AppBarMenuItem> =>
    input.flattenSections
      ? [{ id: `${id}-heading`, title, disabled: true, onPress: () => {} }, ...items]
      : [{ id, title, inline: true, items }];

  const items: Array<AppBarMenuItem> = [];
  if (status.state === "embedded") {
    items.push({
      id: "beads-down",
      title: labels.cannotOpen,
      icon: "exclamationmark.triangle",
      onPress: input.onSettings,
    });
  } else if (!running) {
    items.push({
      id: "beads-down",
      title: labels.notRunning,
      subtitle: status.error ?? labels.startsLater,
      icon: "exclamationmark.triangle",
      onPress: input.onRestart,
    });
  } else {
    items.push(
      ...section(
        "beads-thread",
        labels.thisThread,
        status.thread.length === 0
          ? [{ id: "beads-empty", title: labels.noTasks, disabled: true, onPress: () => {} }]
          : openTasks.map(taskItem),
      ),
    );
    if (doneTasks.length > 0) {
      items.push(...section("beads-done", labels.done, doneTasks.map(taskItem)));
    }
  }
  if (gitMenu !== null) {
    const gitStatus = gitMenu.items.find((item) => item.id === "git-status");
    items.push({
      id: "thread-git-submenu",
      // A submenu row has no second line, so the branch and its state follow the name.
      title: [
        gitMenu.title,
        gitStatus?.title,
        gitStatus && "subtitle" in gitStatus ? gitStatus.subtitle : undefined,
      ]
        .filter(Boolean)
        .join(" · "),
      icon: typeof gitMenu.icon === "string" ? gitMenu.icon : gitMenu.icon.ios,
      items: gitMenu.items,
    });
  }
  items.push({
    id: "beads-footer",
    inline: true,
    items: [
      {
        id: "beads-refresh",
        title: labels.refresh,
        icon: "arrow.clockwise",
        onPress: input.onRefresh,
      },
      {
        id: "beads-settings",
        title: labels.settings,
        icon: "gearshape",
        onPress: input.onSettings,
      },
    ],
  });

  return {
    title: labels.beads,
    icon: running ? "circle.inset.filled" : "exclamationmark.triangle",
    status: openTasks.length === 0 ? labels.beads : labels.openCount(openTasks.length),
    separateBackground: false,
    items,
  };
}

/**
 * The thread's main menu once this project is known to have a Beads database: the tasks this
 * thread made, with Git nested below them. Null leaves Git in its place.
 */
export function useThreadBeadsMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly gitMenu: AppBarMenu | null;
  /** Brings the thread back on screen, for a surface that covers it. */
  readonly onOpenTask?: (() => void) | undefined;
}): AppBarMenu | null {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, projectId, threadId, gitMenu, onOpenTask } = input;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const restart = useAtomCommand(serverEnvironment.beadsRestart);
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

  return buildThreadBeadsMenu({
    status,
    gitMenu,
    labels: {
      beads: gt`Beads`,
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
    },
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
    flattenSections: Platform.OS === "android",
  });
}
