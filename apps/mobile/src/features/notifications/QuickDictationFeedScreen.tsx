import { useAtomValue } from "@effect/atom-react";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type {
  QuickDictationFeedCategory,
  QuickDictationFeedEntry,
  QuickDictationFeedItem,
  QuickDictationFeedSort,
  QuickDictationFeedStatus,
} from "@t3tools/client-runtime/state/quick-dictation-feed";
import { NOTIFICATION_DISMISSED_TAG } from "@t3tools/contracts/threadTags";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { textDirection, withTextDirectionMark } from "@t3tools/shared/textDirection";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { use, useMemo, useState } from "react";
import {
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useProjects } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useWorkspaceState } from "../../state/workspace";
import { FabTopContext } from "../home/FabScrollContext";
import { ThreadListFilters } from "../home/ThreadListFilters";
import { ThreadSwipeable, type ThreadSwipeAccessibility } from "../home/thread-swipe-actions";
import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { useHomeListOptions } from "../home/home-list-options";
import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "../home/homeThreadList";
import { openThreadAction } from "../threads/thread-inspector-navigation";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useQuickDictationFeed } from "./useQuickDictationFeed";

const SORT_OPTIONS: ReadonlyArray<{
  readonly id: QuickDictationFeedSort;
  readonly label: string | Msg;
}> = [
  { id: "created", label: msg({ context: "sort order, newest created first" })`Created` },
  { id: "updated", label: msg("Latest activity") },
  { id: "unread", label: msg("Unread first") },
];

/** Below this width, in unscaled text, the sort label would crowd out the filter chips. */
const SORT_LABEL_MIN_WIDTH = 360;

type FeedCardStatus = QuickDictationFeedStatus | "sending";

const STATUS_LABELS: Record<FeedCardStatus, string | Msg> = {
  "unseen-reply": msg({ context: "notification status, the agent answered" })`Replied`,
  attention: msg("Needs you"),
  working: msg("Working…"),
  sending: msg("Sending…"),
  failed: msg({ context: "notification status" })`Failed`,
  read: msg({ context: "notification status, already seen" })`Read`,
};

const UPDATE_TONE = { pillClassName: "bg-update", textClassName: "text-update-foreground" };

const STATUS_TONES: Record<FeedCardStatus, Omit<StatusTone, "label">> = {
  "unseen-reply": UPDATE_TONE,
  attention: { pillClassName: "bg-warning", textClassName: "text-warning-foreground" },
  working: UPDATE_TONE,
  sending: UPDATE_TONE,
  failed: { pillClassName: "bg-danger", textClassName: "text-danger-foreground" },
  read: { pillClassName: "bg-subtle", textClassName: "text-foreground-muted" },
};

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

function FeedItemSeparator() {
  return <View className="h-2.5" />;
}

function renderFeedScrollView(props: ScrollViewProps) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <ScrollView {...props} />
    </NativeScrollViewMarker>
  );
}

