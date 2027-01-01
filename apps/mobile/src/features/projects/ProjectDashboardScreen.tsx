import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { AuthOrchestrationOperateScope, AuthWhatsAppReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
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
import {
  PROJECT_DIRECTORY_DENSITIES,
  type ProjectDirectoryDensity,
} from "@t3tools/client-runtime/semantic-zoom";
import type { ProjectDirectorySort, ProjectPulseFilter } from "@t3tools/project-dashboard-dom";
import { projectPulse } from "@t3tools/project-dashboard-dom/overview";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useStandingThreads } from "./useStandingThreads";
import { formatNextScheduledTaskRun } from "../settings/scheduledTaskPresentation";
import {
  splitProjectDirectoryRows,
  visibleDirectoryRows,
} from "@t3tools/client-runtime/state/project-directory";
import { useState, type ReactNode } from "react";
import { ActionSheetIOS, Alert, Pressable, View } from "react-native";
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
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SemanticZoomPinchContainer } from "../../components/ui/SemanticZoomPinchContainer";
import { SymbolView } from "../../components/ui/AppSymbol";
import { projectLiveThreads } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  useEnvironmentServerConfig,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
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
import {
  projectHeaderActions,
  useNewProjectThread,
  useOpenProjectCheckout,
  useProjectHeaderData,
  useProjectThreadFilter,
} from "./projectHeader";
import { ProjectDirectoryFilterBar } from "./ProjectDirectoryFilterBar";
import { useProjectDirectoryThreadFilter } from "./projectDirectoryFilter";
import { useProjectDirectoryRows } from "./useProjectDirectoryRows";
import { projectTasksSummary } from "./project-pulse-data";
import { ProjectTasksSection } from "./ProjectTasksSection";
import { useProjectWork } from "./useProjectWork";
import { useT3ProjectFile } from "./useT3ProjectFile";

import { MobileProjectVisitRecorder, useMobileProjectVisitBaseline } from "./projectVisitStore";

const LANE_BAR: Record<ProjectThreadLane, string> = {
  needsYou: "bg-warning",
  working: "bg-primary",
  open: "bg-foreground/35",
  done: "bg-foreground/15",
};

