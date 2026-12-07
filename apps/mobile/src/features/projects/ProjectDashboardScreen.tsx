import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthWhatsAppReadScope,
  EnvironmentId,
  ProjectId,
  type ProjectDashboard,
  type ThreadId,
} from "@t3tools/contracts";
import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
} from "@t3tools/client-runtime/state/project-board";
import { indexThreadTopics, groupVisibleThreads } from "@t3tools/shared/projectThreadTopics";
import { bbHistoryLabel, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { formatCount, formatUsd } from "@t3tools/shared/usageFormat";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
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
import { SettingsScreen } from "../settings/components/SettingsScreen";

import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";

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
  onPress,
  disabled = false,
}: {
  readonly project: EnvironmentProject;
  readonly title: string;
  readonly description: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <ListActionRow
      label={title}
      description={description}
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
  const navigation = useNavigation();
  const projects = useProjects();
  const { environments, isReady } = useEnvironments();
  const activity = projectDirectoryActivity(useQuietThreadShells());
  const labels = projectDashboardLabels(useMessages());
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
              environments.find((env) => env.environmentId === environmentId)?.label ??
              environmentId
            }
          >
            {members.map((project) => (
              <ProjectDirectoryRow
                key={project.id}
                project={project}
                title={project.title}
                description={`T3 · ${labels.threads} · ${activity.get(scopedProjectKey(scopeProjectRef(environmentId, project.id)))?.threadCount ?? 0}`}
                onPress={() =>
                  navigation.navigate("ProjectDashboard", { environmentId, projectId: project.id })
                }
              />
            ))}
          </ListSection>
        ))}
      </Content>
    </SettingsScreen>
  );
}

function Disclosure({
  label,
  description,
  expanded,
  onPress,
}: {
  readonly label: string;
  readonly description?: string;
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

function Figures({ rows }: { readonly rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <View className="gap-2 px-4 py-3">
      {rows.map(([name, value]) => (
        <View key={name} className="flex-row flex-wrap items-baseline justify-between gap-x-3">
          <AppText className="shrink text-foreground-muted">{name}</AppText>
          <AppText className="font-t3-medium text-foreground">{value}</AppText>
        </View>
      ))}
    </View>
  );
}

function Usage({ usage }: { readonly usage: ProjectDashboard["usage"] }) {
  const gt = useGT();
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const number = (n: number) => formatCount(n, locale);
  const tokenCount = (value: number | null) =>
    value !== null && (usage.measuredTurns > 0 || usage.totalTurns === 0)
      ? number(value)
      : gt`Unavailable`;
  const tokens = tokenCount(usage.totalTokens);
  const currency = (value: number | null) =>
    value === null ? gt`Unavailable` : formatUsd(value, locale);
  const cost =
    usage.estimatedCostUsd !== null && usage.costUsd !== null
      ? gt`Approximately ${{ amount: currency(usage.costUsd) }}`
      : currency(usage.costUsd);
  return (
    <ListSection>
      <Disclosure
        label={gt`Token usage and cost`}
        description={
          usage.completeTurns < usage.totalTurns || usage.pricedTurns < usage.totalTurns
            ? gt`${{ tokens }} tokens · ${{ cost }} (partial data)`
            : gt`${{ tokens }} tokens · ${{ cost }}`
        }
        expanded={expanded}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <>
          <Figures
            rows={[
              [gt`Input tokens`, tokenCount(usage.inputTokens)],
              [gt`Output tokens`, tokenCount(usage.outputTokens)],
              [gt`Cached input`, tokenCount(usage.cachedInputTokens)],
              [gt`Cache creation`, tokenCount(usage.cacheCreationTokens)],
              [gt`Reasoning tokens`, tokenCount(usage.reasoningTokens)],
              [gt`Reported cost`, currency(usage.reportedCostUsd)],
              [gt`Estimated cost`, currency(usage.estimatedCostUsd)],
            ]}
          />
          <Notice>{gt`Complete token data for ${{ complete: number(usage.completeTurns) }} of ${{ total: number(usage.totalTurns) }} turns. Cost available for ${{ priced: number(usage.pricedTurns) }}.`}</Notice>
        </>
      ) : null}
    </ListSection>
  );
}

