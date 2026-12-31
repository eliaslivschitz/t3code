import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { presentedProjectDashboard } from "@t3tools/client-runtime/state/project-board";
import projectDashboardHtml from "@t3tools/mobile-project-dashboard";
import {
  isProjectLinkUrl,
  projectCountLabels,
  projectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import type { ProjectDirectoryDensity, ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import { projectOverview, type ProjectPulseFilter } from "@t3tools/project-dashboard-dom/overview";
import { threadsSinceVisit } from "@t3tools/shared/projectVisit";
import Storage from "expo-sqlite/kv-store";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useStandingThreads } from "./useStandingThreads";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { useProjectWork } from "./useProjectWork";
import { useProjectDirectoryLayout } from "./useProjectDirectoryLayout";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { projectFaviconUrlAtom } from "../../state/assets";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveProjectIconGlyph } from "../../lib/projectIcon";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import type { ProjectDirectoryRow } from "@t3tools/client-runtime/state/project-directory";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useWorkspaceState } from "../../state/workspace";
import { useCompactWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useDeviceType } from "../../native/native-layout-metrics";
import { ProjectSettingsSheet } from "./ProjectOpenWaMcpSection";
import { ProjectTopicThreadList } from "./ProjectTopicThreadList";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useT3ProjectFile } from "./useT3ProjectFile";
import { ProjectDirectoryFilterBar } from "./ProjectDirectoryFilterBar";
import {
  useProjectDirectoryThreadFilter,
  type ProjectDirectoryThreadFilter,
} from "./projectDirectoryFilter";
import { useProjectDirectoryRows } from "./useProjectDirectoryRows";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { startScheduledTaskEditor } from "../settings/scheduled-task-editor-state";
import { editDraft } from "../settings/scheduledTaskDraft";
import { MobileProjectVisitRecorder, useMobileProjectVisitBaseline } from "./projectVisitStore";
import {
  embeddedProjectSettingsOpenAtom,
  projectHeaderActions,
  useNewProjectThread,
  useOpenProjectCheckout,
  useOpenProjectThread,
  useProjectHeaderData,
  useProjectThreadFilter,
  usePublishEmbeddedProjectHeader,
} from "./projectHeader";
import { projectTasksSummary, sinceVisitSummary } from "./project-pulse-data";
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
      setBuiltInZoomControls={false}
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
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  const counts = projectCountLabels(useMessages());
  const activity = projectDirectoryActivity(shells, standing);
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
  rows: ReadonlyArray<ProjectDirectoryRow<EnvironmentProject>>,
  query: string,
  sort: ProjectDirectorySort,
  density: ProjectDirectoryDensity | undefined,
  rail: boolean,
  zoomable: boolean,
  filter: ProjectDirectoryThreadFilter,
): ProjectPage {
  const gt = useGT();
  const m = useMessages();
  const labels = projectDashboardLabels(m);
  const counts = projectCountLabels(m);
  const { environments, state } = useWorkspaceState();
  const card = useDirectoryCard();
  const machineLabel = (environmentId: EnvironmentId) =>
    environments.find((e) => e.environmentId === environmentId)?.environmentLabel ?? environmentId;
  return {
    kind: "directory",
    content: {
      projects: rows.map((row) => ({
        ...card(row.representative),
        title: row.title,
        environmentId: row.representative.environmentId,
        selectionKey: row.key,
        createdAt: row.createdAt,
        checkoutPaths: row.members.map((member) => member.workspaceRoot),
        machines: row.environmentIds.map(machineLabel),
        threadCount: row.threadCount,
        activeCount: row.activeCount,
        waitingCount: row.waitingCount,
        standingCount: row.standingCount,
        lastActiveAt: row.lastActiveAt,
        activeLabel: counts.activeNow(row.activeCount),
        waitingLabel: counts.needsYou(row.waitingCount),
        standingLabel: counts.standing(row.standingCount),
      })),
      labels,
      query,
      sort,
      density,
      rail,
      zoomable,
      ...(rail
        ? {}
        : {
            selected: rows.filter((row) => filter.isSelected(row)).map((row) => row.key),
          }),
      emptyMessage: rows.length
        ? undefined
        : state.isLoadingConnections
          ? gt`Loading…`
          : gt`No projects yet.`,
    },
  };
}

