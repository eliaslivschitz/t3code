// @effect-diagnostics globalDate:off -- Relative labels follow the viewer's clock on a one-minute tick.
// @effect-diagnostics globalTimers:off -- That tick is a timer, not an Effect clock.
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  AuthWhatsAppReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
} from "@t3tools/client-runtime/state/project-board";
import { fillLabel, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import {
  projectThreadLane,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import {
  indexThreadTopics,
  presentTopicBrowser,
  PROJECT_THREAD_ROW_BUDGET,
  PROJECT_THREAD_ROW_STEP,
} from "@t3tools/shared/projectThreadTopics";
import {
  formatRelativeActivity,
  newestSeenUpdatedAt,
  threadsSinceVisit,
} from "@t3tools/shared/projectVisit";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActionSheetIOS,
  Alert,
  Pressable,
  ScrollView,
  View,
  type TextInputInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useAtomValue } from "@effect/atom-react";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SymbolView } from "../../components/ui/AppSymbol";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { browserTabTitle, latestBrowserTab } from "../browser/browserTabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";

import { beginMobileProjectVisit, useFinishMobileProjectVisit } from "./projectVisitStore";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";

const LANE_BAR: Record<ProjectThreadLane, string> = {
  needsYou: "bg-warning",
  working: "bg-primary",
  open: "bg-foreground/35",
  done: "bg-foreground/15",
};

