import { useAtomValue } from "@effect/atom-react";
import type {
  QuickDictationFeedCategory,
  QuickDictationFeedEntry,
  QuickDictationFeedSort,
  QuickDictationFeedStatus,
} from "@t3tools/client-runtime/state/quick-dictation-feed";
import { textDirection, withTextDirectionMark } from "@t3tools/shared/textDirection";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, type ScrollViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { RelativeTime } from "../../components/RelativeTime";
import { cn } from "../../lib/cn";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useWorkspaceState } from "../../state/workspace";
import { ThreadListFilters } from "../home/ThreadListFilters";
import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { useHomeListOptions } from "../home/home-list-options";
import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "../home/homeThreadList";
import { openThreadAction } from "../threads/thread-inspector-navigation";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useQuickDictationFeed } from "./useQuickDictationFeed";

const SORT_ORDER: readonly QuickDictationFeedSort[] = ["created", "updated", "unread"];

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

export function QuickDictationFeedScreen(props: { readonly sidebar?: boolean }) {
  const sidebar = Boolean(props.sidebar);
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const workspace = useWorkspaceTabControls();
  const { themeVariables: colors } = useAppearancePreferences();
  const [sort, setSort] = useState<QuickDictationFeedSort>("created");
  const [categoryKey, setCategoryKey] = useState<string>("all");

  const projects = useProjects();
  const { environments: workspaceEnvironments } = useWorkspaceState();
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

  const cycleSort = () => {
    const index = SORT_ORDER.indexOf(sort);
    setSort(SORT_ORDER[(index + 1) % SORT_ORDER.length] ?? "created");
  };

  const sortLabel =
    sort === "created" ? gt`Created` : sort === "updated" ? gt`Latest reply` : gt`Unread first`;

  const categoryLabel = (category: QuickDictationFeedCategory) => {
    if (category.kind === "all") return gt`All`;
    if (category.kind === "unread") return gt`Unread`;
    return category.label;
  };

  const statusMeta = (
    status: QuickDictationFeedStatus,
  ): { readonly label: string; readonly className: string; readonly textClassName: string } => {
    switch (status) {
      case "unseen-reply":
        return {
          label: gt`Replied · Unread`,
          className: "bg-success/15",
          textClassName: "text-success",
        };
      case "attention":
        return {
          label: gt`Needs you`,
          className: "bg-warning/20",
          textClassName: "text-warning",
        };
      case "working":
        return {
          label: gt`Working…`,
          className: "bg-secondary",
          textClassName: "text-muted-foreground",
        };
      case "failed":
        return {
          label: gt`Failed`,
          className: "bg-destructive/15",
          textClassName: "text-destructive",
        };
      case "read":
        return {
          label: gt`Read`,
          className: "bg-secondary",
          textClassName: "text-muted-foreground",
        };
    }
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

  const bottomPadding = Math.max(insets.bottom, workspace?.bottomClearance ?? 24) + 20;

  return (
    <View className={sidebar ? "flex-1 bg-header" : "flex-1 bg-screen"}>
      <AppBar
        embedded={sidebar}
        title={gt`Notifications`}
        trailing={
          <Pressable
            onPress={cycleSort}
            accessibilityRole="button"
            accessibilityLabel={gt`Change sort order`}
            className="flex-row items-center gap-1 rounded-full bg-secondary px-3 py-1.5"
          >
            <SymbolView
              name="arrow.up.arrow.down"
              size={14}
              tintColor={colors["--color-foreground"]}
            />
            <Text className="text-xs font-semibold text-foreground">{sortLabel}</Text>
          </Pressable>
        }
      />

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

      {categories.length > 1 ? (
        <View className="border-b border-border/60 py-2">
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2 px-4"
          >
            {categories.map((category) => {
              const selected = category.key === resolvedCategoryKey;
              return (
                <Pressable
                  key={category.key}
                  onPress={() => setCategoryKey(category.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  className={cn(
                    "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5",
                    selected ? "border-primary bg-primary" : "border-border bg-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-xs font-semibold",
                      selected ? "text-primary-foreground" : "text-foreground",
                    )}
                    style={{ writingDirection: "auto" }}
                  >
                    {categoryLabel(category)}
                  </Text>
                  <Text
                    className={cn(
                      "text-[11px]",
                      selected ? "text-primary-foreground/80" : "text-muted-foreground",
                    )}
                  >
                    {category.count}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <LegendList
        data={items}
        keyExtractor={(item) => item.key}
        extraData={sort}
        renderScrollComponent={renderFeedScrollView}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: bottomPadding,
          flexGrow: items.length === 0 ? 1 : undefined,
        }}
        ItemSeparatorComponent={FeedItemSeparator}
        ListEmptyComponent={
          <EmptyState
            title={
              filteredByScope ? gt`No notifications in this project` : gt`No quick dictations yet`
            }
            detail={
              filteredByScope
                ? gt`Select All projects or clear the filter to see notifications from every project.`
                : gt`Hold the New thread button to dictate. Each request stays here chronologically with its reply status.`
            }
          />
        }
        renderItem={({ item }) => {
          const summary =
            item.kind === "pending" ? item.summary || gt`Voice request` : item.summary;
          const direction = textDirection(summary);
          const rtl = direction === "rtl";
          const summaryStyle = {
            writingDirection: direction,
            textAlign: rtl ? "right" : "left",
          } as const;
          const metadata = cn(
            "flex-row flex-wrap items-center justify-between gap-2",
            rtl && "flex-row-reverse",
          );
          if (item.kind === "pending") {
            return (
              <View className="gap-2 rounded-2xl border border-border bg-card p-3.5 opacity-85">
                <Text
                  className="text-sm font-medium leading-5 text-foreground"
                  numberOfLines={2}
                  style={summaryStyle}
                >
                  {withTextDirectionMark(summary, direction)}
                </Text>
                <View className={metadata}>
                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <View className="rounded-full bg-secondary px-2 py-0.5">
                      <Text className="text-[11px] font-semibold text-muted-foreground">
                        {gt`Sending…`}
                      </Text>
                    </View>
                    <View className="rounded-full bg-secondary px-2 py-0.5">
                      <Text
                        className="text-[11px] text-muted-foreground"
                        style={{ writingDirection: "auto" }}
                      >
                        {item.projectLabel}
                      </Text>
                    </View>
                  </View>
                  <Text className="text-[11px] text-muted-foreground">
                    <RelativeTime timestamp={item.createdAt} />
                  </Text>
                </View>
              </View>
            );
          }

          const badge = statusMeta(item.status);
          const displayIso = sort === "updated" ? item.thread.updatedAt : item.thread.createdAt;
          return (
            <Pressable
              onPress={() => openEntry(item)}
              accessibilityRole="button"
              className={cn(
                "gap-2 rounded-2xl border bg-card p-3.5",
                item.isUnread ? "border-primary/60" : "border-border opacity-85",
              )}
            >
              <View className={cn("flex-row items-start gap-2", rtl && "flex-row-reverse")}>
                {item.isUnread ? (
                  <View className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                ) : null}
                <Text
                  className={cn(
                    "flex-1 text-sm leading-5",
                    item.isUnread
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground",
                  )}
                  numberOfLines={2}
                  style={summaryStyle}
                >
                  {withTextDirectionMark(summary, direction)}
                </Text>
              </View>
              <View className={metadata}>
                <View className="flex-row flex-wrap items-center gap-1.5">
                  <View className={cn("rounded-full px-2 py-0.5", badge.className)}>
                    <Text className={cn("text-[11px] font-semibold", badge.textClassName)}>
                      {badge.label}
                    </Text>
                  </View>
                  {item.topic ? (
                    <View className="rounded-full bg-secondary px-2 py-0.5">
                      <Text
                        className="text-[11px] text-foreground"
                        style={{ writingDirection: "auto" }}
                      >
                        {item.topic}
                      </Text>
                    </View>
                  ) : null}
                  <View className="rounded-full bg-secondary/70 px-2 py-0.5">
                    <Text
                      className="text-[11px] text-muted-foreground"
                      style={{ writingDirection: "auto" }}
                    >
                      {item.projectLabel}
                    </Text>
                  </View>
                </View>
                <Text className="text-[11px] text-muted-foreground">
                  <RelativeTime timestamp={displayIso} />
                </Text>
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}