function directoryActionHandler(
  rows: ReadonlyArray<ProjectDirectoryRow<EnvironmentProject>>,
  onSelect: (project: EnvironmentProject, restoreFilter?: () => void) => void,
  filter: ProjectDirectoryThreadFilter,
  onDensityChange?: (density: ProjectDirectoryDensity) => void,
) {
  return (action: ProjectPageAction) => {
    if (action.kind === "density") {
      onDensityChange?.(action.density);
      return;
    }
    if (action.kind !== "project") return;
    const row = rows.find(
      ({ representative }) =>
        representative.environmentId === action.environmentId &&
        representative.id === action.projectId,
    );
    if (row) {
      onSelect(row.representative, filter.select(row));
    }
  };
}

/** The projects directory both its route and the thread list's empty pane render. */
export function ProjectDirectoryList({
  header,
  projects,
  query,
  sort,
  density,
  rail = false,
  onDensityChange,
  onSelect,
}: {
  /** Stays above the list, which scrolls inside its page. */
  readonly header?: ReactNode;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly query: string;
  readonly sort: ProjectDirectorySort;
  readonly density?: ProjectDirectoryDensity;
  readonly rail?: boolean;
  readonly onDensityChange?: (density: ProjectDirectoryDensity) => void;
  readonly onSelect: (project: EnvironmentProject, restoreFilter?: () => void) => void;
}) {
  const gt = useGT();
  const rows = useProjectDirectoryRows(projects);
  const filter = useProjectDirectoryThreadFilter();
  const page = useDirectoryPage(
    rows,
    query,
    sort,
    density,
    rail,
    Boolean(onDensityChange) && !rail,
    filter,
  );
  return (
    <>
      {header}
      {rail ? null : <ProjectDirectoryFilterBar filter={filter} />}
      <ProjectPageBody
        title={gt`Projects`}
        page={page}
        onAction={directoryActionHandler(rows, onSelect, filter, onDensityChange)}
      />
    </>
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
  const [localSettingsOpen, setLocalSettingsOpen] = useState(false);
  const { projectHeader } = useProjectDirectoryLayout();
  const { togglePrimarySidebar } = useAdaptiveWorkspaceLayout();
  const rail = embedded && projectHeader === "rail";
  const embeddedSettingsOpen = useAtomValue(embeddedProjectSettingsOpenAtom);
  const setEmbeddedSettingsOpen = useAtomSet(embeddedProjectSettingsOpenAtom);
  const settingsOpen = embedded ? embeddedSettingsOpen : localSettingsOpen;
  const setSettingsOpen = embedded ? setEmbeddedSettingsOpen : setLocalSettingsOpen;
  const [openOnly, setOpenOnly] = useState(false);
  const [pulseFilter, setPulseFilter] = useState<ProjectPulseFilter>(null);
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
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, projectId));
  const lastVisitedAt = useMobileProjectVisitBaseline(projectKey);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId }),
  );
  const organizeTopics = useAtomCommand(projectEnvironment.organizeTopics, "organize topics");
  const beadsStatus = useEnvironmentQuery(
    connected && serverConfig?.settings.beads.enabled === true
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId } })
      : null,
  );
  const taskList = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const header = useProjectHeaderData({
    environmentId,
    projectId,
    workspaceRoot: project?.workspaceRoot ?? null,
    environmentLabel,
    connected,
    shells,
  });
  const { marked, standingThreads, standingElsewhere, showStanding } = useStandingThreads(
    environmentId,
    projectId,
    header.checkouts,
    taskList.data?.tasks ?? [],
    taskList.data?.timeZone,
  );
  usePublishEmbeddedProjectHeader(
    { environmentId, projectId, subtitle: header.subtitle },
    embedded,
  );
  const openThread = useOpenProjectThread(embedded);
  const openCheckout = useOpenProjectCheckout(embedded);
  const newThread = useNewProjectThread(environmentId, projectId, embedded);
  const threadFilter = useProjectThreadFilter(environmentId, projectId);
  // A pull's spinner holds until its refetch settles, over data or a failed first read alike.
  if (pulled && !dashboard.isPending) setPulled(false);
  const title = titleOverride ?? project?.title ?? gt`Project dashboard`;
  const presented = useMemo(
    () =>
      presentedProjectDashboard(shells, environmentId, projectId, dashboard.data ?? null, marked),
    [shells, environmentId, projectId, dashboard.data, marked],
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
  const liveSettled = connected && dashboard.isSuccess && !dashboard.isPending;
  const sinceVisit = sinceVisitSummary(
    lastVisitedAt
      ? threadsSinceVisit(presented.data.threads, presented.marks, lastVisitedAt)
      : null,
  );
  const scheduledTasks = (taskList.data?.tasks ?? [])
    .filter((task) => task.projectId === projectId)
    .map(({ id, title, enabled }) => ({ id, title, enabled }));
  const openScheduledTask = (taskId: string) => {
    const task = taskList.data?.tasks.find((t) => t.projectId === projectId && t.id === taskId);
    if (!task) return;
    startScheduledTaskEditor({ environmentId, environmentLabel, draft: editDraft(task) });
    navigation.dispatch(StackActions.push("SettingsScheduledTaskEdit"));
  };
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
      repo: header.repo,
      openPullRequests: header.openPullRequests,
      tasksSummary: projectTasksSummary(beadsStatus.data, work.page.tasks.data),
      scheduledTasks,
      standingThreads: showStanding ? standingThreads : undefined,
      standingElsewhere,
      sinceVisit,
      pulseFilter,
      openOnly,
      // Topics list their own footer below the page; the tasks view is the page alone.
      hideFooter: work.view !== "tasks",
    },
    work: work.page,
  };
  const onAction = (action: ProjectPageAction) => {
    switch (action.kind) {
      case "settings":
        setSettingsOpen(true);
        break;
      case "thread": {
        // Standing threads are not among the page's threads.
        const threadId =
          presented.data.threads.find((t) => t.threadId === action.threadId)?.threadId ??
          standingThreads.find((t) => t.id === action.threadId)?.id;
        if (threadId) openThread({ environmentId, threadId });
        break;
      }
      case "project": {
        const checkout = standingElsewhere.find(
          (candidate) =>
            candidate.environmentId === action.environmentId &&
            candidate.projectId === action.projectId,
        );
        if (checkout) openCheckout(checkout);
        break;
      }
      case "open-only":
        setOpenOnly(action.openOnly);
        break;
      case "pulse-filter":
        setPulseFilter(action.filter);
        break;
      case "open-scheduled-task":
        openScheduledTask(action.taskId);
        break;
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
      openOnly={openOnly}
      onShowAll={() => setOpenOnly(false)}
      androidRelease={presented.data.androidRelease}
      scheduledTasks={scheduledTasks}
      scripts={page.kind === "dashboard" ? (page.content.scripts ?? []) : []}
      onOpenScheduledTask={openScheduledTask}
      onOpenThread={openThread}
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
  const headerActions = projectHeaderActions(
    labels,
    newThread,
    () => setSettingsOpen(true),
    threadFilter,
  );
  const pageView = embedded ? (
    <>
      {rail ? (
        <View className="items-center gap-2 px-1 pt-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${gt`Maximize content`}, ${title}`}
            onPress={togglePrimarySidebar}
            className="w-full items-center gap-2 rounded-xl bg-subtle px-1 py-3 active:opacity-70"
          >
            <ProjectFavicon
              environmentId={environmentId}
              projectTitle={title}
              workspaceRoot={project?.workspaceRoot}
              faviconPath={project?.faviconPath}
              projectIcon={project?.projectIcon}
              size={30}
            />
            <AppText
              numberOfLines={2}
              className="text-center text-sm font-t3-bold text-foreground"
              style={{ writingDirection: "auto" }}
            >
              {title}
            </AppText>
            <AppText numberOfLines={2} className="text-center text-xs text-foreground-muted">
              {projectCountLabels(m).threads(presented.data.threads.length)}
            </AppText>
          </Pressable>
          {headerActions.map((action) => (
            <IconButton
              key={action.accessibilityLabel}
              accessibilityLabel={action.accessibilityLabel}
              icon={action.icon}
              selected={action.selected}
              onPress={action.onPress}
            />
          ))}
        </View>
      ) : null}
      {/* Keep the task editor and the topic list mounted when the divider reaches the rail. */}
      <View className={rail ? "hidden" : "min-h-0 flex-1"}>{content}</View>
    </>
  ) : (
    <SettingsScreen title={title} subtitle={header.subtitle} actions={headerActions}>
      <View className="flex-1">{content}</View>
    </SettingsScreen>
  );
  return (
    <>
      <MobileProjectVisitRecorder
        projectKey={projectKey}
        seen={liveSettled && !rail ? presented.data.threads : null}
      />
      {pageView}
      <ProjectSettingsSheet
        environmentId={environmentId}
        projectId={projectId}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        usage={{ enabled: showUsage, onToggle: toggleUsage }}
        topics={{
          canOrganize: canOperate && connected && presented.data.threads.length > 0,
          organizing: organizingTopics,
          onOrganize: () =>
            void organizeTopics({ environmentId, input: { projectId } }).then(dashboard.refresh),
          canExpandAll: overview.groups.some((group) => !openTopics.has(group.key)),
          canCollapseAll: openTopics.size > 0,
          onExpandAll: () => setOpenTopics(new Set(overview.groups.map((group) => group.key))),
          onCollapseAll: () => setOpenTopics(new Set()),
        }}
      />
    </>
  );
}