function useMinuteNow() {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- relative labels follow the clock once a minute, not on every frame
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function changedSince(updatedAt: string, visitedAt: number) {
  const updated = Date.parse(updatedAt);
  return Number.isFinite(visitedAt) && Number.isFinite(updated) && updated > visitedAt;
}

function threadStatusWord(
  thread: { readonly source?: "bb" | "t3" | undefined; readonly archivedAt: string | null },
  mark: ProjectThreadMark | undefined,
  labels: ReturnType<typeof projectDashboardLabels>,
) {
  switch (mark?.state) {
    case "approval":
      return labels.approval;
    case "input":
      return labels.input;
    case "working":
      return labels.working;
    case "settled":
      return labels.settled;
    case "archived":
      return labels.archived;
    default:
      break;
  }
  if (thread.archivedAt) return labels.archived;
  const lane = projectThreadLane(thread, mark);
  if (lane === "needsYou") return labels.needsYou;
  if (lane === "working") return labels.working;
  if (lane === "open") return labels.openLane;
  return labels.done;
}

function directorySignals(
  createdAt: string,
  activity:
    | {
        readonly threadCount: number;
        readonly activeCount: number;
        readonly waitingCount?: number;
        readonly lastActiveAt?: string | null;
      }
    | undefined,
  locale: string,
  now: number,
) {
  return {
    count: activity?.threadCount ?? 0,
    active: activity?.activeCount ?? 0,
    waiting: activity?.waitingCount ?? 0,
    relative: formatRelativeActivity(activity?.lastActiveAt ?? createdAt, locale, now),
  };
}

function Content({
  children,
  refresh,
}: {
  readonly children: ReactNode;
  readonly refresh?: { readonly pending: boolean; readonly run: () => void };
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScreenScrollView
      refreshControl={
        refresh ? (
          <RefreshControl refreshing={refresh.pending} onRefresh={refresh.run} />
        ) : undefined
      }
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-6 px-4 pt-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
    >
      {children}
    </ScreenScrollView>
  );
}

function Notice({ children }: { readonly children: ReactNode }) {
  return (
    <AppText textRole="body" className="px-4 py-3 text-foreground-muted">
      {children}
    </AppText>
  );
}

function ProjectDirectoryRow({
  project,
  title,
  description,
  meta,
  onPress,
  disabled = false,
}: {
  readonly project: EnvironmentProject;
  readonly title: string;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <ListActionRow
      label={title}
      description={description}
      meta={meta}
      disabled={disabled}
      leading={
        <ProjectFavicon
          environmentId={project.environmentId}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={22}
        />
      }
      onPress={onPress}
    />
  );
}

export function ProjectPickerDirectory({
  rows,
  onSelect,
  disabled,
}: {
  readonly rows: ReadonlyArray<{
    readonly project: EnvironmentProject;
    readonly title: string;
    readonly environmentLabel: string;
  }>;
  readonly onSelect: (project: EnvironmentProject) => void;
  readonly disabled: boolean;
}) {
  return (
    <Content>
      <ListSection>
        {rows.map(({ project, title, environmentLabel }) => (
          <ProjectDirectoryRow
            key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
            project={project}
            title={title}
            description={`${environmentLabel} · ${project.workspaceRoot}`}
            disabled={disabled}
            onPress={() => onSelect(project)}
          />
        ))}
      </ListSection>
    </Content>
  );
}

export function ProjectDirectoryScreen() {
  const gt = useGT();
  const locale = useLocale();
  const navigation = useNavigation();
  const projects = useProjects();
  const { environments, isReady } = useEnvironments();
  const activity = projectDirectoryActivity(useQuietThreadShells());
  const labels = projectDashboardLabels(useMessages());
  const now = useMinuteNow();
  const { query, sort, menus, search } = useProjectDirectoryToolbar(labels);
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  const needle = query.trim().toLocaleLowerCase();
  const groups = new Map<EnvironmentId, (typeof projects)[number][]>();
  const activityAt = (p: (typeof projects)[number]) =>
    activity.get(scopedProjectKey(scopeProjectRef(p.environmentId, p.id)))?.lastActiveAt ??
    p.createdAt;
  for (const project of projects) {
    const environmentTitle =
      environments.find((env) => env.environmentId === project.environmentId)?.label ??
      project.environmentId;
    if (
      needle &&
      ![project.title, project.workspaceRoot, environmentTitle].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      )
    )
      continue;
    const group = groups.get(project.environmentId);
    if (group) group.push(project);
    else groups.set(project.environmentId, [project]);
  }
  for (const members of groups.values()) {
    members.sort(
      (a, b) =>
        (sort === "recent" ? activityAt(b).localeCompare(activityAt(a)) : 0) ||
        (sort === "newest" ? b.createdAt.localeCompare(a.createdAt) : 0) ||
        a.title.localeCompare(b.title),
    );
  }
  return (
    <SettingsScreen
      title={gt`Projects`}
      menus={projects.length ? menus : undefined}
      actions={
        projects.length
          ? [
              {
                icon: searchOpen ? "xmark" : "magnifyingglass",
                accessibilityLabel: searchOpen ? gt`Close search` : labels.projectSearch,
                onPress: () => {
                  if (searchOpen) search.onChangeText("");
                  setSearchOpen(!searchOpen);
                },
              },
            ]
          : undefined
      }
    >
      {searchOpen && (
        <View className="px-4 pt-2">
          <SearchField
            {...search}
            inputRef={inputRef}
            accessibilityLabel={labels.projectSearch}
            clearAccessibilityLabel={gt`Clear search`}
          />
        </View>
      )}
      <Content>
        {projects.length === 0 ? (
          <Notice>{isReady ? gt`No projects yet.` : gt`Loading…`}</Notice>
        ) : null}
        {projects.length > 0 && !groups.size && <Notice>{labels.noProjectsMatch}</Notice>}
        {Array.from(groups, ([environmentId, members]) => (
          <ListSection
            key={environmentId}
            title={
              groups.size > 1
                ? (environments.find((env) => env.environmentId === environmentId)?.label ??
                  environmentId)
                : undefined
            }
          >
            {members.map((project) => {
              const signals = directorySignals(
                project.createdAt,
                activity.get(scopedProjectKey(scopeProjectRef(environmentId, project.id))),
                locale,
                now,
              );
              return (
                <ProjectDirectoryRow
                  key={project.id}
                  project={project}
                  title={project.title}
                  description={signals.relative ?? undefined}
                  meta={
                    <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                      <AppText textRole="caption" className="text-foreground-muted">
                        {fillLabel(
                          labels.threadCountLabel,
                          "{count}",
                          signals.count.toLocaleString(locale),
                        )}
                      </AppText>
                      {signals.waiting > 0 ? (
                        <AppText textRole="caption">
                          {fillLabel(
                            labels.needsYouCount,
                            "{count}",
                            signals.waiting.toLocaleString(locale),
                          )}
                        </AppText>
                      ) : null}
                      {signals.active > 0 ? (
                        <AppText textRole="caption">
                          {fillLabel(
                            labels.activeNowCount,
                            "{count}",
                            signals.active.toLocaleString(locale),
                          )}
                        </AppText>
                      ) : null}
                    </View>
                  }
                  onPress={() =>
                    navigation.navigate("ProjectDashboard", {
                      environmentId,
                      projectId: project.id,
                    })
                  }
                />
              );
            })}
          </ListSection>
        ))}
      </Content>
    </SettingsScreen>
  );
}

