import { useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  EnvironmentId,
  ThreadId,
  type ProjectId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useThreadBeads } from "../beads/useThreadBeads";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import {
  useWorkspaceBackAffordance,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useThreadGitMenuDefinition, type ThreadGitControlsProps } from "./ThreadGitControls";
import { buildThreadHeaderItems } from "./threadHeaderItems";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly projectId: ProjectId | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
  readonly onOpenBeadsInspector?: () => void;
  /** A fork with a finished run can merge it back; the title is its source thread's. */
  readonly mergeBack?: {
    readonly targetTitle: string | null;
    readonly onPress: () => void;
  };
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const showBack = useWorkspaceBackAffordance();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const threadId = ThreadId.make(String(props.gitControls.threadId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const beads = useThreadBeads({
    environmentId,
    projectId: props.projectId,
    threadId,
    onOpenTask: props.onReturnToThread,
  });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const paneVisible = panes.auxiliaryPaneVisible;
  const filesVisible =
    (props.inspectorMode === "files" || props.inspectorMode === "route") && paneVisible;
  const agentsVisible = props.inspectorMode === "agents" && paneVisible;
  const beadsVisible = props.inspectorMode === "beads" && paneVisible;
  const openAgents = props.onOpenAgentsInspector;
  const openBeads = props.onOpenBeadsInspector;
  const openTerminal =
    props.hasThreadCwd &&
    props.gitControls.hasThread !== false &&
    (canReadTerminal || canOperateTerminal)
      ? () =>
          void navigation.navigate("ThreadTerminal", {
            environmentId: String(environmentId),
            threadId: String(threadId),
          })
      : undefined;
  const beadsOpenCount =
    beads?.status.state === "running"
      ? beads.status.thread.filter((issue) => issue.status !== "closed").length
      : 0;
  const { actions, menu } = buildThreadHeaderItems({
    labels: {
      files: filesVisible ? gt`Close files` : gt`Open files`,
      threadPage: gt`Thread page`,
      menu: gt`Thread actions`,
    },
    files: props.hasThreadCwd
      ? {
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        }
      : null,
    threadPage: props.gitControls.onOpenThreadPage,
    agents:
      props.hasSubagents && openAgents
        ? {
            title: gt`Agents`,
            icon: "person.2",
            selected: agentsVisible,
            onPress: agentsVisible ? toggleAuxiliaryPane : openAgents,
          }
        : null,
    beads:
      beads !== null && openBeads
        ? {
            title: gt`Beads`,
            icon:
              beads.status.state === "running" ? "circle.inset.filled" : "exclamationmark.triangle",
            ...(beadsOpenCount > 0 ? { subtitle: gt`${{ count: beadsOpenCount }} open` } : {}),
            selected: beadsVisible,
            onPress: beadsVisible ? toggleAuxiliaryPane : openBeads,
          }
        : null,
    gitMenu,
    terminal: openTerminal
      ? { title: gt`Open terminal`, icon: "terminal", onPress: openTerminal }
      : null,
    editor:
      props.cwd && serverConfig?.availableEditors.includes("devin")
        ? {
            title: gt`Open in ${{ editor: "Devin" }}`,
            icon: "desktopcomputer",
            subtitle: serverConfig.environment.label,
            disabled: !canOperate,
            onPress: async () => {
              if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
                return;
              const result = await openInEditor({
                environmentId,
                input: { cwd: props.cwd, editor: "devin" },
              });
              if (AsyncResult.isFailure(result)) {
                Dialog.alert(
                  gt`Open in ${{ editor: "Devin" }}`,
                  String(Cause.squash(result.cause)),
                );
              }
            },
          }
        : null,
    mergeBack: props.mergeBack
      ? {
          title: props.mergeBack.targetTitle
            ? gt`Merge back to ${{ title: props.mergeBack.targetTitle }}`
            : gt`Merge back to source`,
          icon: PullRequestGlyph.merged,
          subtitle: gt`Bring this thread's latest turn into its source`,
          disabled: !canOperate,
          onPress: props.mergeBack.onPress,
        }
      : null,
  });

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
      actions={actions}
      menus={menu === null ? [] : [menu]}
      hideBottomBorder
    />
  );
}
