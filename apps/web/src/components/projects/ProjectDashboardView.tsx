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
import { Link } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  PROJECT_WORK_VIEWS,
  ProjectDashboardDom,
  ProjectTasksDom,
  type BranchActionRequest,
} from "@t3tools/project-dashboard-dom";
import { isProjectLinkUrl, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { projectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { useRef, useState } from "react";
import * as Schema from "effect/Schema";
import { useOpenInSystemBrowser } from "../../browser/useOpenInSystemBrowser";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useT3ProjectFileState } from "../../hooks/useT3ProjectFileScripts";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import { buildPhysicalToLogicalProjectKeyMap } from "../../sidebarProjectGrouping";
import { useOpenAutomationHome } from "./useOpenAutomationHome";

const WorkViewSchema = Schema.Literals(PROJECT_WORK_VIEWS);

export function ProjectDashboardView({
  project,
  environmentLabel,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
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
  const settings = useEnvironmentSettings(environmentId);
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  // Links open on the viewer's device, so a localhost link is never read as the environment's.
  const openInSystemBrowser = useOpenInSystemBrowser(null);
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
  const taskLabels = projectTaskLabels(resolve);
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
  return (
    <>
      <ProjectDashboardDom
        title={project.title}
        environmentLabel={environmentLabel}
        data={presented.data}
        detailPending={presented.detailPending}
        marks={presented.marks}
        status={result.error ? null : status}
        error={result.error}
        locale={locale}
        labels={labels}
        refreshDisabled={!connected || result.isPending || tasksBusy}
        onRefresh={() => {
          setBranchError(null);
          result.refresh();
          t3File.refresh();
          if (workView === "tasks") tasks.refresh();
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAutomationHome={openAutomationHome}
        showUsage={showUsage}
        onToggleUsage={() => setShowUsage(!showUsage)}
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
        icon={<ProjectFavicon project={project} className="mt-1 size-8" />}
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
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{labels.projectSettings}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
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