function threadStatusWord(
  thread: { readonly archivedAt: string | null },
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
  iconSize = 22,
}: {
  readonly project: EnvironmentProject;
  readonly title: string;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly iconSize?: number;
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
          size={iconSize}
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

function useProjectDirectoryLabels() {
  const m = useMessages();
  return { labels: projectDashboardLabels(m), counts: projectCountLabels(m) };
}

function ProjectDirectoryIconGrid({
  rows,
  isSelected,
  onSelect,
}: {
  readonly rows: ReturnType<typeof useProjectDirectoryRows>;
  readonly isSelected: (row: ReturnType<typeof useProjectDirectoryRows>[number]) => boolean;
  readonly onSelect: (row: ReturnType<typeof useProjectDirectoryRows>[number]) => void;
}) {
  return (
    <View className="flex-row flex-wrap gap-2.5">
      {rows.map((row) => {
        const project = row.representative;
        const selected = isSelected(row);
        const dotClass =
          row.waitingCount > 0 ? "bg-warning" : row.activeCount > 0 ? "bg-primary" : null;
        return (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={isolateText(row.title)}
            onPress={() => onSelect(row)}
            className={cn(
              "min-w-[78px] grow basis-[22%] items-center gap-1.5 rounded-2xl bg-grouped-card px-2 py-3 active:opacity-70",
              selected && "border border-primary",
            )}
          >
            <View className="relative">
              <ProjectFavicon
                environmentId={project.environmentId}
                projectTitle={project.title}
                workspaceRoot={project.workspaceRoot}
                faviconPath={project.faviconPath}
                projectIcon={project.projectIcon}
                size={42}
              />
              {dotClass ? (
                <View
                  className={cn(
                    "absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-grouped-card",
                    dotClass,
                  )}
                />
              ) : null}
            </View>
            <AppText
              textRole="caption"
              numberOfLines={1}
              className="w-full text-center font-t3-medium text-foreground"
            >
              {row.title}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ProjectDirectoryList({
  header,
  projects,
  query,
  sort,
  density = "full",
  rail = false,
  onDensityChange,
  onSelect,
}: {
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
  const { labels, counts } = useProjectDirectoryLabels();
  const locale = useLocale();
  const { environments, isReady } = useEnvironments();
  const now = useNowMinuteMs(useIsFocused());
  const rows = useProjectDirectoryRows(projects);
  const filter = useProjectDirectoryThreadFilter();
  const [earlierOpen, setEarlierOpen] = useState(false);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const needle = query.trim();
  const machineLabel = (environmentId: EnvironmentId) =>
    environments.find((env) => env.environmentId === environmentId)?.label ?? environmentId;
  const matches = visibleDirectoryRows(rows, { query, sort, locale, machineLabel });
  const { recent, earlier } = splitProjectDirectoryRows(matches, now);
  // A search shows its matches, wherever they fall; otherwise earlier projects wait to be asked for.
  const earlierShown = earlierOpen || needle !== "";
  const iconGrid = density === "icon" && !rail;
  const selectRow = (row: (typeof rows)[number]) => {
    onSelect(row.representative, filter.select(row));
  };
  const renderRow = (row: (typeof rows)[number]) => {
    const project = row.representative;
    if (density === "icon" && rail) {
      return (
        <Pressable
          key={row.key}
          accessibilityRole="button"
          accessibilityLabel={isolateText(row.title)}
          onPress={() => selectRow(row)}
          className="min-h-12 items-center justify-center active:opacity-70"
        >
          <ProjectFavicon
            environmentId={project.environmentId}
            projectTitle={project.title}
            workspaceRoot={project.workspaceRoot}
            faviconPath={project.faviconPath}
            projectIcon={project.projectIcon}
            size={24}
          />
        </Pressable>
      );
    }
    const signals = directorySignals(row.createdAt, row, now, relative);
    const threadCount = counts.threads(signals.count);
    const waiting = signals.waiting > 0 ? counts.needsYou(signals.waiting) : null;
    const active = signals.active > 0 ? counts.activeNow(signals.active) : null;
    const standing = row.standingCount > 0 ? counts.standing(row.standingCount) : null;
    const iconSize = density === "compact" ? 20 : density === "expanded" ? 38 : 22;
    const expandedContext =
      density === "expanded"
        ? [row.environmentIds.map(machineLabel).join(" · "), project.workspaceRoot]
            .filter(Boolean)
            .join(" · ")
        : undefined;
    return (
      <ProjectDirectoryRow
        key={row.key}
        project={project}
        title={row.title}
        iconSize={iconSize}
        description={
          density === "compact"
            ? undefined
            : density === "expanded"
              ? [signals.relative, expandedContext].filter(Boolean).join(" · ")
              : (signals.relative ?? undefined)
        }
        accessibilityLabel={[
          isolateText(row.title),
          signals.relative,
          threadCount,
          waiting,
          active,
          standing,
        ]
          .filter(Boolean)
          .join(", ")}
        meta={
          density === "compact" ? (
            signals.count > 0 ? (
              <AppText textRole="caption" className="text-foreground-muted">
                {signals.count.toLocaleString(locale)}
              </AppText>
            ) : undefined
          ) : (
            <View className="flex-row flex-wrap gap-x-3 gap-y-1">
              <AppText textRole="caption" className="text-foreground-muted">
                {threadCount}
              </AppText>
              {waiting ? <AppText textRole="caption">{waiting}</AppText> : null}
              {active ? <AppText textRole="caption">{active}</AppText> : null}
              {standing ? (
                <AppText textRole="caption" className="text-foreground-muted">
                  {standing}
                </AppText>
              ) : null}
            </View>
          )
        }
        onPress={() => selectRow(row)}
      />
    );
  };
  const earlierToggle = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: earlierShown }}
      accessibilityLabel={
        earlierShown
          ? gt`Hide ${{ title: labels.earlierProjects }}`
          : gt`Show ${{ title: labels.earlierProjects }}`
      }
      hitSlop={8}
      onPress={() => setEarlierOpen(!earlierOpen)}
      className="min-h-8 justify-center px-4 active:opacity-70"
    >
      <AppText textRole="caption" className="text-foreground-muted">
        {earlierShown ? gt`Hide` : gt`Show ${{ count: earlier.length }}`}
      </AppText>
    </Pressable>
  );
  const pinchEnabled = Boolean(onDensityChange) && !rail;
  return (
    <SemanticZoomPinchContainer
      levels={PROJECT_DIRECTORY_DENSITIES}
      current={density}
      enabled={pinchEnabled}
      onChange={onDensityChange}
    >
      <Content>
        {header ? <View className="-mx-4 -mt-4">{header}</View> : null}
        {rail ? null : <ProjectDirectoryFilterBar filter={filter} />}
        {projects.length === 0 ? (
          <Notice>{isReady ? gt`No projects yet.` : gt`Loading…`}</Notice>
        ) : null}
        {projects.length > 0 && matches.length === 0 && <Notice>{labels.noProjectsMatch}</Notice>}
        {recent.length > 0 ? (
          iconGrid ? (
            <View className="gap-2">
              <AppText textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
                {labels.recentProjects}
              </AppText>
              <ProjectDirectoryIconGrid
                rows={recent}
                isSelected={filter.isSelected}
                onSelect={selectRow}
              />
            </View>
          ) : (
            <ListSection title={rail ? undefined : labels.recentProjects}>
              {recent.map(renderRow)}
            </ListSection>
          )
        ) : null}
        {earlier.length > 0 ? (
          iconGrid ? (
            <View className="gap-2">
              <View className="flex-row items-center justify-between">
                <AppText textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">
                  {labels.earlierProjects}
                </AppText>
                {needle === "" ? earlierToggle : null}
              </View>
              {earlierShown ? (
                <ProjectDirectoryIconGrid
                  rows={earlier}
                  isSelected={filter.isSelected}
                  onSelect={selectRow}
                />
              ) : null}
            </View>
          ) : (
            <ListSection
              title={rail ? undefined : labels.earlierProjects}
              trailing={!rail && needle === "" ? earlierToggle : undefined}
            >
              {rail && needle === "" ? earlierToggle : null}
              {earlierShown ? earlier.map(renderRow) : null}
            </ListSection>
          )
        ) : null}
      </Content>
    </SemanticZoomPinchContainer>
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

function PulseStrip(props: {
  readonly cells: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly tone?: "warn" | "live";
    readonly pressed: boolean;
    readonly disabled?: boolean;
    readonly onPress: () => void;
  }>;
}) {
  return (
    <View className="flex-row gap-2">
      {props.cells.map((cell) => (
        <Pressable
          key={cell.id}
          accessibilityRole="button"
          accessibilityLabel={`${cell.label}, ${cell.value}`}
          accessibilityState={{ selected: cell.pressed, disabled: cell.disabled === true }}
          disabled={cell.disabled}
          onPress={cell.onPress}
          className={cn(
            "min-w-0 flex-1 rounded-xl border px-2.5 py-2 active:opacity-70",
            cell.pressed ? "border-primary bg-primary/10" : "border-border-subtle bg-card",
          )}
        >
          <AppText
            className={cn(
              "text-lg font-t3-bold tabular-nums",
              cell.tone === "warn" && "text-warning-foreground",
              cell.tone === "live" && "text-primary",
            )}
          >
            {cell.value}
          </AppText>
          <AppText numberOfLines={1} textRole="caption" className="text-foreground-muted">
            {cell.label}
          </AppText>
        </Pressable>
      ))}
    </View>
  );
}

function DashboardFrame(props: {
  readonly embedded: boolean;
  readonly title: string;
  readonly subtitle: string | null;
  readonly settingsLabel: string;
  readonly onSettings: () => void;
  readonly newThreadLabel: string;
  readonly onNewThread: () => void;
  readonly threadFilter: ReturnType<typeof useProjectThreadFilter>;
  readonly refreshLabel: string;
  readonly refreshDisabled: boolean;
  readonly onRefresh: () => void;
  readonly children: ReactNode;
}) {
  const actions = projectHeaderActions(
    { newThread: props.newThreadLabel, projectSettings: props.settingsLabel },
    props.onNewThread,
    props.onSettings,
    props.threadFilter,
  );
  if (props.embedded) {
    return (
      <View className="min-h-0 flex-1 bg-screen">
        <View className="flex-row items-center ps-4">
          <AppText
            numberOfLines={1}
            textRole="caption"
            className="min-w-0 flex-1 text-foreground-muted"
            style={{ writingDirection: "auto" }}
          >
            {props.subtitle}
          </AppText>
          {actions.map((action) => (
            <Pressable
              key={action.accessibilityLabel}
              accessibilityRole="button"
              accessibilityLabel={action.accessibilityLabel}
              accessibilityState={{ selected: action.selected }}
              onPress={action.onPress}
              className="size-11 items-center justify-center"
            >
              <SymbolView name={action.icon} size={18} tintColorClassName="accent-icon" />
            </Pressable>
          ))}
        </View>
        {props.children}
      </View>
    );
  }
  return (
    <SettingsScreen
      title={props.title}
      subtitle={props.subtitle}
      actions={actions}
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
  const [pulseFilter, setPulseFilter] = useState<ProjectPulseFilter>(null);
  const [openOnly, setOpenOnly] = useState(false);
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
  const setSettingsThread = useAtomCommand(threadEnvironment.setSettingsThread, "move thread");
  const [operationsOpen, setOperationsOpen] = useState(false);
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
  const environmentLabel =
    environments.find((environment) => environment.environmentId === environmentId)
      ?.environmentLabel ?? environmentId;
  const header = useProjectHeaderData({
    environmentId,
    projectId,
    workspaceRoot: project?.workspaceRoot ?? null,
    environmentLabel,
    connected,
    shells,
  });
  const { marked, standingThreads, standingElsewhere, showStanding, canAddStanding } =
    useStandingThreads(
      environmentId,
      projectId,
      header.checkouts,
      taskList.data?.tasks ?? [],
      taskList.data?.timeZone,
    );
  const openCheckout = useOpenProjectCheckout(embedded);
  const beadsStatus = useEnvironmentQuery(
    connected && serverConfig?.settings.beads.enabled === true
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId } })
      : null,
  );
  const newThread = useNewProjectThread(environmentId, projectId, embedded);
  const threadFilter = useProjectThreadFilter(environmentId, projectId);
  const presented = presentedProjectDashboard(
    shells,
    environmentId,
    projectId,
    dashboard.data ?? null,
    marked,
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
  const shownSections = openOnly
    ? sections.filter((section) => {
        const lanes = topicLaneCounts(section.threads, presented.marks);
        return lanes.needsYou + lanes.working + lanes.open > 0;
      })
    : sections;
  const tasksSummary = projectTasksSummary(beadsStatus.data, work.page.tasks.data);
  const waitingTasks = tasksSummary?.waitingOwner ?? 0;
  const pulse = projectPulse({
    threads: presented.data.threads,
    marks: presented.marks,
    days: presented.data.days,
    today: new Date(now),
    nowMs: now,
    standing: standingThreads,
  });
  const { openPullRequests } = header;
  const needsYouCount = pulse.needsYouThreads.length + waitingTasks;
  const showPullRequests = openPullRequests.length > 0 || !tasksSummary;
  const toggleFilter = (next: Exclude<ProjectPulseFilter, null>) =>
    setPulseFilter(pulseFilter === next ? null : next);
  const settledRecently = presented.data.threads
    .filter(
      (thread) =>
        projectThreadLane(thread, presented.marks[thread.threadId]) === "done" &&
        Date.parse(thread.updatedAt) >= now - 7 * 86_400_000,
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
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
    const operations = canAddStanding ? [labels.standingThreads] : [];
    const options = [
      ...operations,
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
      (picked) => {
        if (picked < operations.length) {
          void setSettingsThread({
            environmentId,
            input: { threadId, settingsThread: { standing: true } },
          });
          return;
        }
        const index = picked - operations.length;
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
        subtitle={header.subtitle}
        settingsLabel={labels.projectSettings}
        onSettings={() => setSettingsOpen(true)}
        newThreadLabel={labels.newThread}
        onNewThread={newThread}
        threadFilter={threadFilter}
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
          {presented.data.threads.length > 0 || standingThreads.length > 0 ? (
            <PulseStrip
              cells={[
                {
                  id: "needsYou",
                  label: labels.needsYou,
                  value: needsYouCount.toLocaleString(locale),
                  ...(needsYouCount > 0 ? { tone: "warn" as const } : {}),
                  pressed: pulseFilter === "needsYou",
                  onPress: () => toggleFilter("needsYou"),
                },
                {
                  id: "running",
                  label: labels.running,
                  value: pulse.workingThreads.length.toLocaleString(locale),
                  ...(pulse.workingThreads.length > 0 ? { tone: "live" as const } : {}),
                  pressed: pulseFilter === "running",
                  onPress: () => toggleFilter("running"),
                },
                showPullRequests
                  ? {
                      id: "prs",
                      label: labels.openPullRequests,
                      value: openPullRequests.length.toLocaleString(locale),
                      pressed: pulseFilter === "prs",
                      onPress: () => toggleFilter("prs"),
                    }
                  : {
                      id: "tasks",
                      label: labels.tasks,
                      value: (tasksSummary?.open ?? 0).toLocaleString(locale),
                      ...(waitingTasks > 0 ? { tone: "warn" as const } : {}),
                      pressed: work.view === "tasks",
                      onPress: () => {
                        setPulseFilter(null);
                        work.onAction({ kind: "work-view", view: "tasks" });
                      },
                    },
                {
                  id: "history",
                  label: labels.settled7d,
                  value: pulse.settled7d.toLocaleString(locale),
                  pressed: pulseFilter === "history",
                  onPress: () => toggleFilter("history"),
                },
              ]}
            />
          ) : null}
          {pulseFilter ? (
            <ListSection
              title={
                pulseFilter === "needsYou"
                  ? labels.needsYou
                  : pulseFilter === "running"
                    ? labels.running
                    : pulseFilter === "prs"
                      ? labels.openPullRequests
                      : labels.settled7d
              }
              trailing={
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setPulseFilter(null)}
                  className="min-h-11 justify-center px-4 active:opacity-70"
                >
                  <AppText textRole="footnote" className="text-primary">
                    {labels.clearFilter}
                  </AppText>
                </Pressable>
              }
            >
              {(pulseFilter === "needsYou"
                ? pulse.needsYouThreads
                : pulseFilter === "running"
                  ? pulse.workingThreads
                  : pulseFilter === "history"
                    ? settledRecently
                    : []
              ).map((thread) => (
                <ListActionRow
                  key={thread.threadId}
                  label={thread.title}
                  description={formatRelativeActivity(thread.updatedAt, now, relative) ?? undefined}
                  onPress={() => openThread(thread.threadId)}
                />
              ))}
              {pulseFilter === "needsYou" && waitingTasks > 0 ? (
                <ListActionRow
                  label={labels.reviewTasks}
                  detail={waitingTasks.toLocaleString(locale)}
                  onPress={() => {
                    setPulseFilter(null);
                    work.onAction({ kind: "work-view", view: "tasks" });
                  }}
                />
              ) : null}
              {pulseFilter === "prs"
                ? openPullRequests.map((pr) => (
                    <ListActionRow
                      key={`${pr.threadId}#${pr.number}`}
                      label={`#${pr.number} ${pr.title}`}
                      onPress={() => openThread(ThreadId.make(pr.threadId))}
                    />
                  ))
                : null}
              {(pulseFilter === "needsYou" &&
                pulse.needsYouThreads.length === 0 &&
                waitingTasks === 0) ||
              (pulseFilter === "running" && pulse.workingThreads.length === 0) ||
              (pulseFilter === "prs" && openPullRequests.length === 0) ||
              (pulseFilter === "history" && settledRecently.length === 0) ? (
                <Notice>
                  {pulseFilter === "needsYou"
                    ? labels.nothingWaiting
                    : pulseFilter === "running"
                      ? labels.nothingRunning
                      : pulseFilter === "prs"
                        ? labels.noOpenPullRequests
                        : labels.noThreads}
                </Notice>
              ) : null}
            </ListSection>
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
                    {rows.slice(0, cap).map((thread) => (
                      <ListActionRow
                        key={thread.threadId}
                        label={thread.title}
                        description={label}
                        onPress={() => openThread(thread.threadId)}
                      />
                    ))}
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
          <View className="flex-row items-center gap-3 px-1 pt-1">
            <View className="min-w-0 flex-1 flex-row items-center gap-2">
              {work.view !== "tasks" && presented.data.threads.length > 0 ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: openOnly }}
                    onPress={() => setOpenOnly(!openOnly)}
                    className={cn(
                      "flex-row items-center gap-1 rounded-full border px-2.5 py-1 active:opacity-70",
                      openOnly ? "border-primary bg-primary/10" : "border-border-subtle",
                    )}
                  >
                    <AppText textRole="footnote" className="font-t3-bold">
                      {pulse.openCount.toLocaleString(locale)}
                    </AppText>
                    <AppText textRole="footnote">{labels.openWord}</AppText>
                  </Pressable>
                  <AppText
                    numberOfLines={1}
                    textRole="footnote"
                    className="min-w-0 shrink text-foreground-muted"
                  >
                    {pulse.settledCount.toLocaleString(locale)} {labels.settledWord}
                  </AppText>
                </>
              ) : null}
            </View>
            <View className="w-44">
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
          </View>
          {work.view === "tasks" ? (
            <ProjectTasksSection work={work.page.tasks} locale={locale} onAction={work.onAction} />
          ) : null}
          <ListSection title={labels.threads} hidden={work.view === "tasks"}>
            {showStanding ? (
              <View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: operationsOpen }}
                  onPress={() => setOperationsOpen(!operationsOpen)}
                  className="min-h-11 flex-row items-center gap-2 ps-4 pe-1 active:opacity-70"
                >
                  <AppText textRole="headline" className="min-w-0 flex-1 py-2">
                    {labels.standingThreads}
                  </AppText>
                  {standingThreads.length > 0 ? (
                    <AppText textRole="footnote" className="text-foreground-muted">
                      {standingThreads.length.toLocaleString(locale)}
                    </AppText>
                  ) : null}
                  <View className="size-11 items-center justify-center">
                    <SymbolView
                      name={operationsOpen ? "chevron.up" : "chevron.down"}
                      size={15}
                      tintColorClassName="accent-icon-muted"
                    />
                  </View>
                </Pressable>
                {operationsOpen ? (
                  <>
                    {standingThreads.map((thread) => (
                      <ListActionRow
                        key={thread.id}
                        label={thread.title}
                        mark={
                          <View
                            className={cn(
                              "size-1.5 rounded-full",
                              LANE_BAR[projectThreadLane({ archivedAt: null }, thread.mark)],
                            )}
                          />
                        }
                        description={[
                          stateWord(thread.mark, labels) ?? noteWord(thread.mark.note, labels),
                          thread.paused ? labels.paused : null,
                          thread.schedule ?? labels.noSchedule,
                          !thread.paused && thread.nextRunAt
                            ? formatNextScheduledTaskRun(thread.nextRunAt, now, m)
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        onPress={() => openThread(thread.id)}
                      />
                    ))}
                    {standingElsewhere.map((checkout) => (
                      <ListActionRow
                        key={`${checkout.environmentId}:${checkout.projectId}`}
                        label={checkout.label}
                        description={checkout.path ?? undefined}
                        onPress={() => openCheckout(checkout)}
                      />
                    ))}
                  </>
                ) : null}
              </View>
            ) : null}
            {presented.data.threads.length === 0 ? (
              showStanding ? null : (
                <Notice>{labels.noThreads}</Notice>
              )
            ) : shownSections.length === 0 ? (
              <View className="items-center gap-3 px-4 py-4">
                <AppText textRole="body" className="text-foreground-muted">
                  {labels.noOpenTopics}
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setOpenOnly(false)}
                  className="rounded-full border border-border-subtle px-4 py-1.5 active:opacity-70"
                >
                  <AppText textRole="footnote">{labels.showAll}</AppText>
                </Pressable>
              </View>
            ) : (
              shownSections.map((section) => {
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
        topics={{
          canOrganize: canEditTopics && presented.data.threads.length > 0,
          organizing: organizingTopics,
          onOrganize: () => refreshAfter(organizeTopics({ environmentId, input: { projectId } })),
          canExpandAll: sections.length > 1 && !sections.every((section) => section.open),
          canCollapseAll: sections.length > 1 && !sections.every((section) => !section.open),
          onExpandAll: () => setToggles(toggleAllTopicSections(sections, true)),
          onCollapseAll: () => setToggles(toggleAllTopicSections(sections, false)),
        }}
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
