import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { presentedProjectDashboard } from "@t3tools/client-runtime/state/project-board";
import projectDashboardHtml from "@t3tools/mobile-project-dashboard";
import {
  isProjectLinkUrl,
  projectCountLabels,
  projectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import type { ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import { projectOverview } from "@t3tools/project-dashboard-dom/overview";
import Storage from "expo-sqlite/kv-store";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";
import { useProjectWork } from "./useProjectWork";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { projectFaviconUrlAtom } from "../../state/assets";
import { environmentProjects } from "../../state/projects";
import { resolveProjectIconGlyph } from "../../lib/projectIcon";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useWorkspaceState } from "../../state/workspace";
import { useCompactWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useDeviceType } from "../../native/native-layout-metrics";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";
import { ProjectTopicThreadList } from "./ProjectTopicThreadList";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useT3ProjectFile } from "./useT3ProjectFile";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import {
  parseProjectPageAction,
  isProjectPageUrl,
  projectPageOrigin,
  type ProjectPage,
  type ProjectPageAction,
  type ProjectPageState,
} from "./project-page-bridge";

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

const USAGE_KEY = "t3code:project-dashboard-usage";

/** Tokens and cost stay hidden until the reader asks for them; the choice is kept on this device. */
function useShowUsage() {
  const [showUsage, setShowUsage] = useState(() => Storage.getItemSync(USAGE_KEY) === "1");
  const toggle = () => {
    Storage.setItemSync(USAGE_KEY, showUsage ? "0" : "1");
    setShowUsage(!showUsage);
  };
  return [showUsage, toggle] as const;
}