function Hours({ hours }: { readonly hours: ProjectDashboard["hours"] }) {
  const gt = useGT();
  function elapsed(ms: number) {
    const total = Math.floor(ms / 60_000);
    return gt`${{ hours: Math.floor(total / 60) }}h ${{ minutes: total % 60 }}m`;
  }
  return (
    <Figures
      rows={[
        [gt`Daily span`, elapsed(hours.dailySpanMs)],
        [gt`Thread union`, elapsed(hours.threadUnionMs)],
        [gt`30-minute sessions`, elapsed(hours.sessionMs)],
      ]}
    />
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
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const canReadWhatsApp = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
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
  const [limit, setLimit] = useState(25);
  const shells = useQuietThreadShells();
  const presented = useMemo(
    () => presentedProjectDashboard(shells, environmentId, projectId, dashboard.data ?? null),
    [shells, environmentId, projectId, dashboard.data],
  );
  const client = useMemo(
    () => matchProjectWhatsAppChat(title, chats.data ?? []),
    [title, chats.data],
  );
  const data = dashboard.data;
  const topics = useMemo(() => indexThreadTopics(presented.data.threads), [presented.data.threads]);
  return (
    <SettingsScreen
      title={title}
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
        {client ? (
          <ListSection title={client.name}>
            <ListRowLayout
              label={labels.whatsApp}
              {...(client.lastMessage
                ? { description: client.lastMessage }
                : client.unread > 0
                  ? { description: gt`Unread ${{ count: client.unread }}` }
                  : {})}
              {...(client.unread > 0 ? { detail: String(client.unread) } : {})}
            />
          </ListSection>
        ) : null}
        <ListSection title={labels.conversation}>
          <ProjectOpenWaMcpSection
            embedded
            environmentId={environmentId}
            projectId={projectId}
          />
        </ListSection>
        {data ? (
          <>
            {data.history && (
              <ListSection
                title={labels.historySources}
                footer={bbHistoryLabel(data.history.bbStatus, labels)}
              >
                <ListRowLayout
                  label={labels.bbThreads}
                  description={
                    data.history.bbStatus === "included"
                      ? data.history.bbThreads.toLocaleString(locale)
                      : labels.unavailable
                  }
                />
                {data.history.firstActivityAt && data.history.lastActivityAt && (
                  <ListRowLayout
                    label={labels.recordedPeriod}
                    description={[data.history.firstActivityAt, data.history.lastActivityAt]
                      .map((stamp) => new Intl.DateTimeFormat(locale).format(Date.parse(stamp)))
                      .join(" · ")}
                  />
                )}
              </ListSection>
            )}
            <Usage usage={data.usage} />
            <ListSection
              title={gt`Estimated development time`}
              footer={gt`Based on message activity in ${{ timeZone }}.`}
            >
              <Hours hours={data.hours} />
            </ListSection>
          </>
        ) : presented.detailPending && !dashboard.error && presented.data.threads.length > 0 ? (
          <Notice>{labels.usagePending}</Notice>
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
        <ListSection title={gt`Threads`}>
          {presented.data.threads.length === 0 ? (
            <Notice>{gt`No threads yet.`}</Notice>
          ) : (
            groupVisibleThreads(presented.data.threads.slice(0, limit), topics).map(
              ([topic, threads]) => (
                <View key={JSON.stringify(topic)}>
                  <AppText accessibilityRole="header" className="px-4 py-2 font-semibold">
                    {topic ?? labels.other}
                  </AppText>
                  {threads.map((thread) => (
                    <View key={thread.threadId} className="border-t border-border-subtle">
                      <Disclosure
                        label={thread.title}
                        description={[
                          thread.source === "bb" ? "BB" : "T3 Code",
                          presented.marks[thread.threadId]?.state === "approval"
                            ? labels.approval
                            : presented.marks[thread.threadId]?.state === "input"
                              ? labels.input
                              : presented.marks[thread.threadId]?.state === "working"
                                ? labels.working
                                : presented.marks[thread.threadId]?.state === "settled"
                                  ? labels.settled
                                  : thread.source === "bb"
                                    ? labels.done
                                    : null,
                          thread.archivedAt ? gt`Archived` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        expanded={selected === thread.threadId}
                        onPress={() =>
                          setSelected(selected === thread.threadId ? null : thread.threadId)
                        }
                      />
                      {selected === thread.threadId ? (
                        <>
                          {(thread.hours.messageCount > 0 || thread.usage.measuredTurns > 0) && (
                            <>
                              <Hours hours={thread.hours} />
                              <Usage usage={thread.usage} />
                            </>
                          )}
                          {thread.source !== "bb" && (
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
                              <ThreadPreview
                                threadId={thread.threadId}
                                environmentId={environmentId}
                              />
                            </>
                          )}
                        </>
                      ) : null}
                    </View>
                  ))}
                </View>
              ),
            )
          )}
          {presented.data.threads.length > limit ? (
            <ListActionRow label={gt`Show more threads`} onPress={() => setLimit(limit + 25)} />
          ) : null}
        </ListSection>
      </Content>
    </SettingsScreen>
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
