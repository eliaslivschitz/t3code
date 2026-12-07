import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthWhatsAppReadScope, EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
} from "@t3tools/client-runtime/state/project-board";
import { indexThreadTopics, groupVisibleThreads } from "@t3tools/shared/projectThreadTopics";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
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
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";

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
  const labels = projectDashboardLabels(useMessages());
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const showWhatsApp = Boolean(client || (canReadWhatsApp && account.data));
  const topics = useMemo(() => indexThreadTopics(presented.data.threads), [presented.data.threads]);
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
                            <ThreadPreview
                              threadId={thread.threadId}
                              environmentId={environmentId}
                            />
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
