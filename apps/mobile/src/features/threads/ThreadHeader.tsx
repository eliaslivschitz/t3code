import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { collectActiveWorkItemThreadIds } from "@t3tools/client-runtime/state/work-items";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ThreadId,
  type WorkItemSummary,
} from "@t3tools/contracts";
import { nextToggleStatus } from "@t3tools/work-items-dom/model";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  useThreadWorkItems,
  useWorkItemThreadRefs,
  workItemEnvironment,
} from "../../state/workItems";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { buildThreadWorkItemsMenu } from "../work-items/thread-work-items-menu";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import {
  useWorkspaceBackAffordance,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const showBack = useWorkspaceBackAffordance();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const rawThreadId = String(props.gitControls.threadId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canReadWorkItems = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const showWorkItemsMenu =
    props.draft !== true &&
    props.gitControls.hasThread !== false &&
    rawThreadId.length > 0 &&
    canReadWorkItems;
  const threadId = showWorkItemsMenu ? ThreadId.make(rawThreadId) : null;
  const threadWorkItems = useThreadWorkItems(environmentId, threadId, showWorkItemsMenu);
  const workItemThreadRefs = useWorkItemThreadRefs(
    environmentId,
    collectActiveWorkItemThreadIds(threadWorkItems.items),
  );
  const updateTask = useAtomCommand(workItemEnvironment.update, { reportFailure: false });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const handleToggleWorkItem = (item: WorkItemSummary) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    void updateTask({
      environmentId,
      input: {
        id: item.id,
        status: nextToggleStatus(item.status),
      },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        // oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision
        Dialog.alert("Could not update task", formatEnvironmentQueryError(result.cause));
      }
    });
  };
  const primaryMenu =
    showWorkItemsMenu && threadId !== null
      ? buildThreadWorkItemsMenu({
          items: threadWorkItems.items,
          threadId,
          threadRefs: workItemThreadRefs,
          canWrite: canOperate,
          isPending: threadWorkItems.isPending,
          error: threadWorkItems.error,
          gitMenu,
          onToggle: handleToggleWorkItem,
          onRetry: threadWorkItems.retry,
          onOpenAllTasks: () => selectTab("tasks"),
        })
      : gitMenu;
  const menus = [primaryMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={showBack ? goBack : undefined}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
