import { useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useThreadBeads } from "../beads/useThreadBeads";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import {
  useWorkspaceBackAffordance,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { buildThreadHeaderActions, type ThreadMenuRow } from "./threadHeaderItems";

/** The thread bar's chrome, shared by saved threads and drafts. */
export function ThreadBar(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly onReturnToThread?: () => void;
  readonly actions?: ReadonlyArray<AppBarAction>;
  readonly menu?: AppBarMenu | null;
}) {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const showBack = useWorkspaceBackAffordance();
  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={showBack ? goBack : undefined}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={props.actions}
      menus={props.menu ? [props.menu] : []}
      hideBottomBorder
    />
  );
}

/** Opens the folder in Devin on the environment's machine, when it has Devin. */
export function useOpenInDevinRow(
  environmentId: EnvironmentId,
  cwd: string | null,
): ThreadMenuRow | null {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  if (!cwd || !serverConfig?.availableEditors.includes("devin")) return null;
  return {
    title: gt`Open in ${{ editor: "Devin" }}`,
    icon: "desktopcomputer",
    subtitle: serverConfig.environment.label,
    disabled: !canOperate,
    onPress: async () => {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
      const result = await openInEditor({ environmentId, input: { cwd, editor: "devin" } });
      if (AsyncResult.isFailure(result)) {
        Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
      }
    },
  };
}

/** A saved thread's bar: Beads, the thread page, and the Thread actions pane. */
export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly onReturnToThread?: () => void;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenThreadPage: (() => void) | undefined;
  readonly onOpenBeadsInspector: () => void;
  readonly onOpenActionsInspector: () => void;
}) {
  const gt = useGT();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const beads = useThreadBeads({
    environmentId: props.environmentId,
    projectId: props.projectId,
    threadId: props.threadId,
    onOpenTask: props.onReturnToThread,
  });
  const paneVisible = panes.auxiliaryPaneVisible;
  const beadsVisible = props.inspectorMode === "beads" && paneVisible;
  const actionsVisible = props.inspectorMode === "actions" && paneVisible;
  const beadsOpenCount =
    beads?.status.state === "running"
      ? beads.status.thread.filter((issue) => issue.status !== "closed").length
      : 0;
  const actions = buildThreadHeaderActions({
    labels: { threadPage: gt`Thread page`, actions: gt`Thread actions` },
    beads:
      beads === null
        ? null
        : {
            title: gt`Beads`,
            icon:
              beads.status.state === "running" ? "circle.inset.filled" : "exclamationmark.triangle",
            ...(beadsOpenCount > 0 ? { subtitle: gt`${{ count: beadsOpenCount }} open` } : {}),
            selected: beadsVisible,
            onPress: beadsVisible ? toggleAuxiliaryPane : props.onOpenBeadsInspector,
          },
    threadPage: props.onOpenThreadPage,
    actionsPane: {
      selected: actionsVisible,
      onPress: actionsVisible ? toggleAuxiliaryPane : props.onOpenActionsInspector,
    },
  });

  return (
    <ThreadBar
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onReturnToThread={props.onReturnToThread}
      actions={actions}
    />
  );
}