function Disclosure({
  label,
  description,
  detail,
  meta,
  expanded,
  onPress,
}: {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly meta?: ReactNode;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      className="active:opacity-70"
    >
      <ListRowLayout
        label={label}
        {...(description ? { description } : {})}
        {...(detail ? { detail } : {})}
        {...(meta ? { meta } : {})}
        accessory={
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={15}
            tintColorClassName="accent-icon-muted"
          />
        }
      />
    </Pressable>
  );
}

function ThreadPreview({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const preview = useEnvironmentQuery(
    previewEnvironment.list({ environmentId, input: { threadId } }),
  );
  const tab = latestBrowserTab(
    preview.data?.sessions.filter((tab) => tab.runtime === "server") ?? [],
  );
  if (!tab)
    return (
      <Notice>
        {preview.error ?? (preview.data ? gt`No open browser preview.` : gt`Loading…`)}
      </Notice>
    );
  return (
    <ListActionRow
      icon="safari"
      label={gt`Open browser preview`}
      description={browserTabTitle(tab, m)}
      onPress={() =>
        navigation.navigate("ThreadBrowserPreview", { environmentId, threadId, tabId: tab.tabId })
      }
    />
  );
}

function Dashboard({
  environmentId,
  projectId,
  title,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const labels = projectDashboardLabels(useMessages());
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
  const [lastVisitedAt] = useState(() => beginMobileProjectVisit(projectKey));
  const now = useMinuteNow();
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const canReadWhatsApp = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const canEditTopics = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId }),
  );
  const organizeTopics = useAtomCommand(projectEnvironment.organizeTopics, "organize topics");
  const setThreadTopic = useAtomCommand(projectEnvironment.setThreadTopic, "move thread topic");
  const renameTopic = useAtomCommand(projectEnvironment.renameTopic, "rename topic");
  const moveThread = (threadId: ThreadId, topic: string | null) =>
    void setThreadTopic({ environmentId, input: { threadId, topic } });
  const promptTopic = (
    title: string,
    confirm: string,
    initial: string,
    onSubmit: (name: string) => void,
  ) =>
    Alert.prompt(
      title,
      undefined,
      [
        { text: labels.cancel, style: "cancel" },
        {
          text: confirm,
          onPress: (value?: string) => {
            const name = value?.trim();
            if (name) onSubmit(name);
          },
        },
      ],
      "plain-text",
      initial,
    );
  const chooseTopic = (threadId: ThreadId, current: string | null, names: readonly string[]) => {
    const others = names.filter((name) => name !== current);
    const options = [
      ...others,
      labels.newTopic,
      ...(current === null ? [] : [labels.other]),
      labels.cancel,
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      { title: labels.moveToTopic, options, cancelButtonIndex: options.length - 1 },
      (index) => {
        if (index < others.length) moveThread(threadId, others[index]!);
        else if (index === others.length)
          promptTopic(labels.newTopic, labels.moveThread, "", (name) => moveThread(threadId, name));
        else if (current !== null && index === others.length + 1) moveThread(threadId, null);
      },
    );
  };
  const dashboard = useEnvironmentQuery(
    session || sessionError
      ? serverEnvironment.projectDashboard(
          { environmentId, input: { projectId, timeZone } },
          sessionError ? null : session,
        )
      : null,
  );
  const account = useEnvironmentQuery(
    canReadWhatsApp ? serverEnvironment.whatsappAccount({ environmentId, input: {} }) : null,
  );
  const chats = useEnvironmentQuery(
    account.data
      ? serverEnvironment.whatsappChats({
          environmentId,
          input: {
            sessionId: account.data.sessionId,
            phone: account.data.phone,
            offset: 0,
            search: title.slice(0, 200),
          },
        })
      : null,
  );
  const taskList = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const tasks = taskList.data?.tasks.filter((t) => t.projectId === projectId);
  const [selected, setSelected] = useState<ThreadId | null>(null);
  const [lane, setLane] = useState<"all" | ProjectThreadLane>("all");
  const [threadQuery, setThreadQuery] = useState("");
  const [topicFocus, setTopicFocus] = useState<string | null | undefined>(undefined);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [rowBudget, setRowBudget] = useState(PROJECT_THREAD_ROW_BUDGET);
  const [sinceLimits, setSinceLimits] = useState<Record<string, number>>({});
  const threadSearch = useRef<TextInputInstance | null>(null);
  const shells = useQuietThreadShells();
  const presented = useMemo(
    () => presentedProjectDashboard(shells, environmentId, projectId, dashboard.data ?? null),
    [shells, environmentId, projectId, dashboard.data],
  );
  const client = useMemo(
    () => matchProjectWhatsAppChat(title, chats.data ?? []),
    [title, chats.data],
  );
  const showWhatsApp = Boolean(client || (canReadWhatsApp && account.data));
  const topics = useMemo(() => indexThreadTopics(presented.data.threads), [presented.data.threads]);
  const remoteReady = Boolean(dashboard.data) && !dashboard.error;
  useFinishMobileProjectVisit(
    projectKey,
    remoteReady
      ? newestSeenUpdatedAt(presented.data.threads.map((thread) => thread.updatedAt))
      : null,
  );
  const since = lastVisitedAt
    ? threadsSinceVisit(presented.data.threads, presented.marks, lastVisitedAt)
    : null;
  const visitedAt = lastVisitedAt ? Date.parse(lastVisitedAt) : Number.NaN;
  const model = useMemo(
    () =>
      presentTopicBrowser({
        threads: presented.data.threads,
        marks: presented.marks,
        query: threadQuery,
        locale,
        lane,
        topicIndex: topics,
        overrides,
        rowBudget,
        topicFocus,
      }),
    [
      lane,
      locale,
      overrides,
      presented.data.threads,
      presented.marks,
      rowBudget,
      threadQuery,
      topicFocus,
      topics,
    ],
  );
  return (
    <>
      <SettingsScreen
        title={title}
        actions={[
          {
            icon: "gearshape",
            accessibilityLabel: labels.projectSettings,
            onPress: () => setSettingsOpen(true),
          },
        ]}
        refresh={{
          accessibilityLabel: gt`Refresh`,
          disabled: dashboard.isPending,
          onPress: dashboard.refresh,
        }}
      >
        <Content refresh={{ pending: dashboard.isPending, run: dashboard.refresh }}>
          {dashboard.error ? (
            <ListActionRow
              label={gt`Retry`}
              description={dashboard.error}
              onPress={dashboard.refresh}
            />
          ) : null}
          {showWhatsApp ? (
            <ListSection>
              <ListActionRow
                icon="whatsapp"
                label={client ? client.name : labels.whatsAppChats}
                description={
                  client
                    ? (client.lastMessage ??
                      (client.unread > 0
                        ? gt`Unread ${{ count: client.unread }}`
                        : labels.whatsApp))
                    : labels.whatsApp
                }
                {...(client && client.unread > 0 ? { detail: String(client.unread) } : {})}
                onPress={() => selectTab("whatsapp")}
              />
            </ListSection>
          ) : null}
          <ListSection title={gt`Scheduled tasks`}>
            {taskList.error ? (
              <ListActionRow
                label={gt`Retry`}
                description={taskList.error}
                onPress={taskList.refresh}
              />
            ) : !tasks ? (
              <Notice>{gt`Loading tasks…`}</Notice>
            ) : tasks.length === 0 ? (
              <Notice>{gt`No tasks in this project.`}</Notice>
            ) : (
              tasks.map((task) => (
                <ListRowLayout
                  key={task.id}
                  label={task.title}
                  detail={task.enabled ? gt`Enabled` : gt`Paused`}
                />
              ))
            )}
          </ListSection>
          {since ? (
            <ListSection title={labels.sinceLastVisit}>
              {(
                [
                  ["finished", labels.finishedSince, since.finished],
                  ["waiting", labels.waitingOnYou, since.waiting],
                  ["fresh", labels.newSince, since.fresh],
                ] as const
              ).map(([id, label, rows]) => {
                if (!rows.length) return null;
                const cap = sinceLimits[id] ?? 4;
                return (
                  <View key={id}>
                    <AppText textRole="caption" className="px-4 pt-3 text-foreground-muted">
                      {label} {rows.length.toLocaleString(locale)}
                    </AppText>
                    {rows.slice(0, cap).map((thread) =>
                      thread.source === "bb" ? (
                        <ListRowLayout
                          key={thread.threadId}
                          label={thread.title}
                          description={label}
                        />
                      ) : (
                        <ListActionRow
                          key={thread.threadId}
                          label={thread.title}
                          description={label}
                          onPress={() =>
                            navigation.dispatch(
                              StackActions.push("Thread", {
                                environmentId,
                                threadId: thread.threadId,
                              }),
                            )
                          }
                        />
                      ),
                    )}
                    {rows.length > cap ? (
                      <ListActionRow
                        label={labels.more}
                        onPress={() => setSinceLimits({ ...sinceLimits, [id]: cap + 20 })}
                      />
                    ) : null}
                  </View>
                );
              })}
            </ListSection>
          ) : null}
          {presented.data.threads.length > 0 ? (
            <View className="gap-3">
              <View className="px-4">
                <SearchField
                  autoFocus={false}
                  inputRef={threadSearch}
                  accessibilityLabel={labels.threadSearch}
                  clearAccessibilityLabel={gt`Clear search`}
                  placeholder={labels.threadSearch}
                  value={threadQuery}
                  onChangeText={setThreadQuery}
                />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View className="flex-row gap-2 px-4">
                  <Chip
                    label={labels.allThreads}
                    detail={model.laneCounts.all.toLocaleString(locale)}
                    selected={model.visibleLane === "all"}
                    onPress={() => setLane("all")}
                  />
                  {(
                    [
                      ["needsYou", labels.needsYou],
                      ["working", labels.working],
                      ["open", labels.openLane],
                      ["done", labels.done],
                    ] as const
                  ).map(([id, label]) =>
                    model.laneCounts[id] === 0 ? null : (
                      <Chip
                        key={id}
                        label={label}
                        detail={model.laneCounts[id].toLocaleString(locale)}
                        selected={model.visibleLane === id}
                        onPress={() => setLane(id)}
                      />
                    ),
                  )}
                </View>
              </ScrollView>
              {model.showNavigator ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View className="flex-row gap-2 px-4">
                    <Chip
                      label={labels.allTopics}
                      selected={model.focused === undefined}
                      onPress={() => setTopicFocus(undefined)}
                    />
                    {model.navigation.map((item) => {
                      const name = item.topic ?? labels.other;
                      return (
                        <Chip
                          key={item.topic ?? ""}
                          label={name}
                          detail={item.count.toLocaleString(locale)}
                          selected={model.focused === item.topic}
                          onPress={() =>
                            setTopicFocus(topicFocus === item.topic ? undefined : item.topic)
                          }
                        />
                      );
                    })}
                  </View>
                </ScrollView>
              ) : null}
            </View>
          ) : null}
          <ListSection title={labels.threads}>
            {canEditTopics && presented.data.threads.length > 0 ? (
              <ListActionRow
                label={organizingTopics ? labels.organizingTopics : labels.organizeTopics}
                disabled={organizingTopics}
                onPress={() => void organizeTopics({ environmentId, input: { projectId } })}
              />
            ) : null}
            {presented.data.threads.length === 0 ? (
              <Notice>{labels.noThreads}</Notice>
            ) : model.sections.length === 0 ? (
              <Notice>{labels.noMatches}</Notice>
            ) : (
              model.sections.map((section) => {
                const { topic, threads, open, limit, key } = section;
                const counts = { needsYou: 0, working: 0, open: 0, done: 0 };
                for (const thread of threads) {
                  counts[projectThreadLane(thread, presented.marks[thread.threadId])] += 1;
                }
                const legend = (
                  [
                    ["needsYou", labels.needsYou],
                    ["working", labels.working],
                    ["open", labels.openLane],
                    ["done", labels.done],
                  ] as const
                ).filter(([id]) => counts[id] > 0);
                const topicNames = model.navigation.flatMap((item) =>
                  item.topic === null ? [] : [item.topic],
                );
                return (
                  <View key={key}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: open }}
                      onPress={() => setOverrides({ ...overrides, [key]: !open })}
                      {...(canEditTopics && topic !== null
                        ? {
                            accessibilityHint: labels.renameTopic,
                            onLongPress: () =>
                              promptTopic(labels.renameTopic, labels.rename, topic, (to) => {
                                if (to !== topic)
                                  void renameTopic({
                                    environmentId,
                                    input: { projectId, from: topic, to },
                                  });
                              }),
                          }
                        : {})}
                      className="min-h-11 flex-row items-center gap-2 px-4 py-2"
                    >
                      <AppText
                        accessibilityRole="header"
                        textRole="headline"
                        className="min-w-0 flex-1"
                        style={{ writingDirection: "auto" }}
                      >
                        {topic ?? labels.other}
                      </AppText>
                      <AppText textRole="footnote" className="text-foreground-muted">
                        {threads.length.toLocaleString(locale)}
                      </AppText>
                    </Pressable>
                    {legend.length > 0 ? (
                      <View className="gap-1 px-4 pb-2">
                        <View className="h-1 flex-row gap-px overflow-hidden rounded-full">
                          {legend.map(([id]) => (
                            <View
                              key={id}
                              className={LANE_BAR[id]}
                              style={{ flexGrow: counts[id] }}
                            />
                          ))}
                        </View>
                        <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                          {legend.map(([id, word]) => (
                            <AppText key={id} textRole="caption" className="text-foreground-muted">
                              {counts[id].toLocaleString(locale)} {word}
                            </AppText>
                          ))}
                        </View>
                      </View>
                    ) : null}
                    {open && limit > 0
                      ? threads.slice(0, limit).map((thread) => {
                          const mark = presented.marks[thread.threadId];
                          const when = formatRelativeActivity(thread.updatedAt, locale, now);
                          const fresh = changedSince(thread.updatedAt, visitedAt);
                          return (
                            <View key={thread.threadId} className="border-t border-border-subtle">
                              <Disclosure
                                label={thread.title}
                                description={when ?? undefined}
                                detail={threadStatusWord(thread, mark, labels)}
                                meta={
                                  fresh ? (
                                    <AppText textRole="caption">{labels.updatedSinceVisit}</AppText>
                                  ) : undefined
                                }
                                expanded={selected === thread.threadId}
                                onPress={() =>
                                  setSelected(selected === thread.threadId ? null : thread.threadId)
                                }
                              />
                              {selected === thread.threadId && thread.source !== "bb" ? (
                                <>
                                  <ListActionRow
                                    label={gt`Open thread`}
                                    onPress={() =>
                                      navigation.dispatch(
                                        StackActions.push("Thread", {
                                          environmentId,
                                          threadId: thread.threadId,
                                        }),
                                      )
                                    }
                                  />
                                  {canEditTopics ? (
                                    <ListActionRow
                                      label={labels.moveToTopic}
                                      onPress={() =>
                                        chooseTopic(thread.threadId, topic, topicNames)
                                      }
                                    />
                                  ) : null}
                                  <ThreadPreview
                                    threadId={thread.threadId}
                                    environmentId={environmentId}
                                  />
                                </>
                              ) : null}
                            </View>
                          );
                        })
                      : null}
                  </View>
                );
              })
            )}
            {model.hiddenRows > 0 ? (
              <ListActionRow
                label={labels.more}
                detail={model.hiddenRows.toLocaleString(locale)}
                onPress={() => setRowBudget(rowBudget + PROJECT_THREAD_ROW_STEP)}
              />
            ) : null}
          </ListSection>
        </Content>
      </SettingsScreen>
      <ProjectSettingsSheet
        environmentId={environmentId}
        projectId={projectId}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}

export function ProjectDashboardScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string; readonly projectId: string }>) {
  const gt = useGT();
  const { environmentId, projectId } = route.params;
  const project = useProjects().find(
    (p) => p.id === projectId && p.environmentId === environmentId,
  );
  return (
    <Dashboard
      key={JSON.stringify([environmentId, projectId])}
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
      title={project?.title ?? gt`Project dashboard`}
    />
  );
}
