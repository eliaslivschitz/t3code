import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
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
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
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
interface StudioTitle {
  readonly controls: ThreadStudioControls;
  readonly close: () => void;
}

export function ThreadBar(props: {
  readonly studio?: StudioTitle | undefined;
  readonly onOpenStudio?: (() => void) | undefined;
  readonly thread?: EnvironmentThreadShell;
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
  const m = useMessages();
  const { panes } = useWorkspacePaneState();
  const environmentId = props.thread?.environmentId ?? null;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${thread.environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (props.onOpenStudio) {
    titleMenu.push({
      id: "studio",
      title: gt`Studio`,
      icon: "waveform",
      onPress: props.onOpenStudio,
    });
  }
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const studio = props.studio?.controls;
  const bar = (
    <AppBar
      title={props.title}
      {...(studio
        ? {
            interactiveTitle: (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${props.title} · ${studio.picker} · ${studio.title}`}
                onPress={studio.choose}
                className="min-h-10 flex-row items-center gap-1"
              >
                <SymbolView
                  name="arrow.triangle.branch"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
                <View className="shrink">
                  <AppText numberOfLines={1} className="text-xs font-semibold">
                    {props.title}
                  </AppText>
                  <AppText numberOfLines={1} className="text-xs text-muted-foreground">
                    {studio.title}
                  </AppText>
                </View>
              </Pressable>
            ),
            optionsVersion: studio,
            onClose: props.studio?.close,
            closeAccessibilityLabel: gt`Return to chat`,
            closeIcon: "bubble.left.and.bubble.right" as const,
          }
        : {
            titleMenu: { items: titleMenu, paneWidth: panes.contentPaneWidth },
            subtitle: props.subtitle,
          })}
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
      actions={
        studio
          ? [
              ...(studio.canAdd !== false
                ? [
                    {
                      accessibilityLabel: gt`Add node`,
                      icon: "plus" as const,
                      onPress: studio.add,
                      pinned: true,
                    },
                  ]
                : []),
              {
                accessibilityLabel: studio.label,
                icon: studio.stopping
                  ? "stop.fill"
                  : studio.icon === "record"
                    ? "circle.fill"
                    : studio.icon === "check"
                      ? "checkmark"
                      : "play",
                onPress: studio.go,
                pinned: true,
                disabled: studio.disabled,
                destructive: studio.stopping || studio.icon === "record",
              },
            ]
          : props.actions
      }
      menus={
        studio
          ? [
              {
                title: gt`Canvas actions`,
                icon: "ellipsis.circle",
                items: [
                  {
                    id: "undo",
                    title: gt`Undo`,
                    icon: "arrow.uturn.backward",
                    disabled: !studio.canUndo,
                    onPress: studio.undo,
                  },
                  {
                    id: "redo",
                    title: gt`Redo`,
                    icon: "arrow.uturn.forward",
                    disabled: !studio.canRedo,
                    onPress: studio.redo,
                  },
                  {
                    id: "fit",
                    title: gt`Fit to screen`,
                    icon: "arrow.up.left.and.arrow.down.right",
                    onPress: studio.fit,
                  },
                  {
                    id: "tidy",
                    title: gt`Tidy cards`,
                    icon: "flowchart",
                    onPress: studio.tidy,
                  },
                  {
                    id: "boards",
                    title: gt`Templates and saved`,
                    icon: "square.grid.2x2",
                    onPress: studio.boards,
                  },
                ],
              },
            ]
          : props.menu
            ? [props.menu]
            : []
      }
      hideBottomBorder
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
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
  readonly studio?: StudioTitle | undefined;
  readonly onOpenStudio?: (() => void) | undefined;
  readonly thread?: EnvironmentThreadShell;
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
      studio={props.studio}
      onOpenStudio={props.onOpenStudio}
      thread={props.thread}
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onReturnToThread={props.onReturnToThread}
      actions={actions}
    />
  );
}