function FeedCard(props: {
  readonly summary: string;
  readonly status: FeedCardStatus;
  readonly unread: boolean;
  readonly topic: string | null;
  readonly projectLabel: string;
  readonly timestamp: string;
  readonly nowMs: number;
  readonly onPress?: () => void;
  readonly swipeAccessibility?: ThreadSwipeAccessibility;
}) {
  const gt = useGT();
  const m = useMessages();
  const direction = textDirection(props.summary);
  // Rows and `textAlign` already mirror on a right-to-left phone.
  const mirrored = (direction === "rtl") !== I18nManager.isRTL;
  const row = mirrored ? "flex-row-reverse" : "flex-row";
  const statusLabel = m(STATUS_LABELS[props.status]);
  const accessibilityLabel = [
    props.unread ? gt`Unread` : null,
    props.summary,
    statusLabel,
    props.topic,
    props.projectLabel,
    formatRelativeTimeLabel(props.timestamp, m, props.nowMs),
  ]
    .filter(Boolean)
    .join(", ");
  const className = cn(
    "gap-2 rounded-2xl border bg-card p-3.5",
    props.unread ? "border-primary/35" : "border-border",
  );
  const content = (
    <>
      <View className={cn("items-start gap-2", row)}>
        {props.unread ? (
          <View className="mt-2 size-2 shrink-0 rounded-full bg-primary-text" />
        ) : null}
        <AppText
          textRole="body"
          className={cn("flex-1", props.unread ? "font-t3-semibold" : "font-t3-medium")}
          numberOfLines={2}
          style={{ writingDirection: direction, textAlign: mirrored ? "right" : "left" }}
        >
          {withTextDirectionMark(props.summary, direction)}
        </AppText>
      </View>
      <View className={cn("items-center gap-2", row)}>
        <View className={cn("min-w-0 flex-1 items-center gap-2", row)}>
          <View className="shrink-0">
            <StatusPill size="compact" label={statusLabel} {...STATUS_TONES[props.status]} />
          </View>
          {props.topic ? (
            <>
              <AppText
                textRole="label"
                className="shrink text-foreground-muted"
                numberOfLines={1}
                style={NATURAL_DIRECTION}
              >
                {props.topic}
              </AppText>
              <AppText textRole="label" className="shrink-0 text-foreground-muted">
                ·
              </AppText>
            </>
          ) : null}
          <AppText
            textRole="label"
            className="shrink text-foreground-muted"
            numberOfLines={1}
            style={NATURAL_DIRECTION}
          >
            {props.projectLabel}
          </AppText>
        </View>
        <AppText textRole="caption" className="shrink-0 tabular-nums text-foreground-muted">
          <RelativeTime timestamp={props.timestamp} />
        </AppText>
      </View>
    </>
  );
  return props.onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={gt`Opens thread`}
      {...props.swipeAccessibility}
      className={cn(className, "active:bg-subtle")}
      onPress={props.onPress}
    >
      {content}
    </Pressable>
  ) : (
    <View accessible accessibilityLabel={accessibilityLabel} className={className}>
      {content}
    </View>
  );
}

/** Swiping a notification away hides it here only; in the Removed filter it swipes back. */
function SwipeableFeedCard(props: {
  readonly item: QuickDictationFeedItem;
  readonly card: Omit<Parameters<typeof FeedCard>[0], "swipeAccessibility">;
  readonly dismissed: boolean;
  readonly sidebar: boolean;
}) {
  const gt = useGT();
  const { width } = useWindowDimensions();
  const background = useUniwindTheme()[props.sidebar ? "--color-header" : "--color-screen"];
  const { thread, key, summary: title } = props.item;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const setTag = useAtomCommand(threadEnvironment.setTag);
  if (!canOperate) return <FeedCard {...props.card} />;
  return (
    <ThreadSwipeable
      resetKey={key}
      threadKey={`notification:${key}`}
      backgroundColor={background}
      fullSwipeWidth={width - 32}
      fullSwipeAction="primary"
      secondaryAction={null}
      onDelete={() => {}}
      primaryAction={{
        accessibilityLabel: props.dismissed
          ? gt`Restore notification ${{ title }}`
          : gt`Remove notification ${{ title }}`,
        icon: props.dismissed ? "arrow.uturn.backward" : "xmark",
        label: props.dismissed
          ? gt({ context: "verb, swipe action" })`Restore`
          : gt({ context: "verb, swipe action" })`Remove`,
        onPress: () => {
          void setTag({
            environmentId: thread.environmentId,
            input: {
              threadId: thread.id,
              tag: NOTIFICATION_DISMISSED_TAG,
              tagged: !props.dismissed,
            },
          });
        },
      }}
      threadTitle={title}
    >
      {(_close, swipeAccessibility) => (
        <FeedCard {...props.card} swipeAccessibility={swipeAccessibility} />
      )}
    </ThreadSwipeable>
  );
}

