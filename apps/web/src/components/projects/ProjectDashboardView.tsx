import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  presentedProjectDashboard,
  projectStandingElsewhere,
  projectStandingThreads,
} from "@t3tools/client-runtime/state/project-board";
import {
  isPickableProjectMember,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { Link, useNavigate } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  PROJECT_WORK_VIEWS,
  ProjectDashboardDom,
  ProjectTasksDom,
  type BranchActionRequest,
} from "@t3tools/project-dashboard-dom";
import {
  isProjectLinkUrl,
  projectCountLabels,
  projectDashboardLabels,
} from "@t3tools/shared/projectDashboardCopy";
import { threadsSinceVisit } from "@t3tools/shared/projectVisit";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { projectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ListFilterIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquarePenIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { useEnvironment, useEnvironmentMachines } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { vcsEnvironment } from "../../state/vcs";
import { environmentThreadShells } from "../../state/threads";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { Toggle } from "../ui/toggle";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { isElectron } from "../../env";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import {
  getSidebarProjectSettingsKey,
  resolveSidebarProjectScope,
  type SidebarProjectGroupMember,
} from "../../sidebarProjectGrouping";
import { useOpenAutomationHome } from "./useOpenAutomationHome";
import {
  projectOpenPullRequests,
  projectWorktreeCount,
  readProjectVisitBaseline,
  recordProjectVisitNow,
} from "./projectPulseData";

const WorkViewSchema = Schema.Literals(PROJECT_WORK_VIEWS);

/** The machine whose copy of the project shows, and the way to its other copies. */
function CheckoutSelect({
  value,
  checkouts,
  onChange,
}: {
  readonly value: string;
  readonly checkouts: ReadonlyArray<SidebarProjectGroupMember>;
  readonly onChange: (checkout: SidebarProjectGroupMember) => void;
}) {
  const gt = useGT();
  const machines = useEnvironmentMachines();
  const options = checkouts.map((checkout) => ({
    checkout,
    value: scopedProjectKey(scopeProjectRef(checkout.environmentId, checkout.id)),
    label: checkout.environmentLabel ?? checkout.environmentId,
    machine: machines.get(checkout.environmentId) ?? "server",
    // One machine can hold several copies, which only their folders tell apart.
    path:
      checkouts.filter(({ environmentId }) => environmentId === checkout.environmentId).length > 1
        ? checkout.workspaceRoot
        : null,
  }));
  const selected = options.find((option) => option.value === value);
  return (
    <Select
      modal={false}
      value={value}
      items={options}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option && option !== selected) onChange(option.checkout);
      }}
    >
      <SelectTrigger
        size="xs"
        variant="ghost"
        className="min-w-0 max-sm:-mx-2"
        aria-label={gt({ context: "label for a list of machines to choose from" })`Machine`}
        // A narrow header has room for the project's name or the machine's, not for both.
        icon={<ChevronDownIcon className="-me-1 size-3.5 opacity-70 max-sm:hidden" />}
      >
        <EnvironmentMachineIcon aria-hidden kind={selected?.machine ?? "server"} />
        <SelectValue dir="auto" className="max-sm:hidden" />
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className="flex min-w-0 items-center gap-2">
              <EnvironmentMachineIcon aria-hidden kind={option.machine} />
              <span dir="auto" className="shrink-0">
                {option.label}
              </span>
              {option.path ? (
                <span dir="ltr" className="min-w-0 truncate text-xs text-muted-foreground">
                  {option.path}
                </span>
              ) : null}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ProjectDashboardView({
  project,
  environmentLabel,
  breadcrumb,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
  breadcrumb: ReactNode;
}) {
  const gt = useGT();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showUsage, setShowUsage] = useLocalStorage(
    "t3code:project-dashboard-usage",
    false,
    Schema.Boolean,
  );
  const [workView, setWorkView] = useLocalStorage(
    "t3code:project-work-view",
    "topics",
    WorkViewSchema,
  );
  const [branchChanging, setBranchChanging] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  // A second abandon or restore waits until the first one answers.
  const branchInFlight = useRef(false);
  const shells = useQuietThreadShells();
  const resolve = useMessages();
  const locale = useLocale();
  const { environmentId } = project;
  const projectKey = scopedProjectKey(scopeProjectRef(environmentId, project.id));
  const [visitBaseline] = useState(() => readProjectVisitBaseline(projectKey));
  const handleNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const result = useEnvironmentQuery(
    session || sessionError
      ? serverEnvironment.projectDashboard(
          {
            environmentId,
            input: { projectId: project.id, timeZone },
          },
          sessionError ? null : session,
        )
      : null,
    resolve,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  // Each read asks Git about every linked branch, so it runs only while Tasks shows.
  const tasks = useEnvironmentQuery(
    workView === "tasks"
      ? serverEnvironment.beadsTasks({ environmentId, input: { projectId: project.id } })
      : null,
    resolve,
  );
  const settings = useEnvironmentSettings(environmentId);
  const beadsStatus = useEnvironmentQuery(
    connected && settings.beads.enabled
      ? serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId: project.id } })
      : null,
    resolve,
  );
  const scheduled = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    resolve,
  );
  // Local status only: the page never fetches remotes, so it adds no polling of its own.
  const vcs = useEnvironmentQuery(
    connected && project.workspaceRoot
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: project.workspaceRoot, includeRemote: false, omitWorkingTreeFiles: true },
        })
      : null,
    resolve,
  ).data;
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId: project.id }),
  );
  const organizeTopics = useAtomCommand(projectEnvironment.organizeTopics, {
    label: "organize topics",
  });
  const branchAction = useAtomCommand(serverEnvironment.beadsBranchAction, {
    label: "change a bead's branch link",
  });
  const ownerAction = useAtomCommand(serverEnvironment.beadsOwnerAction, {
    label: "change a bead as the owner",
  });
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  const marked = useAtomValue(environmentThreadShells.markedThreadsAtom);
  const supportsStandingThreads = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.standingThreads === true,
  );
  const timestampFormat = useClientSettings((client) => client.timestampFormat);
  const openAutomationHome = useOpenAutomationHome(
    environmentId,
    result.data?.androidRelease?.home ?? null,
  );
  // The file read needs filesystem access, so a client without it gets no links.
  const t3File = useT3ProjectFileState(environmentId, project.workspaceRoot || null);
  const projects = useProjects();
  const projectGroups = useSidebarProjectGroups();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const scopeKeys = useUiStateStore((state) => state.sidebarProjectScopeKeys);
  const excludedEnvironmentIds = useUiStateStore((state) => state.sidebarExcludedEnvironmentIds);
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  // Links open on the viewer's device, so a localhost link is never read as the environment's.
  const openInSystemBrowser = useOpenInSystemBrowser(null);
  const liveSettled = connected && result.isSuccess && !result.isPending;
  const liveThreads = result.data?.threads;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the visit stamp in localStorage in step with each settled live load
  useEffect(() => {
    if (liveSettled && liveThreads) {
      recordProjectVisitNow(
        projectKey,
        liveThreads.map((thread) => thread.updatedAt),
      );
    }
  }, [liveSettled, liveThreads, projectKey]);
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const presented = presentedProjectDashboard(
    shells,
    environmentId,
    project.id,
    result.data,
    marked,
  );
  const labels = projectDashboardLabels(resolve);
  const projectGroup = projectGroups.find((group) =>
    group.memberProjectRefs.some(
      (ref) => ref.environmentId === environmentId && ref.projectId === project.id,
    ),
  );
  const settingsKey = projectGroup
    ? getSidebarProjectSettingsKey(
        projectGroup,
        projectGroupingSettings,
        projects,
        scopeProjectRef(environmentId, project.id),
      )
    : projectKey;
  const checkouts = (projectGroup?.memberProjects ?? []).filter(isPickableProjectMember);
  // Read the way the sidebar reads it: a stored project that is archived or gone filters nothing.
  const { projectGroups: filteredGroups } = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: scopeKeys,
    settings: projectGroupingSettings,
  });
  const filtersThreads =
    projectGroup !== undefined &&
    filteredGroups.length === 1 &&
    filteredGroups[0]!.projectKey === projectGroup.projectKey &&
    !excludedEnvironmentIds.includes(environmentId);
  const counts = projectCountLabels(resolve);
  const standingElsewhere = projectStandingElsewhere(
    standing,
    checkouts,
    environmentId,
    project.id,
  ).map(({ checkout, count, path }) => ({
    environmentId: checkout.environmentId,
    projectId: checkout.id,
    label: counts.standingOn(count, checkout.environmentLabel ?? checkout.environmentId),
    path,
  }));
  const openCheckout = (environment: string, id: string) =>
    void navigate({ to: "/projects", search: { environment, project: id }, replace: true });
  const taskLabels = projectTaskLabels(resolve);
  const beads = beadsStatus.data;
  const tasksSummary =
    beads?.state === "running" && beads.counts !== null
      ? {
          open: beads.counts.ready + beads.counts.inProgress,
          inProgress: beads.counts.inProgress,
          waitingOwner: tasks.data
            ? tasks.data.tasks.filter((task) => task.waitingOwner && task.status !== "closed")
                .length
            : 0,
        }
      : undefined;
  const scheduledTasks = (scheduled.data?.tasks ?? [])
    .filter((task) => task.projectId === project.id)
    .map((task) => ({ id: task.id, title: task.title, enabled: task.enabled }));
  const standingThreads = projectStandingThreads(
    standing,
    scheduled.data?.tasks ?? [],
    environmentId,
    project.id,
  ).map(({ thread, mark, task }) => ({
    id: thread.id,
    title: thread.title,
    updatedAt: thread.updatedAt,
    mark,
    schedule: task
      ? scheduleLabel(
          task.schedule,
          timestampFormat,
          scheduled.data?.timeZone,
          task.nextRunAt,
          resolve,
          locale,
        )
      : null,
    nextRunAt: task?.enabled ? task.nextRunAt : null,
    paused: task ? !task.enabled : false,
  }));
  const worktreeCount = projectWorktreeCount(
    shells,
    environmentId,
    project.id,
    project.workspaceRoot,
  );
  const since = visitBaseline
    ? threadsSinceVisit(presented.data.threads, presented.marks, visitBaseline)
    : null;
  const metaParts = [
    checkouts.length > 1 ? null : environmentLabel,
    vcs?.refName
      ? [
          vcs.refName,
          vcs.aheadCount > 0 ? `↑${vcs.aheadCount}` : null,
          vcs.behindCount > 0 ? `↓${vcs.behindCount}` : null,
        ]
          .filter(Boolean)
          .join(" ")
      : null,
    worktreeCount > 0 ? counts.worktrees(worktreeCount) : null,
  ].filter(Boolean);
  const status = connected ? null : gt`Disconnected`;
  const tasksBusy = workView === "tasks" && (tasks.isPending || branchChanging);
  const openLink = (url: string) => {
    if (!isProjectLinkUrl(url)) return;
    void openInSystemBrowser(url).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt`Could not open page`,
        description: error instanceof Error ? error.message : gt`An error occurred.`,
      });
    });
  };
  /** One branch change or close at a time; the tasks are read again after it answers. */
  const changeTasks = (send: () => Promise<AtomCommandResult<unknown, unknown>>) => {
    if (branchInFlight.current) return;
    branchInFlight.current = true;
    setBranchError(null);
    setBranchChanging(true);
    // Started inside a promise, so even a throw before it returns resets the flags below.
    void Promise.resolve()
      .then(send)
      .then((outcome) => {
        if (outcome._tag === "Failure" && isAtomCommandInterrupted(outcome)) return;
        if (outcome._tag === "Failure") {
          const error = squashAtomCommandFailure(outcome);
          setBranchError(error instanceof Error ? error.message : gt`An error occurred.`);
        }
        tasks.refresh();
      })
      .catch(() => setBranchError(gt`An error occurred.`))
      .finally(() => {
        branchInFlight.current = false;
        setBranchChanging(false);
      });
  };
  const refreshPage = () => {
    setBranchError(null);
    result.refresh();
    t3File.refresh();
    beadsStatus.refresh();
    if (workView === "tasks") tasks.refresh();
  };
  const refreshDisabled = !connected || result.isPending || tasksBusy;
  const canOrganize =
    canOperate && connected && !organizingTopics && presented.data.threads.length > 0;
  /** Sets the sidebar's own project filter, so the sidebar shows it and can clear it. */
  const toggleThreadFilter = (projectGroupKey: string) => {
    useThreadSelectionStore.getState().clearSelection();
    useUiStateStore.setState(
      filtersThreads
        ? { sidebarProjectScopeKeys: [] }
        : {
            sidebarProjectScopeKeys: [projectGroupKey],
            sidebarExcludedEnvironmentIds: excludedEnvironmentIds.filter(
              (id) => id !== environmentId,
            ),
          },
    );
    document
      .querySelector('[data-slot="sidebar"][data-side="left"] [data-slot="scroll-area-viewport"]')
      ?.scrollTo({ top: 0 });
    if (filtersThreads) return;
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
  };
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {breadcrumb}
        {checkouts.length > 1 ? (
          <CheckoutSelect
            value={projectKey}
            checkouts={checkouts}
            onChange={(checkout) => openCheckout(checkout.environmentId, checkout.id)}
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {metaParts.join(" · ")}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {projectGroup && !projectGroup.archived ? (
            <SharedTooltipTrigger
              render={<span className="flex shrink-0" />}
              label={filtersThreads ? gt`Show all threads` : gt`Filter threads to this project`}
              side="bottom"
            >
              <Toggle
                size="sm"
                variant="ghost"
                pressed={filtersThreads}
                onPressedChange={() => toggleThreadFilter(projectGroup.projectKey)}
                aria-label={gt`Filter threads to this project`}
              >
                <ListFilterIcon aria-hidden />
              </Toggle>
            </SharedTooltipTrigger>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={labels.newThread}
            disabled={!connected}
            onClick={() => void handleNewThread(scopeProjectRef(environmentId, project.id))}
          >
            <SquarePenIcon aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={labels.refresh}
            disabled={refreshDisabled}
            onClick={refreshPage}
          >
            <RefreshCwIcon aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={labels.projectSettings}
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon aria-hidden />
          </Button>
        </div>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          <ProjectDashboardDom
            quiet
            environmentLabel={environmentLabel}
            data={presented.data}
            detailPending={presented.detailPending}
            marks={presented.marks}
            status={result.error ? null : status}
            error={result.error}
            locale={locale}
            labels={labels}
            onOpenAutomationHome={openAutomationHome}
            showUsage={showUsage}
            repo={{
              branch: vcs?.refName ?? null,
              aheadCount: vcs?.aheadCount,
              behindCount: vcs?.behindCount,
              dirtyFileCount: vcs?.hasWorkingTreeChanges
                ? (vcs.workingTree.fileCount ?? vcs.workingTree.files.length)
                : 0,
              worktreeCount,
            }}
            openPullRequests={projectOpenPullRequests(shells, environmentId, project.id)}
            tasksSummary={tasksSummary}
            scheduledTasks={scheduledTasks}
            standingThreads={
              supportsStandingThreads || standingThreads.length > 0 ? standingThreads : undefined
            }
            standingElsewhere={standingElsewhere}
            onOpenCheckout={(checkout) => openCheckout(checkout.environmentId, checkout.projectId)}
            sinceVisit={
              since
                ? {
                    finished: since.finished.length,
                    waiting: since.waiting.length,
                    updated: since.fresh.length,
                  }
                : null
            }
            onNewThread={() => void handleNewThread(scopeProjectRef(environmentId, project.id))}
            onOpenScheduledTask={(taskId) =>
              void navigate({
                to: "/settings/scheduled-tasks",
                search: { environmentId, taskId: ScheduledTaskId.make(taskId) },
              })
            }
            work={{
              view: workView,
              onView: setWorkView,
              labels: taskLabels,
              tasks: (
                <ProjectTasksDom
                  data={tasks.data}
                  pending={tasks.isPending || branchChanging}
                  error={branchError ?? tasks.error}
                  locale={locale}
                  labels={taskLabels}
                  canChange={canOperate && connected}
                  canRefresh={connected}
                  onRefresh={() => {
                    setBranchError(null);
                    tasks.refresh();
                  }}
                  onBranchAction={(request: BranchActionRequest) =>
                    changeTasks(() =>
                      branchAction({ environmentId, input: { projectId: project.id, ...request } }),
                    )
                  }
                  onCloseTask={(issueId) =>
                    changeTasks(() =>
                      ownerAction({
                        environmentId,
                        input: { projectId: project.id, issueId, action: "close" },
                      }),
                    )
                  }
                  onKeepTask={(issueId) =>
                    changeTasks(() =>
                      ownerAction({
                        environmentId,
                        input: { projectId: project.id, issueId, action: "keep" },
                      }),
                    )
                  }
                />
              ),
            }}
            links={t3File.file?.links}
            scripts={resolveProjectScripts(settings, project)}
            projectFileInvalid={t3File.status === "invalid"}
            onOpenLink={openLink}
            renderLink={(target, children, className) => (
              <Link
                className={className}
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: target.threadId }}
              >
                {children}
              </Link>
            )}
          />
        </WorkspacePageContainer>
      </div>
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{labels.projectSettings}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <label className="flex items-center justify-between gap-3 text-sm">
                <span>{labels.showUsage}</span>
                <Switch checked={showUsage} onCheckedChange={setShowUsage} />
              </label>
              <Button
                variant="outline"
                disabled={!canOrganize}
                onClick={() =>
                  void organizeTopics({ environmentId, input: { projectId: project.id } }).then(
                    () => result.refresh(),
                  )
                }
              >
                {organizingTopics ? labels.organizingTopics : labels.organizeTopics}
              </Button>
              <Button
                variant="outline"
                render={<Link to="/projects/$projectKey" params={{ projectKey: settingsKey }} />}
                onClick={() => setSettingsOpen(false)}
              >
                {labels.projectSettings}
              </Button>
              <ProjectOpenWaMcpSection environmentId={environmentId} projectId={project.id} />
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
