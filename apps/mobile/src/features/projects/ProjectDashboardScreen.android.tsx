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
import projectDashboardHtml from "@t3tools/mobile-project-dashboard";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { MobileProjectVisitRecorder, useMobileProjectVisitBaseline } from "./projectVisitStore";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { projectFaviconUrlAtom } from "../../state/assets";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveProjectIconGlyph } from "../../lib/projectIcon";
import {
  projectDirectoryActivity,
  projectLiveThreads,
} from "@t3tools/client-runtime/state/thread-inbox";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useWorkspaceState } from "../../state/workspace";
import { browserTabTitle, latestBrowserTab } from "../browser/browserTabs";
import { useCompactWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useDeviceType } from "../../native/native-layout-metrics";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { startScheduledTaskEditor } from "../settings/scheduled-task-editor-state";
import { editDraft } from "../settings/scheduledTaskDraft";
import {
  dispatchProjectTopicAction,
  parseProjectPageAction,
  isProjectPageUrl,
  projectPageOrigin,
  type ProjectPage,
  type ProjectPageAction,
  type ProjectPageState,
} from "./project-page-bridge";

const noFavicon = Atom.make<string | null>(null);

const projectDirectoryIcons = Atom.make((get) => {
  const icons = new Map<string, { iconDataUrl: string | null; iconText: string | null }>();
  for (const project of get(environmentProjects.projectsAtom)) {
    const glyph = resolveProjectIconGlyph(project.projectIcon, project.title);
    const url = glyph
      ? null
      : get(
          projectFaviconUrlAtom({
            environmentId: project.environmentId,
            cwd: project.workspaceRoot,
            faviconPath: project.faviconPath,
          }),
        );
    icons.set(scopedProjectKey(scopeProjectRef(project.environmentId, project.id)), {
      iconDataUrl: url?.startsWith("data:image/") ? url : null,
      iconText: glyph?.kind === "emoji" ? glyph.emoji : (glyph?.text ?? null),
    });
  }
  return icons;
});

const source = { html: projectDashboardHtml, baseUrl: projectPageOrigin + "/" };

function ProjectWebView({
  page,
  title,
  toolbar,
  onAction,
}: {
  page: ProjectPage;
  title: string;
  toolbar?: Pick<AppBarProps, "menus" | "search"> | undefined;
  onAction: (action: ProjectPageAction) => void;
}) {
  return (
    <SettingsScreen title={title} {...toolbar}>
      <View className="flex-1">
        <ProjectPageBody page={page} title={title} onAction={onAction} />
      </View>
    </SettingsScreen>
  );
}

function ProjectPageBody({
  page,
  title,
  onAction,
}: {
  page: ProjectPage;
  title: string;
  onAction: (action: ProjectPageAction) => void;
}) {
  const locale = useLocale();
  const { themeId, themeAppearance, themeVariables, systemColorsActive, appearance } =
    useAppearancePreferences();
  const insets = useSafeAreaInsets();
  const deviceType = useDeviceType();
  const compactTabs = useCompactWorkspaceTabs();
  const { fontScale } = useWindowDimensions();
  const ref = useRef<WebView<object>>(null);
  const [generation, setGeneration] = useState(0);
  const documentReady = useRef(false);
  const sentData = useRef<string | undefined>(undefined);
  // Every hook but the callback below runs above this line, so the compiler can cache the
  // derivations; the dashboard JSON is rebuilt only when `data` changes.
  const theme = mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
  const data = page.kind === "dashboard" ? page.content.data : null;
  const dataJson = JSON.stringify(data);
  const metadata = JSON.stringify({
    page: page.kind === "dashboard" ? { ...page, content: { ...page.content, data: null } } : page,
    locale,
    theme,
    fontSize: appearance.baseFontSize,
    bottomInset: insets.bottom + (deviceType === "pad" || compactTabs ? 80 : 0),
  } satisfies ProjectPageState);
  // The dashboard is most of each update, so it crosses the bridge only when its content changed.
  const update = useCallback(() => {
    const argument = dataJson === sentData.current ? "" : "," + dataJson;
    ref.current?.injectJavaScript(`window.updateProjectPage?.(${metadata}${argument}); true;`);
    sentData.current = dataJson;
  }, [dataJson, metadata]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the mounted local HTML document without reloading its navigation or disclosures
  useEffect(() => {
    if (documentReady.current) update();
  }, [update]);
  return (
    <WebView<object>
      key={generation}
      ref={ref}
      source={source}
      accessibilityLabel={title}
      textZoom={Math.round(fontScale * 100)}
      style={{ flex: 1, backgroundColor: theme.variables["--background"] }}
      originWhitelist={["*"]}
      allowFileAccess={false}
      mixedContentMode="never"
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(request) => isProjectPageUrl(request.url)}
      onLoadStart={() => {
        documentReady.current = false;
      }}
      onRenderProcessGone={() => {
        documentReady.current = false;
        setGeneration(generation + 1);
      }}
      onMessage={(event) => {
        if (!isProjectPageUrl(event.nativeEvent.url)) return;
        const action = parseProjectPageAction(event.nativeEvent.data);
        if (action?.kind === "ready") {
          documentReady.current = true;
          sentData.current = undefined;
          update();
        } else if (action && documentReady.current) onAction(action);
      }}
    />
  );
}

