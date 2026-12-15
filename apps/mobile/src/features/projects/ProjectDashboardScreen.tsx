import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  AuthOrchestrationOperateScope,
  AuthWhatsAppReadScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
} from "@t3tools/client-runtime/state/project-board";
import {
  fillLabel,
  isolateText,
  isProjectLinkUrl,
  laneWord,
  noteWord,
  projectCountLabels,
  projectDashboardLabels,
  stateWord,
  threadTopicInput,
} from "@t3tools/shared/projectDashboardCopy";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import {
  projectThreadLane,
  topicLaneCounts,
  type ProjectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import {
  indexThreadTopics,
  NO_EXTRA_TOPIC_ROWS,
  NO_TOPIC_TOGGLES,
  presentTopicBrowser,
  showMoreTopicRows,
  toggleAllTopicSections,
  toggleTopicSection,
} from "@t3tools/shared/projectThreadTopics";
import {
  changedSince,
  formatRelativeActivity,
  threadsSinceVisit,
} from "@t3tools/shared/projectVisit";
import type { ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, Alert, Pressable, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { AppText } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useAtomValue } from "@effect/atom-react";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  projectDirectoryActivity,
  projectLiveThreads,
} from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useWorkspaceState } from "../../state/workspace";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { browserTabTitle, latestBrowserTab } from "../browser/browserTabs";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { startScheduledTaskEditor } from "../settings/scheduled-task-editor-state";
import { editDraft } from "../settings/scheduledTaskDraft";
import { projectScriptMenuIcon } from "../terminal/terminalMenu";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";
import { ProjectTasksSection } from "./ProjectTasksSection";
import { useProjectWork } from "./useProjectWork";
import { useT3ProjectFile } from "./useT3ProjectFile";

import { MobileProjectVisitRecorder, useMobileProjectVisitBaseline } from "./projectVisitStore";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";

const LANE_BAR: Record<ProjectThreadLane, string> = {
  needsYou: "bg-warning",
  working: "bg-primary",
  open: "bg-foreground/35",
  done: "bg-foreground/15",
};

function threadStatusWord(
  thread: { readonly source?: "bb" | "t3" | undefined; readonly archivedAt: string | null },
  mark: ProjectThreadMark | undefined,
  labels: ReturnType<typeof projectDashboardLabels>,
) {
  const archived = mark?.state === "archived" || thread.archivedAt !== null;
  return (
    stateWord(mark, labels) ??
    (archived ? labels.archived : laneWord(projectThreadLane(thread, mark), labels))
  );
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
  now: number,
  relative: Intl.RelativeTimeFormat,
) {
  return {
    count: activity?.threadCount ?? 0,
    active: activity?.activeCount ?? 0,
    waiting: activity?.waitingCount ?? 0,
    relative: formatRelativeActivity(activity?.lastActiveAt ?? createdAt, now, relative),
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
  accessibilityLabel,
  onPress,
  disabled = false,
}: {
  readonly project: EnvironmentProject;
  readonly title: string;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <ListActionRow
      label={title}
      description={description}
      meta={meta}
      {...(accessibilityLabel ? { accessibilityLabel } : {})}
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

export function ProjectDirectoryList({
  projects,
  query,
  sort,
  onSelect,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly query: string;
  readonly sort: ProjectDirectorySort;
  readonly onSelect: (project: EnvironmentProject) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { environments, isReady } = useEnvironments();
  const shells = useQuietThreadShells();
  const now = useNowMinuteMs(useIsFocused());
  const labels = projectDashboardLabels(m);
  const counts = projectCountLabels(m);
  const activity = projectDirectoryActivity(shells);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const needle = query.trim().toLocaleLowerCase(locale);
  const groups = new Map<EnvironmentId, EnvironmentProject[]>();
  const activityAt = (p: EnvironmentProject) =>
    activity.get(scopedProjectKey(scopeProjectRef(p.environmentId, p.id)))?.lastActiveAt ??
    p.createdAt;
  for (const project of projects) {
    const environmentTitle =
      environments.find((env) => env.environmentId === project.environmentId)?.label ??
      project.environmentId;
    if (
      needle &&
      ![project.title, project.workspaceRoot, environmentTitle].some((value) =>
        value.toLocaleLowerCase(locale).includes(needle),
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
        a.title.localeCompare(b.title, locale),
    );
  }
  return (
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
              now,
              relative,
            );
            const threadCount = counts.threads(signals.count);
            const waiting = signals.waiting > 0 ? counts.needsYou(signals.waiting) : null;
            const active = signals.active > 0 ? counts.activeNow(signals.active) : null;
            return (
              <ProjectDirectoryRow
                key={project.id}
                project={project}
                title={project.title}
                description={signals.relative ?? undefined}
                accessibilityLabel={[
                  isolateText(project.title),
                  signals.relative,
                  threadCount,
                  waiting,
                  active,
                ]
                  .filter(Boolean)
                  .join(", ")}
                meta={
                  <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                    <AppText textRole="caption" className="text-foreground-muted">
                      {threadCount}
                    </AppText>
                    {waiting ? <AppText textRole="caption">{waiting}</AppText> : null}
                    {active ? <AppText textRole="caption">{active}</AppText> : null}
                  </View>
                }
                onPress={() => onSelect(project)}
              />
            );
          })}
        </ListSection>
      ))}
    </Content>
  );
}

