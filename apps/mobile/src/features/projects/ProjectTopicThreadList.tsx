import { useAtomValue } from "@effect/atom-react";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildThreadListRowItems,
  partitionThreadList,
  resolveThreadListWokeAt,
  threadListRowsAreEqual,
  type ThreadListItem,
  type ThreadListThreadRow,
} from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectScript } from "@t3tools/contracts/project";
import type { ProjectAndroidRelease } from "@t3tools/contracts/projectDashboard";
import type { SidebarRowLayout, SidebarRowToken } from "@t3tools/client-runtime/thread-row-layout";
import {
  compactNumber,
  LANE_COLORS,
  TOPIC_TONE_COLORS,
  costLabel,
  type OverviewGroup,
  type OverviewThread,
  type ProjectPulseScheduledTask,
} from "@t3tools/project-dashboard-dom/overview";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useMessages } from "gt-react-native";
import { useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { AppText as Text } from "../../components/ui/AppText";
import type { MessageResolver } from "../../i18n/messages";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { uuidv4 } from "../../lib/uuid";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { ThreadListRow } from "../threads/thread-list-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useThreadRowLayout } from "../threads/thread-row-layout";
import { threadListRecycleType } from "../threads/threadList";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useThreadListSnoozePresets } from "../threads/useThreadList";

type TopicListItem =
  | { readonly type: "empty"; readonly key: string }
  | { readonly type: "no-open"; readonly key: string }
  | { readonly type: "topic"; readonly key: string; readonly group: OverviewGroup }
  | ThreadListThreadRow
  | { readonly type: "record"; readonly key: string; readonly thread: OverviewThread };

const wrapTitle = (tokens: ReadonlyArray<SidebarRowToken>) =>
  tokens.map((token) => (token.id === "title" ? { ...token, form: "wrap" as const } : token));

/** The list beside this page keeps titles to one line; here a thread shows its whole name. */
function wrappedTitleLayout(layout: SidebarRowLayout): SidebarRowLayout {
  return {
    ...layout,
    top: wrapTitle(layout.top),
    middle: wrapTitle(layout.middle),
    bottom: wrapTitle(layout.bottom),
    hidden: wrapTitle(layout.hidden),
  };
}

