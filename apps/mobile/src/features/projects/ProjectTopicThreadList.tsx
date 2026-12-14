import { useAtomValue } from "@effect/atom-react";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SidebarRowLayout, SidebarRowToken } from "@t3tools/client-runtime/thread-row-layout";
import {
  compactNumber,
  LANE_COLORS,
  TOPIC_TONE_COLORS,
  usd,
  type OverviewGroup,
  type OverviewThread,
} from "@t3tools/project-dashboard-dom/overview";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useMemo, useRef, type ReactElement } from "react";
import { Pressable, View } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "../home/thread-swipe-actions";
import { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ThreadListV2Row } from "../threads/thread-list-v2-items";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useThreadRowLayout } from "../threads/thread-row-layout";
import {
  buildThreadListV2ListItems,
  resolveThreadListV2WokeAt,
  threadListV2ListItemsAreEqual,
  threadListV2RecycleType,
  type ThreadListV2Item,
  type ThreadListV2ThreadListItem,
} from "../threads/threadListV2";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useThreadListV2SnoozePresets } from "../threads/useThreadListV2";

type TopicListItem =
  | { readonly type: "legend"; readonly key: string; readonly partial: boolean }
  | { readonly type: "empty"; readonly key: string }
  | { readonly type: "topic"; readonly key: string; readonly group: OverviewGroup }
  | ThreadListV2ThreadListItem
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
  readonly onToggle: () => void;
}) {
  const { group, locale, labels } = props;
  const name = group.topic ?? labels.other;
  const caption = [
    group.open > 0 && `${group.open.toLocaleString(locale)} ${labels.openWord}`,
    group.done > 0 && `${group.done.toLocaleString(locale)} ${labels.settledWord}`,
    group.partial && labels.moreNotLoaded,
    props.showUsage && group.tokens > 0 && compactNumber(group.tokens, locale),
    props.showUsage &&
      group.estimatedUsd !== null &&
      `${usd(group.estimatedUsd, locale)} ${labels.estimatedWord}`,
  ].filter(Boolean);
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
        <View className="flex-row items-baseline gap-3">
          <Text
            className="min-w-0 flex-1 text-base font-t3-bold text-foreground"
            style={{ writingDirection: "auto" }}
          >
            {name}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {group.total.toLocaleString(locale)}
          </Text>
        </View>
        <View className="h-1.5 flex-row gap-0.5 overflow-hidden rounded-full">
          {group.done > 0 ? (
            <View style={{ flexGrow: group.done, backgroundColor: LANE_COLORS.done }} />
          ) : null}
          {group.open > 0 ? (
            <View style={{ flexGrow: group.open, backgroundColor: LANE_COLORS.open }} />
          ) : null}
          {group.partial ? <View className="w-6 bg-border" /> : null}
        </View>
        <Text className="text-xs text-foreground-muted">{caption.join(" · ")}</Text>
      </View>
    </Pressable>
  );
}

