import { part, plural, useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isStudioThread } from "@t3tools/contracts/studioCanvases";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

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
import { useCachedThreadPageState } from "../../state/threadPageCache";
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
import { StudioSidebarSession } from "./StudioBrowserSheet";
import { StudioActionsSheet } from "./StudioActionsSheet";
import { useLiveScreenActions } from "../voice-input/useLiveScreenActions";
import { useThreadCanvasLook } from "./useThreadCanvasLook";
import { buildThreadHeaderActions, type ThreadMenuRow } from "./threadHeaderItems";
import type { ThreadPageControls } from "./ThreadPagePane";

/** The thread bar's chrome, shared by saved threads and drafts. */
interface StudioTitle {
  /** `null` while the canvas is still loading. */
  readonly controls: ThreadStudioControls | null;
  readonly close: () => void;
  readonly onOpenThreadPage?: (() => void) | undefined;
  readonly onOpenThreadActions?: (() => void) | undefined;
}

interface PageTitle {
  /** `null` until the page reports itself. */
  readonly controls: ThreadPageControls | null;
  readonly close: () => void;
}

export function ThreadBar(props: {
  readonly studio?: StudioTitle | undefined;
  readonly page?: PageTitle | undefined;
  /** Set where the canvas can open from the chat: the bar then shows Canvas, Page and Chat. */
  readonly onOpenStudio?: (() => void) | undefined;
  /** Missing only for the Studio's draft. */
  readonly threadId?: ThreadId;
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
  const [studioSheetOpen, setStudioSheetOpen] = useState(false);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${thread.environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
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
  const canvasOpen = props.studio !== undefined;
  const { page } = props;
  const closeView = props.studio?.close ?? page?.close;
  const studio = props.studio?.controls;
  const canvas = useThreadCanvasLook(props.threadId);
  const overviewShown = page?.controls?.overviewShown === true;
  const pageActions = (props.actions ?? [])
    .filter((action) => action.icon === "doc.text")
    .map((action) =>
      page
        ? {
            ...action,
            selected: !overviewShown,
            onPress: () => page.controls?.showOverview?.(false),
          }
        : action,
    );

  const choosesPipeline = studio?.pipelines?.length !== 0;
  if (!studio && studioSheetOpen) setStudioSheetOpen(false);
  const archiveStudio = (chat: EnvironmentThreadShell) =>
    void Dialog.confirm({
      title: gt`Archive Studio chat?`,
      message: gt`Studio starts a new chat the next time you open it. You can restore this one from Archive.`,
      confirmText: gt({ context: "verb, thread action" })`Archive`,
      destructive: true,
      onConfirm: async () => {
        if (await triage.archiveThread(chat)) goBack();
      },
    });
  const otherActions = (props.actions ?? []).filter((action) => action.icon !== "doc.text");
  const showCanvas = canvasOpen ? studio?.choose : props.onOpenStudio;
  const showChat: AppBarAction = {
    accessibilityLabel: gt`Show chat`,
    icon: "bubble.left.and.bubble.right",
    selected: closeView === undefined,
    separateBackground: false,
    pinned: true,
    onPress: () => closeView?.(),
  };
  const views: ReadonlyArray<AppBarAction> = [
    ...(canvasOpen || props.onOpenStudio
      ? [
          {
            accessibilityLabel: canvas.title,
            icon: canvas.icon,
            selected: canvasOpen,
            // The open canvas chooses among its pipelines, where it has any.
            onPress: () => (!canvasOpen || choosesPipeline) && showCanvas?.(),
            separateBackground: false,
            pinned: true,
          },
        ]
      : []),
    ...pageActions,
    showChat,
  ];
  const showOverview = page?.controls?.showOverview;
  const actions = page
    ? [
        ...views,
        ...(showOverview
          ? [
              {
                accessibilityLabel: gt`Thread overview`,
                icon: "square.grid.2x2" as const,
                selected: overviewShown,
                separateBackground: false,
                pinned: true,
                onPress: () => showOverview(!overviewShown),
              },
            ]
          : []),
      ]
    : canvasOpen || props.onOpenStudio
      ? [...views, ...otherActions]
      : props.actions;
  useLiveScreenActions(thread?.environmentId, thread?.id, !canvasOpen && customFor === null, () => {
    const buttons = (actions ?? []).filter(
      (action) =>
        !(action.selected && views.includes(action)) &&
        !action.disabled &&
        !action.loading &&
        !action.destructive,
    );
    const menuItems = titleMenu.flatMap((item) => ("items" in item ? item.items : [item]));
    /* oxlint-disable t3code/no-untranslated-copy -- live action metadata */
    return [
      ...buttons.map((action) => ({
        id:
          "header_" +
          (action.selected ? "hide_" : "open_") +
          action.accessibilityLabel
            .toLowerCase()
            .replace(/^open /, "")
            .replace(/[^a-z0-9]+/g, "_"),
        description:
          (action.selected ? "Hide " : "Open ") + action.accessibilityLabel.replace(/^Open /, ""),
        run: () => {
          action.onPress();
          return "Requested thread navigation.";
        },
      })),
      ...menuItems.flatMap((item) =>
        "onPress" in item && !item.destructive && !item.disabled
          ? [
              {
                id: "thread_menu_" + item.id,
                description:
                  (titleMenu.includes(item) ? "Thread: " : "Snooze thread: ") +
                  item.title +
                  (item.subtitle ? " " + item.subtitle : ""),
                run: () => {
                  item.onPress();
                  return "Requested the menu action. Check thread state before reporting completion.";
                },
              },
            ]
          : [],
      ),
    ];
    /* oxlint-enable t3code/no-untranslated-copy */
  });
  const bar = (
    <AppBar
      title={props.title}
      {...(studio
        ? {
            interactiveTitle: (
              <Pressable
                accessibilityRole={choosesPipeline ? "button" : "header"}
                accessibilityLabel={`${studio.picker} · ${studio.title}`}
                disabled={!choosesPipeline}
                onPress={studio.choose}
                className="min-h-10 flex-row items-center gap-1.5"
              >
                <SymbolView
                  name="arrow.triangle.branch"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
                <View className="shrink">
                  <View className="flex-row items-center gap-1">
                    <AppText
                      textRole="footnote"
                      numberOfLines={1}
                      className="shrink font-t3-semibold text-header-foreground"
                    >
                      {studio.title}
                    </AppText>
                    {choosesPipeline ? (
                      <SymbolView
                        name="chevron.down"
                        size={11}
                        tintColorClassName="accent-foreground-muted"
                      />
                    ) : null}
                  </View>
                  <AppText textRole="caption" numberOfLines={1} className="text-foreground-muted">
                    {studio.picker}
                  </AppText>
                </View>
              </Pressable>
            ),
            optionsVersion: studio,
          }
        : {
            titleMenu: { items: titleMenu, paneWidth: panes.contentPaneWidth },
            subtitle: page?.controls?.subtitle ?? props.subtitle,
          })}
      subtitleAccent={props.subtitleAccent}
      {...(closeView ? { onBack: closeView, guardBack: true } : {})}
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
              ...views,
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
                separateBackground: false,
                pinned: true,
                disabled: studio.disabled,
                destructive: studio.stopping || studio.icon === "record",
              },
              {
                accessibilityLabel: canvas.actionsTitle,
                icon: "ellipsis.circle" as const,
                onPress: () => setStudioSheetOpen(true),
                separateBackground: false,
                pinned: true,
              },
            ]
          : actions
      }
      menus={studio ? [] : page?.controls ? [page.controls.menu] : props.menu ? [props.menu] : []}
      hideBottomBorder
    />
  );
  const sidebar =
    studio && choosesPipeline && props.studio ? (
      <StudioSidebarSession controls={studio} showChat={props.studio.close} />
    ) : null;
  const studioSheet =
    studio && studioSheetOpen ? (
      <StudioActionsSheet
        title={canvas.actionsTitle}
        studio={studio}
        onClose={() => setStudioSheetOpen(false)}
        onSwitchToChat={props.studio?.close}
        onOpenThreadPage={props.studio?.onOpenThreadPage}
        onOpenThreadActions={props.studio?.onOpenThreadActions}
        onArchive={thread && isStudioThread(thread.id) ? () => archiveStudio(thread) : undefined}
      />
    ) : null;
  if (!thread || !customFor || customFor !== snoozeKey) {
    return studioSheet || sidebar ? (
      <>
        {bar}
        {sidebar}
        {studioSheet}
      </>
    ) : (
      bar
    );
  }
  return (
    <>
      {bar}
      {sidebar}
      {studioSheet}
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
  readonly page?: PageTitle | undefined;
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
  const { environmentId, threadId } = props;
  const pageState = useCachedThreadPageState({ environmentId, threadId });
  const canAnswerPage = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  // A viewer who may not answer has no questions waiting.
  const questions = canAnswerPage ? (pageState?.openQuestions ?? 0) : 0;
  const actions = buildThreadHeaderActions({
    labels: {
      threadPage:
        questions > 0
          ? gt`Thread page, ${plural(
              { count: questions },
              {
                one: part`${{ count: questions }} question waits for you`,
                other: part`${{ count: questions }} questions wait for you`,
              },
            )}`
          : gt`Thread page`,
      actions: gt`Thread actions`,
    },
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
    threadPageQuestions: questions,
    actionsPane: {
      selected: actionsVisible,
      onPress: actionsVisible ? toggleAuxiliaryPane : props.onOpenActionsInspector,
    },
  });

  return (
    <ThreadBar
      studio={
        props.studio
          ? {
              ...props.studio,
              onOpenThreadPage: props.onOpenThreadPage,
              onOpenThreadActions: props.onOpenActionsInspector,
            }
          : undefined
      }
      page={props.page}
      onOpenStudio={props.onOpenStudio}
      threadId={threadId}
      thread={props.thread}
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onReturnToThread={props.onReturnToThread}
      actions={actions}
    />
  );
}