export function QuickDictationFeedScreen(props: { readonly sidebar?: boolean }) {
  const sidebar = Boolean(props.sidebar);
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabControls();
  const fabTop = use(FabTopContext);
  const contentTopInset = useContentTopInset();
  const { layout, dictateNewThread } = useAdaptiveWorkspaceLayout();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const nowMs = useNowMinuteMs();
  const [sort, setSort] = useState<QuickDictationFeedSort>("created");
  const [categoryKey, setCategoryKey] = useState<string>("all");

  const projects = useProjects();
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environments = useMemo(
    () => homeListFilterEnvironments(workspaceEnvironments, machines),
    [workspaceEnvironments, machines],
  );
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = sidebar ? listOptions.selectedEnvironmentId : null;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
        },
        m,
      ),
    [listOptions.projectGroupingMode, projects, selectedEnvironmentId, m],
  );
  const selectedProjectScope = sidebar
    ? resolveHomeProjectFilterScope(projectScopes, projects, listOptions)
    : null;
  const selectedProjectKey = selectedProjectScope?.key ?? null;
  const selectedProjectKeys = useMemo(
    () =>
      selectedProjectScope
        ? new Set(
            selectedProjectScope.projectRefs.map((ref) =>
              scopedProjectKey(ref.environmentId, ref.projectId),
            ),
          )
        : null,
    [selectedProjectScope],
  );
  const projectFilterOptions = useMemo(
    () => projectScopes.map((scope) => ({ key: scope.key, label: scope.title })),
    [projectScopes],
  );
  const filteredByScope =
    sidebar && (selectedEnvironmentId !== null || selectedProjectKey !== null);

  const {
    items,
    categories: allCategories,
    activeCategoryKey: resolvedCategoryKey,
  } = useQuickDictationFeed({
    sort,
    categoryKey,
    selectedEnvironmentId,
    selectedProjectKeys,
  });
  const categories = sidebar
    ? allCategories.filter((category) => category.kind !== "project")
    : allCategories;

  const columnMetrics = useNativeColumnLayoutMetrics();
  const sortLabel = m(SORT_OPTIONS.find((option) => option.id === sort)!.label);
  const paneWidth = sidebar
    ? (layout.listPaneWidth ?? windowWidth)
    : (columnMetrics?.width ?? windowWidth);
  const showsSortLabel = paneWidth >= SORT_LABEL_MIN_WIDTH * fontScale;
  const sortAccessibilityLabel = gt`Sort notifications, current order: ${{ sortLabel }}`;
  const initialLoading =
    items.length === 0 &&
    (catalogState.isLoadingConnections ||
      catalogState.hasPendingInitialShellSnapshot === true ||
      (!catalogState.hasLoadedShellSnapshot && catalogState.hasPendingShellSnapshot));

  const categoryChip = (category: QuickDictationFeedCategory) => {
    const { count } = category;
    switch (category.kind) {
      case "all":
        return {
          label: gt({ context: "filter, every notification" })`All`,
          accessibilityLabel: gt`All notifications, ${{ count }}`,
        };
      case "unread":
        return {
          label: gt`Unread`,
          accessibilityLabel: gt`Unread notifications, ${{ count }}`,
        };
      case "dismissed":
        return {
          label: gt({ context: "filter, notifications that were removed" })`Removed`,
          accessibilityLabel: gt`Removed notifications, ${{ count }}`,
        };
      case "topic":
        return {
          label: category.label,
          icon: "tag" as const,
          accessibilityLabel: gt`Topic ${{ label: category.label }}, ${{ count }}`,
        };
      case "project":
        return {
          label: category.label,
          icon: "folder" as const,
          accessibilityLabel: gt`Project ${{ label: category.label }}, ${{ count }}`,
        };
    }
  };

  const clearFilters = () => {
    setSelectedEnvironmentId(null);
    setSelectedProjectKey(null);
    setCategoryKey("all");
  };

  const openEntry = (entry: QuickDictationFeedEntry) => {
    if (entry.kind === "pending") return;
    const rootState = rootNavigationRef.getRootState();
    const action = openThreadAction(rootState, {
      environmentId: entry.thread.environmentId,
      threadId: entry.thread.id,
    });
    if (rootNavigationRef.isReady()) {
      rootNavigationRef.dispatch(action);
    } else {
      navigation.dispatch(action);
    }
  };

  // Clear both the dock row and the Assistant button floating above it.
  const bottomPadding =
    Platform.OS === "ios"
      ? Math.max(insets.bottom, 24, workspace?.bottomClearance ?? 0)
      : Math.max(insets.bottom, 16, workspace?.bottomClearance ?? 0, (fabTop ?? 0) + 12);

  return (
    <View
      className={sidebar ? "flex-1 bg-header" : "flex-1 bg-screen"}
      style={{ paddingTop: contentTopInset }}
    >
      <AppBar embedded={sidebar} title={gt`Notifications`} />

      {filteredByScope ? (
        <View>
          <ThreadListFilters
            gutter={0}
            environments={environments}
            projects={projectFilterOptions}
            selectedEnvironmentId={selectedEnvironmentId}
            selectedProjectKey={selectedProjectKey}
            onEnvironmentChange={setSelectedEnvironmentId}
            onProjectChange={setSelectedProjectKey}
          />
        </View>
      ) : null}

      <View className="flex-row items-center border-b border-border">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="flex-1"
          contentContainerClassName="min-h-[48px] items-center gap-2 px-4"
        >
          {categories.length > 1
            ? categories.map((category) => (
                <Chip
                  key={category.key}
                  {...categoryChip(category)}
                  detail={String(category.count)}
                  selected={category.key === resolvedCategoryKey}
                  onPress={() => setCategoryKey(category.key)}
                />
              ))
            : null}
        </ScrollView>
        <Menu
          title={gt`Sort by`}
          accessibilityLabel={sortAccessibilityLabel}
          className="shrink-0 active:opacity-70"
          actions={SORT_OPTIONS.map((option) => ({
            id: option.id,
            title: m(option.label),
            state: option.id === sort ? ("on" as const) : ("off" as const),
          }))}
          onPressAction={({ nativeEvent }) => {
            const option = SORT_OPTIONS.find((candidate) => candidate.id === nativeEvent.event);
            if (option) setSort(option.id);
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sortAccessibilityLabel}
            className="min-h-[48px] min-w-[48px] flex-row items-center justify-center gap-1.5 px-4"
          >
            <SymbolView
              name="arrow.up.arrow.down"
              size={16}
              tintColorClassName={sidebar ? "accent-header-foreground" : "accent-foreground"}
            />
            {showsSortLabel ? (
              <AppText
                textRole="footnote"
                className={cn("font-t3-medium", sidebar && "text-header-foreground")}
                numberOfLines={1}
              >
                {sortLabel}
              </AppText>
            ) : null}
          </Pressable>
        </Menu>
      </View>

      <LegendList
        data={items}
        keyExtractor={(item) => item.key}
        extraData={`${sort}:${nowMs}`}
        renderScrollComponent={renderFeedScrollView}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: bottomPadding,
          flexGrow: items.length === 0 ? 1 : undefined,
        }}
        ItemSeparatorComponent={FeedItemSeparator}
        ListEmptyComponent={
          initialLoading ? (
            <EmptyState
              title={gt`Loading notifications…`}
              detail={gt`Syncing your latest quick dictations.`}
            />
          ) : filteredByScope ? (
            <EmptyState
              title={
                selectedEnvironmentId === null
                  ? gt`No notifications in this project`
                  : selectedProjectKey === null
                    ? gt`No notifications in this environment`
                    : gt`No notifications for this project and environment`
              }
              detail={gt`Clear the filters to see notifications from every project and environment.`}
              actionLabel={gt`Clear filters`}
              onAction={clearFilters}
            />
          ) : (
            <EmptyState
              title={gt`No quick dictations yet`}
              detail={gt`Dictate a request to start a thread. Each one stays here with its reply status.`}
              actionLabel={catalogState.hasConnections ? gt`Start dictation` : undefined}
              onAction={catalogState.hasConnections ? dictateNewThread : undefined}
            />
          )
        }
        renderItem={({ item }) =>
          item.kind === "pending" ? (
            <FeedCard
              summary={item.summary || gt`Voice request`}
              status="sending"
              unread={false}
              topic={null}
              projectLabel={item.projectLabel}
              timestamp={item.createdAt}
              nowMs={nowMs}
            />
          ) : (
            <SwipeableFeedCard
              item={item}
              sidebar={sidebar}
              dismissed={resolvedCategoryKey === "dismissed"}
              card={{
                summary: item.summary,
                status: item.status,
                unread: item.isUnread && resolvedCategoryKey !== "dismissed",
                topic: item.topic,
                projectLabel: item.projectLabel,
                timestamp:
                  sort === "updated"
                    ? new Date(item.updatedAtMs).toISOString()
                    : item.thread.createdAt,
                nowMs,
                onPress: () => openEntry(item),
              }}
            />
          )
        }
      />
    </View>
  );
}