function Legend(props: { readonly partial: boolean; readonly labels: ProjectDashboardLabels }) {
  const entries = [
    [LANE_COLORS.done, props.labels.settled],
    [LANE_COLORS.open, props.labels.openLane],
    ...(props.partial ? [[undefined, props.labels.notLoaded] as const] : []),
  ] as const;
  return (
    <View className="flex-row flex-wrap gap-x-3.5 gap-y-2 px-5 pb-2 pt-1">
      {entries.map(([color, label]) => (
        <View key={label} className="flex-row items-center gap-1.5">
          <View
            className={cn("size-2.5 rounded-sm", color === undefined && "bg-border")}
            style={color === undefined ? undefined : { backgroundColor: color }}
          />
          <Text className="text-xs text-foreground-muted">{label}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * A project's topics with their threads drawn by the thread list's own row, so a thread looks and
 * acts the same here as in the list beside it. Threads with no local shell (BB records, older
 * settled threads) keep a plain row.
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
  readonly paddingBottom: number;
  readonly refreshing: boolean;
  /** Unset offers no pull. */
  readonly onRefresh: (() => void) | undefined;
}) {
  const { environmentId, groups, labels, locale, showUsage, openKeys } = props;
  const listRowLayout = useThreadRowLayout();
  const rowLayout = useMemo(() => wrappedTitleLayout(listRowLayout), [listRowLayout]);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const queuedThreadKeys = useQueuedThreadKeys();
  const actions = useThreadListActions();
  const selectDetail = useSelectWorkspaceDetail();
  const openThreadPullRequests = useOpenThreadPullRequests();
  const scrollGesture = useNativeGesture();
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const projectShells = props.shells.filter((shell) => shell.environmentId === environmentId);
  const now = useThreadListNow(projectShells);
  const { presetsByEnvironment: resolvedSnoozePresets } = useThreadListV2SnoozePresets(
    listEnvironments.snoozePresetsByEnvironmentId,
    now,
  );
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(
    listEnvironments.providersByEnvironmentId,
  );
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScrollBeginDrag: () => openSwipeableRef.current?.close(),
  });

  const partition = partitionThreadList({
    threads: projectShells,
    now,
    snoozeEnvironmentIds: listEnvironments.snoozeEnvironmentIds,
    settlementEnvironmentIds: listEnvironments.settlementEnvironmentIds,
    queuedThreadKeys,
  });
  const snoozed = new Set(partition.snoozedThreads);
  const settled = new Set(partition.settledThreads);
  const shellById = new Map(projectShells.map((shell) => [shell.id as string, shell]));
  const items: TopicListItem[] =
    groups.length === 0
      ? [{ type: "empty", key: "empty" }]
      : [{ type: "legend", key: "legend", partial: groups.some((group) => group.partial) }];
  for (const group of groups) {
    items.push({ type: "topic", key: `topic:${group.key}`, group });
    if (!openKeys.has(group.key)) continue;
    const rowItems: ThreadListV2Item[] = [];
    for (const thread of group.rows) {
      const shell = shellById.get(thread.threadId);
      if (!shell) continue;
      const slim = snoozed.has(shell) || settled.has(shell);
      rowItems.push({
        thread: shell,
        variant: slim ? "slim" : "card",
        snoozed: snoozed.has(shell),
        pinned: !slim && shell.pinnedAt != null,
        wokeAt: slim ? null : resolveThreadListV2WokeAt(shell, { now }),
        isLast: false,
      });
    }
    const built = new Map(
      buildThreadListV2ListItems({
        items: rowItems,
        pendingTasks: [],
        snoozeLabelNow: now,
        snoozeEnvironmentIds: listEnvironments.snoozeEnvironmentIds,
        queuedThreadKeys,
      }).flatMap((item) =>
        item.type === "v2-thread" ? [[item.item.thread.id as string, item]] : [],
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
    selectDetail({
      name: "Thread",
      params: { environmentId: String(thread.environmentId), threadId: String(thread.id) },
    });
  };
  const renderItem = ({ item }: { readonly item: TopicListItem }) => {
    if (item.type === "legend") return <Legend partial={item.partial} labels={labels} />;
    if (item.type === "empty") {
      return <Text className="px-5 py-4 text-sm text-foreground-muted">{labels.noThreads}</Text>;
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
      const openable = thread.source !== "bb";
      return (
        <Pressable
          disabled={!openable}
          onPress={() =>
            selectDetail({
              name: "Thread",
              params: { environmentId: String(environmentId), threadId: thread.threadId },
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
      <ThreadListV2Row
        rowLayout={rowLayout}
        thread={thread}
        variant={item.item.variant}
        outline={item.item.outline}
        hasQueuedMessages={item.hasQueuedMessages}
        snoozed={item.item.snoozed}
        pinned={item.item.pinned}
        wokeAt={item.item.wokeAt}
        snoozePresetMinute={item.snoozePresetMinute}
        resolvedSnoozePresets={
          item.snoozePresetMinute === undefined
            ? undefined
            : resolvedSnoozePresets.get(thread.environmentId)
        }
        snoozeWakeLabelText={item.snoozeWakeLabelText}
        timeLabel={item.timeLabel}
        showTrailingDivider={item.showTrailingDivider}
        project={null}
        projectIconFallbacks={undefined}
        hideProjectIcon
        providerInstance={resolveProviderInstance(thread)}
        providers={listEnvironments.providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={null}
        environmentMachine={listEnvironments.machineByEnvironmentId.get(thread.environmentId)}
        pane="screen"
        onSelectThread={selectThread}
        onOpenThreadPullRequests={openThreadPullRequests}
        onNewThreadOnBranch={(shell) =>
          selectDetail({
            name: "Thread",
            params: {
              draft: {
                requestId: uuidv4(),
                environmentId: String(shell.environmentId),
                projectId: String(shell.projectId),
                branch: shell.branch,
                worktreePath: shell.worktreePath,
              },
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
          extraData={{ openKeys, showUsage, rowLayout, rowPermissionsByEnvironmentId }}
          getItemType={(item) =>
            item.type === "v2-thread" ? threadListV2RecycleType(item.item.variant) : item.type
          }
          itemsAreEqual={(previous, item) =>
            previous.type === "v2-thread" &&
            item.type === "v2-thread" &&
            threadListV2ListItemsAreEqual(previous, item)
          }
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          ListHeaderComponent={props.header}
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