function useDirectoryCard() {
  const icons = useAtomValue(projectDirectoryIcons);
  const shells = useQuietThreadShells();
  const counts = projectCountLabels(useMessages());
  const activity = projectDirectoryActivity(shells);
  return (project: EnvironmentProject) => {
    const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    const signals = activity.get(key) ?? {
      threadCount: 0,
      activeCount: 0,
      waitingCount: 0,
      lastActiveAt: null,
    };
    return {
      ...signals,
      activeLabel: counts.activeNow(signals.activeCount),
      waitingLabel: counts.needsYou(signals.waitingCount),
      ...icons.get(key),
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      createdAt: project.createdAt,
      archivedAt: project.archivedAt ?? null,
    };
  };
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
  const gt = useGT();
  const labels = projectDashboardLabels(useMessages());
  const card = useDirectoryCard();
  return (
    <ProjectPageBody
      title={gt`Choose project`}
      page={{
        kind: "picker",
        disabled,
        content: {
          labels,
          rows: rows.map(({ project, title, environmentLabel }) => ({
            project: { ...card(project), title },
            environmentId: project.environmentId,
            description: `${environmentLabel} · ${project.workspaceRoot}`,
          })),
        },
      }}
      onAction={(action) => {
        if (disabled || action.kind !== "project") return;
        const target = rows.find(
          ({ project }) =>
            project.environmentId === action.environmentId && project.id === action.projectId,
        );
        if (target) onSelect(target.project);
      }}
    />
  );
}

export function ProjectDirectoryScreen() {
  const gt = useGT();
  const labels = projectDashboardLabels(useMessages());
  const { query, sort, menus, search } = useProjectDirectoryToolbar(labels);
  const navigation = useNavigation();
  const projects = useProjects();
  const { environments, state } = useWorkspaceState();
  const card = useDirectoryCard();
  const groups = new Map<
    string,
    {
      environmentId: string;
      label: string;
      projects: ReturnType<typeof card>[];
    }
  >();
  for (const project of projects) {
    let group = groups.get(project.environmentId);
    if (!group) {
      group = {
        environmentId: project.environmentId,
        label:
          environments.find((e) => e.environmentId === project.environmentId)?.environmentLabel ??
          project.environmentId,
        projects: [],
      };
      groups.set(project.environmentId, group);
    }
    group.projects.push(card(project));
  }
  const page: ProjectPage = {
    kind: "directory",
    content: {
      groups: [...groups.values()],
      labels,
      query,
      sort,
      emptyMessage: groups.size
        ? undefined
        : state.isLoadingConnections
          ? gt`Loading…`
          : gt`No projects yet.`,
    },
  };
  return (
    <ProjectWebView
      page={page}
      title={gt`Projects`}
      toolbar={groups.size ? { menus, search } : undefined}
      onAction={(action) => {
        if (
          action.kind === "project" &&
          projects.some(
            (p) => p.environmentId === action.environmentId && p.id === action.projectId,
          )
        )
          navigation.dispatch(
            StackActions.push("ProjectDashboard", {
              environmentId: action.environmentId,
              projectId: action.projectId,
            }),
          );
      }}
    />
  );
}

