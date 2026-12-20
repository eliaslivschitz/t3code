import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { presentedProjectDashboard } from "@t3tools/client-runtime/state/project-board";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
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
import { RefreshCwIcon, SettingsIcon, SquarePenIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { vcsEnvironment } from "../../state/vcs";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { isElectron } from "../../env";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import { buildPhysicalToLogicalProjectKeyMap } from "../../sidebarProjectGrouping";
import { useOpenAutomationHome } from "./useOpenAutomationHome";
import {
  projectOpenPullRequests,
  projectWorktreeCount,
  readProjectVisitBaseline,
  recordProjectVisitNow,
} from "./projectPulseData";

const WorkViewSchema = Schema.Literals(PROJECT_WORK_VIEWS);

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
    label: "close a bead",
  });
  const openAutomationHome = useOpenAutomationHome(
    environmentId,
    result.data?.androidRelease?.home ?? null,
  );
  // The file read needs filesystem access, so a client without it gets no links.
  const t3File = useT3ProjectFileState(environmentId, project.workspaceRoot || null);
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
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
  const presented = presentedProjectDashboard(shells, environmentId, project.id, result.data);
  const labels = projectDashboardLabels(resolve);
  const logicalProjectKey =
    buildPhysicalToLogicalProjectKeyMap({
      projects,
      settings: projectGroupingSettings,
      primaryEnvironmentId,
    }).get(derivePhysicalProjectKey(project)) ??
    deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
  const counts = projectCountLabels(resolve);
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
    environmentLabel,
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
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {breadcrumb}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {metaParts.join(" · ")}
        </span>
        <div className="flex shrink-0 items-center gap-1">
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
            onOpenScheduledTask={() => void navigate({ to: "/settings/scheduled-tasks" })}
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
                render={
                  <Link to="/projects/$projectKey" params={{ projectKey: logicalProjectKey }} />
                }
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