function ProjectWebView({
  page,
  title,
  toolbar,
  header,
  onAction,
}: {
  page: ProjectPage;
  title: string;
  toolbar?: Pick<AppBarProps, "menus" | "search"> | undefined;
  header?: ReactNode;
  onAction: (action: ProjectPageAction) => void;
}) {
  return (
    <SettingsScreen title={title} {...toolbar}>
      {header}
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
  fitContent = false,
}: {
  page: ProjectPage;
  title: string;
  onAction: (action: ProjectPageAction) => void;
  /** Sized to its content, without its own scrolling, so a native list can follow it. */
  fitContent?: boolean;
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
  const [contentHeight, setContentHeight] = useState(1);
  const documentReady = useRef(false);
  const sentData = useRef<string | undefined>(undefined);
  const sentTasks = useRef<string | undefined>(undefined);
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
  const work = page.kind === "dashboard" ? page.work : undefined;
  const tasksJson = JSON.stringify(work?.tasks.data ?? null);
  const metadata = JSON.stringify({
    page:
      page.kind === "dashboard"
        ? {
            ...page,
            content: { ...page.content, data: null },
            ...(work ? { work: { ...work, tasks: { ...work.tasks, data: null } } } : {}),
          }
        : page,
    locale,
    theme,
    fontSize: appearance.baseFontSize,
    bottomInset: fitContent ? 0 : insets.bottom + (deviceType === "pad" || compactTabs ? 80 : 0),
  } satisfies ProjectPageState);
  // The dashboard and the tasks are most of each update, so each crosses the bridge only when
  // its content changed.
  const update = useCallback(() => {
    const dataArgument = dataJson === sentData.current ? "undefined" : dataJson;
    const tasksArgument = tasksJson === sentTasks.current ? "undefined" : tasksJson;
    ref.current?.injectJavaScript(
      `window.updateProjectPage?.(${metadata},${dataArgument},${tasksArgument}); true;`,
    );
    sentData.current = dataJson;
    sentTasks.current = tasksJson;
  }, [dataJson, tasksJson, metadata]);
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
      style={[
        fitContent ? { height: contentHeight } : { flex: 1 },
        { backgroundColor: theme.variables["--background"] },
      ]}
      scrollEnabled={!fitContent}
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
        if (action?.kind === "height") {
          if (fitContent) setContentHeight(Math.max(1, action.height));
        } else if (action?.kind === "ready") {
          documentReady.current = true;
          sentData.current = undefined;
          sentTasks.current = undefined;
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

function useDirectoryPage(
  projects: ReadonlyArray<EnvironmentProject>,
  query: string,
  sort: ProjectDirectorySort,
): ProjectPage {
  const gt = useGT();
  const labels = projectDashboardLabels(useMessages());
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
  return {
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
}

function projectActionHandler(
  projects: ReadonlyArray<EnvironmentProject>,
  onSelect: (project: EnvironmentProject) => void,
) {
  return (action: ProjectPageAction) => {
    if (action.kind !== "project") return;
    const target = projects.find(
      (p) => p.environmentId === action.environmentId && p.id === action.projectId,
    );
    if (target) onSelect(target);
  };
}

/** The projects directory both its route and the thread list's empty pane render. */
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
  const page = useDirectoryPage(projects, query, sort);
  return (
    <ProjectPageBody
      title={gt`Projects`}
      page={page}
      onAction={projectActionHandler(projects, onSelect)}
    />
  );
}

export function ProjectDirectoryScreen() {
  const gt = useGT();
  const labels = projectDashboardLabels(useMessages());
  const { query, sort, menus, search } = useProjectDirectoryToolbar(labels);
  const navigation = useNavigation();
  const projects = useProjects();
  const page = useDirectoryPage(projects, query, sort);
  return (
    <ProjectWebView
      page={page}
      title={gt`Projects`}
      toolbar={projects.length ? { menus, search } : undefined}
      onAction={projectActionHandler(projects, (project) =>
        navigation.dispatch(
          StackActions.push("ProjectDashboard", {
            environmentId: project.environmentId,
            projectId: project.id,
          }),
        ),
      )}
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

export function Dashboard({
  environmentId,
  projectId,
  title: titleOverride,
  embedded = false,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  readonly title?: string;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigation = useNavigation();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pulled, setPulled] = useState(false);
  const [openTopics, setOpenTopics] = useState<ReadonlySet<string>>(() => new Set());
  const [showUsage, toggleUsage] = useShowUsage();
  const insets = useSafeAreaInsets();
  const deviceType = useDeviceType();
  const compactTabs = useCompactWorkspaceTabs();
  const project = useProjects().find(
    (p) => p.id === projectId && p.environmentId === environmentId,
  );
  const { environments } = useWorkspaceState();
  const shells = useQuietThreadShells();
  const environment = environments.find((e) => e.environmentId === environmentId);
  const environmentLabel = environment?.environmentLabel ?? environmentId;
  const connected = environment?.connectionState === "connected";
  const work = useProjectWork(environmentId, projectId, connected);
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const dashboard = useEnvironmentQuery(
    session || sessionError
      ? serverEnvironment.projectDashboard(
          { environmentId, input: { projectId, timeZone } },
          sessionError ? null : session,
        )
      : null,
  );
  const t3File = useT3ProjectFile(project ?? null);
  const serverConfig = useEnvironmentServerConfig(environmentId);
  // A pull's spinner holds until its refetch settles, over data or a failed first read alike.
  if (pulled && !dashboard.isPending) setPulled(false);
  const title = titleOverride ?? project?.title ?? gt`Project dashboard`;
  const presented = useMemo(
    () => presentedProjectDashboard(shells, environmentId, projectId, dashboard.data ?? null),
    [shells, environmentId, projectId, dashboard.data],
  );
  const overview = useMemo(
    () =>
      projectOverview({
        threads: presented.data.threads,
        marks: presented.marks,
        locale,
        partial: presented.detailPending,
      }),
    [presented, locale],
  );
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const labels = projectDashboardLabels(m);
  const status = connected ? null : gt`Disconnected`;
  const links = t3File.file?.links;
  const page: ProjectPage = {
    kind: "dashboard",
    content: {
      environmentLabel,
      labels,
      data: presented.data,
      // Unmasked: a failed or offline read is still a partial snapshot.
      detailPending: presented.detailPending,
      marks: presented.marks,
      locale,
      status: dashboard.error ? null : status,
      error: dashboard.error,
      showUsage,
      hideThreads: true,
      links,
      scripts: project
        ? resolveProjectScripts(serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS, project)
        : undefined,
      projectFileInvalid: t3File.invalid,
    },
    work: work.page,
  };
  const onAction = (action: ProjectPageAction) => {
    switch (action.kind) {
      case "settings":
        setSettingsOpen(true);
        break;
      case "thread": {
        const thread = presented.data.threads.find(
          (t) => t.source !== "bb" && t.threadId === action.threadId,
        );
        if (thread)
          navigation.dispatch(
            StackActions.push("Thread", { environmentId, threadId: thread.threadId }),
          );
        break;
      }
      case "open-link":
        if (isProjectLinkUrl(action.url) && links?.some((link) => link.url === action.url))
          void tryOpenExternalUrl(action.url);
        break;
      default:
        work.onAction(action);
    }
  };
  const list = (
    <ProjectTopicThreadList
      environmentId={environmentId}
      groups={overview.groups}
      openKeys={openTopics}
      onOpenKeys={setOpenTopics}
      shells={shells}
      showUsage={showUsage}
      locale={locale}
      labels={labels}
      paddingBottom={insets.bottom + (deviceType === "pad" || compactTabs ? 80 : 0)}
      refreshing={pulled}
      // Offline a pull could not refetch, so the list offers none.
      onRefresh={
        connected
          ? () => {
              setPulled(true);
              dashboard.refresh();
              work.refresh();
              t3File.refresh();
            }
          : undefined
      }
      header={<ProjectPageBody page={page} title={title} onAction={onAction} fitContent />}
    />
  );
  // Tasks scroll inside the page itself, which keeps the reason field clear of the keyboard.
  const content =
    work.view === "tasks" ? (
      <ProjectPageBody page={page} title={title} onAction={onAction} />
    ) : (
      list
    );
  const pageView = embedded ? (
    <View className="min-h-0 flex-1">{content}</View>
  ) : (
    <SettingsScreen title={title}>
      <View className="flex-1">{content}</View>
    </SettingsScreen>
  );
  return (
    <>
      {pageView}
      <ProjectSettingsSheet
        environmentId={environmentId}
        projectId={projectId}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        usage={{ enabled: showUsage, onToggle: toggleUsage }}
      />
    </>
  );
}