export function ProjectDashboardScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: string; readonly projectId: string }>) {
  const { environmentId, projectId } = route.params;
  return (
    <Dashboard
      key={JSON.stringify([environmentId, projectId])}
      environmentId={EnvironmentId.make(environmentId)}
      projectId={ProjectId.make(projectId)}
    />
  );
}

function Dashboard({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expanded, setExpanded] = useState<ThreadId | null>(null);
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
  const lastVisitedAt = useMobileProjectVisitBaseline(projectKey);
  const project = useProjects().find(
    (p) => p.id === projectId && p.environmentId === environmentId,
  );
  const { environments } = useWorkspaceState();
  const shells = useQuietThreadShells();
  const environment = environments.find((e) => e.environmentId === environmentId);
  const environmentLabel = environment?.environmentLabel ?? environmentId;
  const connected = environment?.connectionState === "connected";
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const canReadWhatsApp = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dashboard = useEnvironmentQuery(
    session || sessionError
      ? serverEnvironment.projectDashboard(
          { environmentId, input: { projectId, timeZone } },
          sessionError ? null : session,
        )
      : null,
  );
  const account = useEnvironmentQuery(
    connected && canReadWhatsApp
      ? serverEnvironment.whatsappAccount({ environmentId, input: {} })
      : null,
  );
  const chats = useEnvironmentQuery(
    account.data
      ? serverEnvironment.whatsappChats({
          environmentId,
          input: {
            sessionId: account.data.sessionId,
            phone: account.data.phone,
            offset: 0,
            search: (project?.title ?? "").slice(0, 200),
          },
        })
      : null,
  );
  const taskList = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  // `expanded` is only ever a non-BB thread of this project, checked when it is set.
  const previews = useEnvironmentQuery(
    connected && expanded
      ? previewEnvironment.list({ environmentId, input: { threadId: expanded } })
      : null,
  );
  const title = project?.title ?? gt`Project dashboard`;
  const glyph = resolveProjectIconGlyph(project?.projectIcon, title);
  const iconUrl = useAtomValue(
    project && !glyph
      ? projectFaviconUrlAtom({
          environmentId,
          cwd: project.workspaceRoot,
          faviconPath: project.faviconPath,
        })
      : noFavicon,
  );
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId }),
  );
  const organizeTopics = useAtomCommand(projectEnvironment.organizeTopics, "organize topics");
  const setThreadTopic = useAtomCommand(projectEnvironment.setThreadTopic, "move thread topic");
  const renameTopic = useAtomCommand(projectEnvironment.renameTopic, "rename topic");
  const presented = useMemo(
    () => presentedProjectDashboard(shells, environmentId, projectId, dashboard.data ?? null),
    [shells, environmentId, projectId, dashboard.data],
  );
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const liveSettled = connected && dashboard.isSuccess && !dashboard.isPending;
  const tasks = taskList.data?.tasks.filter((t) => t.projectId === projectId) ?? [];
  const previewThread = expanded
    ? presented.data.threads.find((t) => t.source !== "bb" && t.threadId === expanded)
    : undefined;
  const tab = latestBrowserTab(
    previews.data?.sessions.filter(
      (t) => t.runtime === "server" && t.navStatus._tag === "Success",
    ) ?? [],
  );
  const client = matchProjectWhatsAppChat(title, chats.data ?? []);
  const showWhatsApp = Boolean(connected && canReadWhatsApp && account.data);
  const labels = projectDashboardLabels(m);
  const canEditTopics = canOperate && connected;
  const status = connected ? null : gt`Disconnected`;
  const liveThreads = connected ? projectLiveThreads(shells, environmentId, projectId) : [];
  // A topic change rewrites thread tags; read the dashboard again so no row keeps its old topic.
  const refreshAfter = (pending: Promise<unknown>) => void pending.then(dashboard.refresh);
  const page: ProjectPage = {
    kind: "dashboard",
    iconDataUrl: iconUrl?.startsWith("data:image/") ? iconUrl : null,
    iconText: glyph?.kind === "emoji" ? glyph.emoji : (glyph?.text ?? null),
    content: {
      title,
      workspaceRoot: project?.workspaceRoot ?? "",
      environmentLabel,
      labels,
      data: presented.data,
      detailPending: connected && !dashboard.error && presented.detailPending,
      marks: presented.marks,
      client,
      showWhatsApp,
      locale,
      lastVisitedAt,
      organizingTopics,
      status: dashboard.error ? null : status,
      error: dashboard.error,
      liveThreads,
      refreshDisabled: !connected || dashboard.isPending,
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        enabled: task.enabled,
        nextRunAt: task.nextRunAt,
      })),
      taskStatus: taskList.error,
    },
    ...(canEditTopics ? { topicActions: { organize: true, move: true, rename: true } } : {}),
    preview: previewThread
      ? {
          threadId: previewThread.threadId,
          title: tab
            ? browserTabTitle(tab, m)
            : (previews.error ?? (previews.data ? gt`No open browser preview.` : gt`Loading…`)),
          action: tab ? gt`Open browser preview` : null,
        }
      : null,
  };
  return (
    <>
      <MobileProjectVisitRecorder
        projectKey={projectKey}
        seen={liveSettled ? presented.data.threads : null}
      />
      <ProjectWebView
        title={title}
        page={page}
        onAction={(action) => {
          switch (action.kind) {
            case "refresh":
              if (connected) dashboard.refresh();
              break;
            case "settings":
              setSettingsOpen(true);
              break;
            case "whatsapp":
              selectTab("whatsapp");
              break;
            case "expand":
              if (action.threadId === null) setExpanded(null);
              else {
                const thread = presented.data.threads.find(
                  (t) => t.source !== "bb" && t.threadId === action.threadId,
                );
                if (thread) setExpanded(thread.threadId);
              }
              break;
            case "thread": {
              const thread = presented.data.threads.find(
                (t) => t.source !== "bb" && t.threadId === action.threadId,
              );
              const id = thread?.threadId ?? liveThreads.find((t) => t.id === action.threadId)?.id;
              if (id)
                navigation.dispatch(StackActions.push("Thread", { environmentId, threadId: id }));
              break;
            }
            case "preview":
              if (connected && tab && previewThread?.threadId === action.threadId)
                navigation.dispatch(
                  StackActions.push("ThreadBrowserPreview", {
                    environmentId,
                    threadId: previewThread.threadId,
                    tabId: tab.tabId,
                  }),
                );
              break;
            case "archive":
              if (presented.data.threads.some((t) => t.archivedAt))
                navigation.dispatch(StackActions.push("SettingsArchive"));
              break;
            case "organizeTopics":
            case "moveThread":
            case "renameTopic":
              dispatchProjectTopicAction(action, canEditTopics, {
                organize: () =>
                  refreshAfter(organizeTopics({ environmentId, input: { projectId } })),
                move: (threadId, topic) => {
                  // The page hides Move on BB rows; a message naming one or a stranger is stale.
                  const thread = presented.data.threads.find(
                    (t) => t.source !== "bb" && t.threadId === threadId,
                  );
                  if (thread)
                    refreshAfter(
                      setThreadTopic({
                        environmentId,
                        input: { threadId: thread.threadId, topic },
                      }),
                    );
                },
                rename: (from, to) =>
                  refreshAfter(renameTopic({ environmentId, input: { projectId, from, to } })),
              });
              break;
            case "task": {
              const task = tasks.find((t) => t.id === action.taskId);
              if (connected && task) {
                startScheduledTaskEditor({
                  environmentId,
                  environmentLabel,
                  draft: editDraft(task),
                });
                navigation.dispatch(StackActions.push("SettingsScheduledTaskEdit"));
              }
              break;
            }
          }
        }}
      />
      <ProjectSettingsSheet
        environmentId={environmentId}
        projectId={projectId}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