function TopicHeader(props: {
  readonly group: OverviewGroup;
  readonly open: boolean;
  readonly showUsage: boolean;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly now: number;
  readonly messages: MessageResolver;
  readonly onToggle: () => void;
}) {
  const { group, locale, labels } = props;
  const name = group.topic ?? labels.other;
  const count = (value: number) => value.toLocaleString(locale);
  const lanes = [
    group.needsYou > 0 && {
      key: "needsYou",
      text: `${count(group.needsYou)} ${labels.needsYou}`,
      className: "font-t3-bold text-warning-foreground",
    },
    group.working > 0 && {
      key: "working",
      text: `${count(group.working)} ${labels.working}`,
      className: "font-t3-bold text-primary",
    },
    group.openOnly > 0 && {
      key: "open",
      text: `${count(group.openOnly)} ${labels.openWord}`,
      className: "",
    },
    group.done > 0 && {
      key: "done",
      text: `${count(group.done)} ${labels.settledWord}`,
      className: "",
    },
  ].filter((part) => part !== false);
  const usage = [
    group.partial && labels.moreNotLoaded,
    props.showUsage && group.tokens > 0 && compactNumber(group.tokens, locale),
    props.showUsage &&
      group.costUsd !== null &&
      costLabel(
        { costUsd: group.costUsd, estimated: group.costEstimated, partial: group.costPartial },
        locale,
        labels.partialWord,
      ),
  ].filter(Boolean);
  const updated =
    group.latestUpdatedAt && Number.isFinite(Date.parse(group.latestUpdatedAt))
      ? formatRelativeTimeLabel(group.latestUpdatedAt, props.messages, props.now)
      : null;
  const tone = TOPIC_TONE_COLORS[group.tone % TOPIC_TONE_COLORS.length];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      onPress={props.onToggle}
      className="flex-row items-start gap-2 border-b border-border-subtle px-5 py-2.5 active:opacity-70"
    >
      {/* Sits in the column the thread rows draw their status icon in, so a topic is not a parent of its threads. */}
      <View className="mt-0.5 size-[17px] rounded-md" style={{ backgroundColor: `${tone}59` }} />
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <Text
            className="min-w-0 grow basis-28 text-base font-t3-bold text-foreground"
            style={{ writingDirection: "auto" }}
          >
            {name}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {[updated, count(group.total)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <View className="h-1.5 flex-row gap-0.5 overflow-hidden rounded-full">
          {group.done > 0 ? (
            <View style={{ flexGrow: group.done, backgroundColor: LANE_COLORS.done }} />
          ) : null}
          {group.working > 0 ? (
            <View style={{ flexGrow: group.working, backgroundColor: LANE_COLORS.working }} />
          ) : null}
          {group.needsYou + group.openOnly > 0 ? (
            <View
              style={{
                flexGrow: group.needsYou + group.openOnly,
                backgroundColor: LANE_COLORS.open,
              }}
            />
          ) : null}
          {group.partial ? <View className="w-6 bg-border" /> : null}
        </View>
        <Text className="text-xs text-foreground-muted">
          {lanes.map((part, index) => (
            <Text key={part.key} className={`text-xs text-foreground-muted ${part.className}`}>
              {index > 0 ? " · " : ""}
              {part.text}
            </Text>
          ))}
          {usage.length > 0 ? `${lanes.length > 0 ? " · " : ""}${usage.join(" · ")}` : null}
        </Text>
      </View>
    </Pressable>
  );
}

const releaseWord = (status: ProjectAndroidRelease["status"], labels: ProjectDashboardLabels) =>
  status === "building"
    ? labels.automationBuilding
    : status === "failed"
      ? labels.automationFailed
      : labels.automationIdle;

const flavorSummary = (flavor: ProjectAndroidRelease["plus"]) =>
  flavor.lastVersionCode === null ? "-" : `v${flavor.lastVersionCode}`;

/** Scripts, the Android release and scheduled tasks: one summary line that opens into their rows. */
function TopicFooter(props: {
  readonly androidRelease: ProjectAndroidRelease | undefined;
  readonly scheduledTasks: ReadonlyArray<ProjectPulseScheduledTask>;
  readonly scripts: ReadonlyArray<ProjectScript>;
  readonly labels: ProjectDashboardLabels;
  readonly locale: string;
  readonly onOpenScheduledTask: (taskId: string) => void;
}) {
  const { androidRelease: release, scheduledTasks, scripts, labels, locale } = props;
  const [open, setOpen] = useState(false);
  const enabled = scheduledTasks.filter((task) => task.enabled).length;
  const releaseFacts = release
    ? `${labels.plusFlavor} ${flavorSummary(release.plus)} · ${labels.liteFlavor} ${flavorSummary(release.lite)} · ${releaseWord(release.status, labels)}`
    : "";
  const summary = [
    release &&
      `${labels.plusFlavor} ${flavorSummary(release.plus)} · ${releaseWord(release.status, labels)}`,
    scheduledTasks.length > 0 &&
      `${enabled.toLocaleString(locale)} ${labels.scheduledTasks.toLocaleLowerCase(locale)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className="mt-2 border-t border-border-subtle">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="flex-row flex-wrap items-center gap-2 px-5 py-3 active:opacity-70"
      >
        <Text numberOfLines={1} className="min-w-0 grow basis-24 text-xs text-foreground-muted">
          {summary}
        </Text>
        <Text className="text-xs text-primary">
          {labels.scriptsAndHistory} {open ? "▾" : "▸"}
        </Text>
      </Pressable>
      {open ? (
        <View className="gap-3 px-5 pb-3">
          {scripts.length > 0 ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-bold text-foreground-muted">{labels.scripts}</Text>
              {scripts.map((script) => (
                <View key={script.id} className="flex-row flex-wrap items-baseline gap-2">
                  <Text className="max-w-full text-sm text-foreground">{script.name}</Text>
                  <Text
                    numberOfLines={1}
                    className="min-w-0 grow basis-24 font-mono text-xs text-foreground-muted"
                  >
                    {script.command}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {release ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-bold text-foreground-muted">
                {labels.automations}
              </Text>
              <Text className="text-sm text-foreground">{releaseFacts}</Text>
              {release.failure ? (
                <Text className="text-xs text-danger-foreground">{release.failure.message}</Text>
              ) : null}
            </View>
          ) : null}
          {scheduledTasks.length > 0 ? (
            <View>
              <Text className="pb-1 text-xs font-t3-bold text-foreground-muted">
                {labels.scheduledTasks}
              </Text>
              {scheduledTasks.map((task) => (
                <Pressable
                  key={task.id}
                  accessibilityRole="button"
                  onPress={() => props.onOpenScheduledTask(task.id)}
                  className="flex-row items-center gap-3 py-2 active:opacity-70"
                >
                  <Text
                    numberOfLines={1}
                    className="min-w-0 flex-1 text-sm text-foreground"
                    style={{ writingDirection: "auto" }}
                  >
                    {task.title}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {task.enabled ? labels.enabled : labels.paused}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A project's topics with their threads drawn by the thread list's own row, so a thread looks and
 * acts the same here as in the list beside it. Threads with no local shell (older settled threads)
 * keep a plain row.
 */
export function ProjectTopicThreadList(props: {
  readonly environmentId: EnvironmentId;
  readonly groups: ReadonlyArray<OverviewGroup>;
  /** The open topics, kept by the page so they outlive a switch to its tasks. */
  readonly openKeys: ReadonlySet<string>;
  readonly onOpenKeys: (keys: ReadonlySet<string>) => void;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly showUsage: boolean;
  readonly locale: string;
  readonly labels: ProjectDashboardLabels;
  readonly header: ReactElement;
  /** Hides topics without open threads. */
  readonly openOnly: boolean;
  readonly onShowAll: () => void;
  readonly androidRelease?: ProjectAndroidRelease | undefined;
  readonly scheduledTasks: ReadonlyArray<ProjectPulseScheduledTask>;
  readonly scripts: ReadonlyArray<ProjectScript>;
  readonly onOpenScheduledTask: (taskId: string) => void;
  readonly onOpenThread: (params: ReactNavigation.RootParamList["Thread"]) => void;
  readonly paddingBottom: number;
  readonly refreshing: boolean;
  /** Unset offers no pull. */
  readonly onRefresh: (() => void) | undefined;
}) {
  const { environmentId, labels, locale, showUsage, openKeys } = props;
  const groups = props.openOnly ? props.groups.filter((group) => group.open > 0) : props.groups;
  const messages = useMessages();
  const paneWidth = useWorkspaceSettledContentWidth();
  const listRowLayout = useThreadRowLayout();
  const rowLayout = useMemo(() => wrappedTitleLayout(listRowLayout), [listRowLayout]);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const queuedThreadKeys = useQueuedThreadKeys();
  const actions = useThreadListActions();
  const openThreadPullRequests = useOpenThreadPullRequests();
  const scrollGesture = useNativeGesture();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const projectShells = props.shells.filter((shell) => shell.environmentId === environmentId);
  const now = useThreadListNow(projectShells);
  const { minute: snoozePresetMinute, presetsByEnvironment: resolvedSnoozePresets } =
    useThreadListSnoozePresets(listEnvironments.snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(
    listEnvironments.providersByEnvironmentId,
  );
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScrollBeginDrag: () => openSwipeableRef.current?.close(),
  });

  const partition = partitionThreadList({
    threads: projectShells,
    now,
    queuedThreadKeys,
  });
  const snoozed = new Set(partition.snoozedThreads);
  const settled = new Set(partition.settledThreads);
  const shellById = new Map(projectShells.map((shell) => [shell.id as string, shell]));
  const items: TopicListItem[] =
    props.groups.length === 0
      ? [{ type: "empty", key: "empty" }]
      : groups.length === 0
        ? [{ type: "no-open", key: "no-open" }]
        : [];
  for (const group of groups) {
    items.push({ type: "topic", key: `topic:${group.key}`, group });
    if (!openKeys.has(group.key)) continue;
    const rowItems: ThreadListItem[] = [];
    for (const thread of group.rows) {
      const shell = shellById.get(thread.threadId);
      if (!shell) continue;
      const slim = snoozed.has(shell) || settled.has(shell);
      rowItems.push({
        thread: shell,
        variant: slim ? "slim" : "card",
        snoozed: snoozed.has(shell),
        pinned: !slim && shell.pinnedAt != null,
        wokeAt: slim ? null : resolveThreadListWokeAt(shell, { now }),
        isLast: false,
      });
    }
    const built = new Map(
      buildThreadListRowItems({
        items: rowItems,
        pendingTasks: [],
        snoozeLabelNow: now,
        queuedThreadKeys,
      }).flatMap((item) =>
        item.type === "list-thread" ? [[item.item.thread.id as string, item]] : [],
      ),
    );
    for (const thread of group.rows) {
      const item = built.get(thread.threadId);
      items.push(
        item
          ? { ...item, key: `${group.key}:${item.key}`, showTrailingDivider: true }
          : { type: "record", key: `${group.key}:record:${thread.threadId}`, thread },
      );
    }
  }

  const selectThread = (thread: EnvironmentThreadShell) => {
    openSwipeableRef.current?.close();
    props.onOpenThread({
      environmentId: String(thread.environmentId),
      threadId: String(thread.id),
    });
  };
  const renderItem = ({ item }: { readonly item: TopicListItem }) => {
    if (item.type === "empty") {
      return <Text className="px-5 py-4 text-sm text-foreground-muted">{labels.noThreads}</Text>;
    }
    if (item.type === "no-open") {
      return (
        <View className="items-center gap-3 px-5 py-6">
          <Text className="text-sm text-foreground-muted">{labels.noOpenTopics}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={props.onShowAll}
            className="rounded-full border border-border px-4 py-1.5 active:opacity-70"
          >
            <Text className="text-sm text-foreground">{labels.showAll}</Text>
          </Pressable>
        </View>
      );
    }
    if (item.type === "topic") {
      const { key } = item.group;
      return (
        <TopicHeader
          group={item.group}
          open={openKeys.has(key)}
          showUsage={showUsage}
          locale={locale}
          labels={labels}
          now={Date.parse(now)}
          messages={messages}
          onToggle={() => {
            const next = new Set(openKeys);
            if (!next.delete(key)) next.add(key);
            props.onOpenKeys(next);
          }}
        />
      );
    }
    if (item.type === "record") {
      const { thread } = item;
      return (
        <Pressable
          onPress={() =>
            props.onOpenThread({
              environmentId: String(environmentId),
              threadId: thread.threadId,
            })
          }
          className="border-b border-border-subtle px-5 py-3 active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted" style={{ writingDirection: "auto" }}>
            {thread.title}
          </Text>
        </Pressable>
      );
    }
    const thread = item.item.thread;
    const permissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    return (
      <ThreadListRow
        rowLayout={rowLayout}
        thread={thread}
        variant={item.item.variant}
        outline={item.item.outline}
        hasQueuedMessages={item.hasQueuedMessages}
        snoozed={item.item.snoozed}
        pinned={item.item.pinned}
        wokeAt={item.item.wokeAt}
        snoozePresetMinute={snoozePresetMinute}
        resolvedSnoozePresets={resolvedSnoozePresets.get(thread.environmentId)}
        snoozeWakeLabelText={item.snoozeWakeLabelText}
        timeLabel={item.timeLabel}
        showTrailingDivider={item.showTrailingDivider}
        project={null}
        projectIconFallbacks={undefined}
        projectDisplayName={null}
        hideProjectIcon
        providerInstance={resolveProviderInstance(thread)}
        providers={listEnvironments.providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={null}
        environmentMachine={listEnvironments.machineByEnvironmentId.get(thread.environmentId)}
        pane="screen"
        fullSwipeWidth={paneWidth === null ? undefined : paneWidth - 20}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={openThreadPullRequests}
        onNewThreadOnBranch={(shell) =>
          props.onOpenThread({
            draft: {
              requestId: uuidv4(),
              environmentId: String(shell.environmentId),
              projectId: String(shell.projectId),
              branch: shell.branch,
              worktreePath: shell.worktreePath,
            },
          })
        }
        onDeleteThread={actions.confirmDeleteThread}
        onArchiveThread={actions.archiveThread}
        onRenameThread={actions.renameThread}
        onRegenerateThreadTitle={actions.regenerateThreadTitle}
        titleRegenerationSupported={listEnvironments.titleRegenerationEnvironmentIds.has(
          thread.environmentId,
        )}
        canOperateThread={permissions.canOperateThread}
        triageOnly={permissions.triageOnly}
        canShareWithGuest={permissions.canShareWithGuest}
        canMoveThreads={permissions.canMoveThreads}
        settlementSupported={listEnvironments.settlementEnvironmentIds.has(thread.environmentId)}
        onSettleThread={actions.settleThread}
        snoozeSupported={listEnvironments.snoozeEnvironmentIds.has(thread.environmentId)}
        snoozePresets={listEnvironments.snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={listEnvironments.pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={listEnvironments.autoSettleOptOutEnvironmentIds.has(
          thread.environmentId,
        )}
        onSnoozeThread={actions.snoozeThread}
        onUnsnoozeThread={actions.unsnoozeThread}
        onUnsettleThread={actions.unsettleThread}
        onPinThread={actions.pinThread}
        onUnpinThread={actions.unpinThread}
        onSetThreadAutoSettle={actions.setThreadAutoSettle}
        onSetThreadSettings={actions.setThreadSettings}
        onOpenThreadMcp={actions.openThreadMcp}
        onOpenThreadSkills={actions.openThreadSkills}
        onSwipeableWillOpen={(methods) => {
          if (openSwipeableRef.current !== methods) {
            openSwipeableRef.current?.close();
            openSwipeableRef.current = methods;
          }
        }}
        onSwipeableClose={(methods) => {
          if (openSwipeableRef.current === methods) openSwipeableRef.current = null;
        }}
        simultaneousSwipeGesture={scrollGesture}
      />
    );
  };

  return (
    <SwipeableScrollGateProvider enabled={swipeEnabled}>
      <GestureDetector gesture={scrollGesture}>
        {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- The Android project page has no native header to register with. */}
        <AnimatedLegendList
          data={items}
          drawDistance={500}
          estimatedItemSize={64}
          extraData={{
            openKeys,
            showUsage,
            rowLayout,
            rowPermissionsByEnvironmentId,
            now,
            paneWidth,
          }}
          getItemType={(item) =>
            item.type === "list-thread" ? threadListRecycleType(item.item.variant) : item.type
          }
          itemsAreEqual={(previous, item) =>
            previous.type === "list-thread" &&
            item.type === "list-thread" &&
            threadListRowsAreEqual(previous, item)
          }
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          ListHeaderComponent={props.header}
          ListFooterComponent={
            props.androidRelease || props.scheduledTasks.length > 0 || props.scripts.length > 0 ? (
              <TopicFooter
                androidRelease={props.androidRelease}
                scheduledTasks={props.scheduledTasks}
                scripts={props.scripts}
                labels={labels}
                locale={locale}
                onOpenScheduledTask={props.onOpenScheduledTask}
              />
            ) : undefined
          }
          refreshing={props.refreshing}
          {...(props.onRefresh ? { onRefresh: props.onRefresh } : {})}
          contentContainerStyle={{ paddingBottom: props.paddingBottom }}
          {...scrollGateHandlers}
          recycleItems
          scrollEventThrottle={16}
          style={{ flex: 1 }}
        />
      </GestureDetector>
    </SwipeableScrollGateProvider>
  );
}