export function ProjectDirectoryScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const projects = useProjects();
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  const labels = projectDashboardLabels(m);
  const { query, sort, menus, search } = useProjectDirectoryToolbar(labels);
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
      <ProjectDirectoryList
        projects={projects}
        query={query}
        sort={sort}
        onSelect={(project) =>
          navigation.navigate("ProjectDashboard", {
            environmentId: project.environmentId,
            projectId: project.id,
          })
        }
      />
    </SettingsScreen>
  );
}

function Disclosure({
  label,
  description,
  detail,
  meta,
  muted,
  expanded,
  onPress,
}: {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly meta?: ReactNode;
  readonly muted: boolean;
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
        tone={muted ? "muted" : "default"}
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

function DashboardFrame(props: {
  readonly embedded: boolean;
  readonly title: string;
  readonly settingsLabel: string;
  readonly onSettings: () => void;
  readonly refreshLabel: string;
  readonly refreshDisabled: boolean;
  readonly onRefresh: () => void;
  readonly children: ReactNode;
}) {
  if (props.embedded) {
    return (
      <View className="min-h-0 flex-1 bg-screen">
        <View className="flex-row justify-end">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.settingsLabel}
            onPress={props.onSettings}
            className="size-11 items-center justify-center"
          >
            <SymbolView name="gearshape" size={18} tintColorClassName="accent-icon" />
          </Pressable>
        </View>
        {props.children}
      </View>
    );
  }
  return (
    <SettingsScreen
      title={props.title}
      actions={[
        {
          icon: "gearshape",
          accessibilityLabel: props.settingsLabel,
          onPress: props.onSettings,
        },
      ]}
      refresh={{
        accessibilityLabel: props.refreshLabel,
        disabled: props.refreshDisabled,
        onPress: props.onRefresh,
      }}
    >
      {props.children}
    </SettingsScreen>
  );
}

export function Dashboard({
  environmentId,
  projectId,
  title,
  embedded = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
  const lastVisitedAt = useMobileProjectVisitBaseline(projectKey);
  const now = useNowMinuteMs(useIsFocused());
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { environments } = useWorkspaceState();
  const connected =
    environments.find((environment) => environment.environmentId === environmentId)
      ?.connectionState === "connected";
  const work = useProjectWork(environmentId, projectId, connected);
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const canReadWhatsApp = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId }),
  );
  const organizeTopics = useAtomCommand(projectEnvironment.organizeTopics, "organize topics");
  const setThreadTopic = useAtomCommand(projectEnvironment.setThreadTopic, "move thread topic");
  const renameTopic = useAtomCommand(projectEnvironment.renameTopic, "rename topic");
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
  const [selected, setSelected] = useState<ThreadId | null>(null);
  const [liveOpen, setLiveOpen] = useState(true);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const [toggles, setToggles] = useState(NO_TOPIC_TOGGLES);
  const [extraRows, setExtraRows] = useState(NO_EXTRA_TOPIC_ROWS);
  const [sinceLimits, setSinceLimits] = useState<Record<string, number>>({});
  const shells = useQuietThreadShells();
  const project = useProjects().find(
    (candidate) => candidate.id === projectId && candidate.environmentId === environmentId,
  );
  const t3File = useT3ProjectFile(project ?? null);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const presented = presentedProjectDashboard(
    shells,
    environmentId,
    projectId,
    dashboard.data ?? null,
  );
  const topics = indexThreadTopics(presented.data.threads);
  const sections = presentTopicBrowser({
    threads: presented.data.threads,
    marks: presented.marks,
    locale,
    topicIndex: topics,
    toggles,
    extraRows,
    lastVisitedAt,
  });
  const since = lastVisitedAt
    ? threadsSinceVisit(presented.data.threads, presented.marks, lastVisitedAt)
    : null;
  const topicNames = [...new Set(topics.values())].sort((a, b) => a.localeCompare(b, locale));
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const liveSettled = connected && dashboard.isSuccess && !dashboard.isPending;
  const labels = projectDashboardLabels(m);
  const counts = projectCountLabels(m);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const canEditTopics = canOperate && connected;
  const environmentLabel =
    environments.find((environment) => environment.environmentId === environmentId)
      ?.environmentLabel ?? environmentId;
  const tasks = taskList.data?.tasks.filter((t) => t.projectId === projectId);
  const client = matchProjectWhatsAppChat(title, chats.data ?? []);
  const showWhatsApp = Boolean(client || (canReadWhatsApp && account.data));
  const liveThreads = connected ? projectLiveThreads(shells, environmentId, projectId) : [];
  const visitedAt = lastVisitedAt ? Date.parse(lastVisitedAt) : Number.NaN;
  const links = t3File.file?.links ?? [];
  const scripts = project
    ? resolveProjectScripts(serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS, project)
    : [];
  const openLink = (url: string) => {
    if (isProjectLinkUrl(url)) void tryOpenExternalUrl(url);
  };
  const openThread = (threadId: ThreadId) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
  const openTask = (task: NonNullable<typeof tasks>[number]) => {
    startScheduledTaskEditor({
      environmentId,
      environmentLabel,
      draft: editDraft(task),
    });
    navigation.dispatch(StackActions.push("SettingsScheduledTaskEdit"));
  };
  // A topic change rewrites thread tags; read the dashboard again so no row keeps its old topic.
  const refreshAfter = (pending: Promise<unknown>) => void pending.then(dashboard.refresh);
  const refreshing = dashboard.isPending || work.refreshing;
  const refreshPage = () => {
    if (!connected || refreshing) return;
    dashboard.refresh();
    work.refresh();
    t3File.refresh();
  };
  const moveThread = (threadId: ThreadId, topic: string | null) =>
    refreshAfter(setThreadTopic({ environmentId, input: { threadId, topic } }));
  const promptTopic = (
    heading: string,
    confirm: string,
    initial: string,
    onSubmit: (name: string) => void,
  ) =>
    Alert.prompt(
      heading,
      undefined,
      [
        { text: labels.cancel, style: "cancel" },
        {
          text: confirm,
          onPress: (value?: string) => {
            if (!value?.trim()) return;
            const name = threadTopicInput(value);
            if (name) return onSubmit(name);
            // The prompt has already closed; OK reopens it with what the reader typed.
            Alert.alert(heading, labels.topicNameInvalid, [
              {
                text: gt`OK`,
                onPress: () => {
                  promptTopic(heading, confirm, value, onSubmit);
                },
              },
            ]);
          },
        },
      ],
      "plain-text",
      initial,
    );
  const chooseTopic = (threadId: ThreadId, current: string | null, anchor: number | undefined) => {
    const others = topicNames.filter((name) => name !== current);
    const options = [
      ...others,
      labels.newTopic,
      ...(current === null ? [] : [labels.other]),
      labels.cancel,
    ];
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: labels.moveToTopic,
        options,
        cancelButtonIndex: options.length - 1,
        ...(anchor === undefined ? {} : { anchor }),
      },
      (index) => {
        if (index < others.length) moveThread(threadId, others[index]!);
        else if (index === others.length)
          promptTopic(labels.newTopic, labels.moveThread, "", (name) => moveThread(threadId, name));
        else if (current !== null && index === others.length + 1) moveThread(threadId, null);
      },
    );
  };
  const renameSection = (topic: string) =>
    promptTopic(labels.renameTopic, labels.rename, topic, (to) => {
      if (to !== topic)
        refreshAfter(renameTopic({ environmentId, input: { projectId, from: topic, to } }));
    });
  return (
    <>
      <MobileProjectVisitRecorder
        projectKey={projectKey}
        seen={liveSettled ? presented.data.threads : null}
      />
      <DashboardFrame
        embedded={embedded}
        title={title}
        settingsLabel={labels.projectSettings}
        onSettings={() => setSettingsOpen(true)}
        refreshLabel={gt`Refresh`}
        refreshDisabled={!connected || refreshing}
        onRefresh={refreshPage}
      >
        <Content {...(connected ? { refresh: { pending: refreshing, run: refreshPage } } : {})}>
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
                      (client.unread > 0 ? counts.unread(client.unread) : labels.whatsApp))
                    : labels.whatsApp
                }
                {...(client && client.unread > 0
                  ? {
                      detail: client.unread.toLocaleString(locale),
                      accessibilityLabel: `${isolateText(client.name)}, ${counts.unread(client.unread)}`,
                    }
                  : {})}
                onPress={() => selectTab("whatsapp")}
              />
            </ListSection>
          ) : null}
          {links.length > 0 ? (
            <ListSection title={labels.links}>
              {links.map((link, index) => (
                <ListActionRow
                  key={JSON.stringify([index, link.name, link.url])}
                  icon="globe"
                  label={link.name}
                  description={link.url}
                  onPress={() => openLink(link.url)}
                />
              ))}
            </ListSection>
          ) : t3File.invalid ? (
            <Notice>{labels.projectFileInvalid}</Notice>
          ) : null}
          {scripts.length > 0 ? (
            <ListSection
              title={labels.scripts}
              hidden={work.view === "tasks"}
              trailing={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={labels.scripts}
                  accessibilityState={{ expanded: scriptsOpen }}
                  onPress={() => setScriptsOpen(!scriptsOpen)}
                  className="size-11 items-center justify-center active:opacity-70"
                >
                  <SymbolView
                    name={scriptsOpen ? "chevron.up" : "chevron.down"}
                    size={15}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>
              }
            >
              {scriptsOpen
                ? scripts.map((script) => (
                    <ListRowLayout
                      key={script.id}
                      icon={{ ios: projectScriptMenuIcon(script.icon), android: "terminal" }}
                      label={script.name}
                      description={script.command}
                    />
                  ))
                : null}
            </ListSection>
          ) : null}
          {liveThreads.length > 0 ? (
            <ListSection
              title={labels.activeNow}
              trailing={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={labels.activeNow}
                  accessibilityState={{ expanded: liveOpen }}
                  onPress={() => setLiveOpen(!liveOpen)}
                  className="size-11 items-center justify-center active:opacity-70"
                >
                  <SymbolView
                    name={liveOpen ? "chevron.up" : "chevron.down"}
                    size={15}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>
              }
            >
              {liveOpen
                ? liveThreads.map((thread) => {
                    const state =
                      thread.state === "working"
                        ? labels.working
                        : thread.state === "input"
                          ? labels.input
                          : labels.approval;
                    return (
                      <ListActionRow
                        key={thread.id}
                        label={thread.title}
                        description={state}
                        accessibilityLabel={`${isolateText(thread.title)}, ${state}`}
                        onPress={() => openThread(thread.id)}
                      />
                    );
                  })
                : null}
            </ListSection>
          ) : null}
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
                    {rows
                      .slice(0, cap)
                      .map((thread) =>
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
                            onPress={() => openThread(thread.threadId)}
                          />
                        ),
                      )}
                    {rows.length > cap ? (
                      <ListActionRow
                        label={labels.more}
                        detail={(rows.length - cap).toLocaleString(locale)}
                        accessibilityLabel={`${labels.more}, ${(rows.length - cap).toLocaleString(locale)}`}
                        onPress={() => setSinceLimits({ ...sinceLimits, [id]: cap + 20 })}
                      />
                    ) : null}
                  </View>
                );
              })}
            </ListSection>
          ) : null}
          <View className="px-4 pt-3">
            <SegmentedControl
              options={[
                { value: "topics", label: work.page.tasks.labels.topics },
                { value: "tasks", label: work.page.tasks.labels.tasks },
              ]}
              selected={work.view}
              onSelect={(view) => work.onAction({ kind: "work-view", view })}
              size="compact"
            />
          </View>
          {work.view === "tasks" ? (
            <ProjectTasksSection work={work.page.tasks} locale={locale} onAction={work.onAction} />
          ) : null}
          <ListSection title={labels.threads} hidden={work.view === "tasks"}>
            {canEditTopics && presented.data.threads.length > 0 ? (
              <ListActionRow
                label={organizingTopics ? labels.organizingTopics : labels.organizeTopics}
                loading={organizingTopics}
                onPress={() =>
                  refreshAfter(organizeTopics({ environmentId, input: { projectId } }))
                }
              />
            ) : null}
            {sections.length > 1 ? (
              <>
                <ListActionRow
                  label={labels.expandAllTopics}
                  disabled={sections.every((section) => section.open)}
                  onPress={() => setToggles(toggleAllTopicSections(sections, true))}
                />
                <ListActionRow
                  label={labels.collapseAllTopics}
                  disabled={sections.every((section) => !section.open)}
                  onPress={() => setToggles(toggleAllTopicSections(sections, false))}
                />
              </>
            ) : null}
            {presented.data.threads.length === 0 ? (
              <Notice>{labels.noThreads}</Notice>
            ) : (
              sections.map((section) => {
                const { topic, threads, open, limit, hidden, key } = section;
                const name = topic ?? labels.other;
                const toggle = () => setToggles(toggleTopicSection(toggles, key, !open));
                const laneCounts = topicLaneCounts(threads, presented.marks);
                const legend = (
                  [
                    ["needsYou", labels.needsYou],
                    ["working", labels.working],
                    ["open", labels.openLane],
                    ["done", labels.done],
                  ] as const
                ).filter(([id]) => laneCounts[id] > 0);
                return (
                  <View key={key}>
                    {/* Not an accessibility element: the header and both buttons are, in order. */}
                    <Pressable
                      accessible={false}
                      onPress={toggle}
                      className="min-h-11 flex-row items-center gap-2 ps-4 pe-1"
                    >
                      <AppText
                        accessibilityRole="header"
                        textRole="headline"
                        className="min-w-0 flex-1 py-2"
                        style={{ writingDirection: "auto" }}
                      >
                        {name}
                      </AppText>
                      <AppText textRole="footnote" className="text-foreground-muted">
                        {threads.length.toLocaleString(locale)}
                      </AppText>
                      {canEditTopics && topic !== null ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={fillLabel(labels.renameTopicLabel, "{topic}", topic)}
                          onPress={() => renameSection(topic)}
                          className="min-h-11 justify-center px-2 active:opacity-70"
                        >
                          <AppText textRole="footnote" className="text-primary">
                            {labels.rename}
                          </AppText>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={name}
                        accessibilityState={{ expanded: open }}
                        onPress={toggle}
                        className="size-11 items-center justify-center active:opacity-70"
                      >
                        <SymbolView
                          name={open ? "chevron.up" : "chevron.down"}
                          size={15}
                          tintColorClassName="accent-icon-muted"
                        />
                      </Pressable>
                    </Pressable>
                    {legend.length > 1 ? (
                      <View className="gap-1 px-4 pb-2">
                        <View className="h-1 flex-row gap-px overflow-hidden rounded-full">
                          {legend.map(([id]) => (
                            <View
                              key={id}
                              className={LANE_BAR[id]}
                              style={{ flexGrow: laneCounts[id] }}
                            />
                          ))}
                        </View>
                        <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                          {legend.map(([id, word]) => (
                            <View key={id} className="flex-row items-center gap-1">
                              <View className={cn("size-1.5 rounded-full", LANE_BAR[id])} />
                              <AppText textRole="caption" className="text-foreground-muted">
                                {laneCounts[id].toLocaleString(locale)} {word}
                              </AppText>
                            </View>
                          ))}
                        </View>
                      </View>
                    ) : null}
                    {open && limit > 0
                      ? threads.slice(0, limit).map((thread) => {
                          const mark = presented.marks[thread.threadId];
                          const when = formatRelativeActivity(thread.updatedAt, now, relative);
                          // Status sits under the title, as on the web, not across from a right-aligned Hebrew title.
                          const description = [
                            when,
                            threadStatusWord(thread, mark, labels),
                            noteWord(mark?.note ?? null, labels),
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          const meta = changedSince(thread.updatedAt, visitedAt) ? (
                            <AppText textRole="caption">{labels.updatedSinceVisit}</AppText>
                          ) : undefined;
                          const done = projectThreadLane(thread, mark) === "done";
                          // A BB record has no thread to open, move or preview, so it does not expand.
                          if (thread.source === "bb")
                            return (
                              <View key={thread.threadId} className="border-t border-border-subtle">
                                <ListRowLayout
                                  label={thread.title}
                                  description={description}
                                  tone={done ? "muted" : "default"}
                                  {...(meta ? { meta } : {})}
                                />
                              </View>
                            );
                          return (
                            <View key={thread.threadId} className="border-t border-border-subtle">
                              <Disclosure
                                label={thread.title}
                                description={description}
                                meta={meta}
                                muted={done}
                                expanded={selected === thread.threadId}
                                onPress={() =>
                                  setSelected(selected === thread.threadId ? null : thread.threadId)
                                }
                              />
                              {selected === thread.threadId ? (
                                <>
                                  <ListActionRow
                                    label={gt`Open thread`}
                                    onPress={() => openThread(thread.threadId)}
                                  />
                                  {canEditTopics ? (
                                    <ListActionRow
                                      label={labels.moveToTopic}
                                      onPress={(event) =>
                                        chooseTopic(
                                          thread.threadId,
                                          topic,
                                          event.nativeEvent.target,
                                        )
                                      }
                                    />
                                  ) : null}
                                  {/* An archived thread runs no browser preview to open. */}
                                  {thread.archivedAt ? null : (
                                    <ThreadPreview
                                      threadId={thread.threadId}
                                      environmentId={environmentId}
                                    />
                                  )}
                                </>
                              ) : null}
                            </View>
                          );
                        })
                      : null}
                    {open && hidden > 0 ? (
                      <ListActionRow
                        label={labels.more}
                        detail={hidden.toLocaleString(locale)}
                        accessibilityLabel={`${labels.more}, ${hidden.toLocaleString(locale)}, ${isolateText(name)}`}
                        onPress={() => setExtraRows(showMoreTopicRows(extraRows, key))}
                      />
                    ) : null}
                  </View>
                );
              })
            )}
          </ListSection>
          {taskList.error ? (
            <ListSection title={labels.scheduledTasks}>
              <ListActionRow
                label={gt`Retry`}
                description={taskList.error}
                onPress={taskList.refresh}
              />
            </ListSection>
          ) : tasks && tasks.length > 0 ? (
            <ListSection title={labels.scheduledTasks}>
              {tasks.map((task) => (
                <ListActionRow
                  key={task.id}
                  label={task.title}
                  description={task.enabled ? labels.enabled : labels.paused}
                  disabled={!connected}
                  onPress={() => openTask(task)}
                />
              ))}
            </ListSection>
          ) : null}
        </Content>
      </DashboardFrame>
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
