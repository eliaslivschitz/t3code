import { presentedProjectDashboard } from "@t3tools/client-runtime/state/project-board";
import { useQuietThreadShells } from "../../state/entities";
import { Link } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ProjectDashboardDom } from "@t3tools/project-dashboard-dom";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import { useOpenAutomationHome } from "./useOpenAutomationHome";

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
  const openAutomationHome = useOpenAutomationHome(
    environmentId,
    result.data?.androidRelease?.home ?? null,
  );
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const presented = presentedProjectDashboard(shells, environmentId, project.id, result.data);
  const labels = projectDashboardLabels(resolve);
  const status = connected ? null : gt`Disconnected`;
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
        refreshDisabled={!connected || result.isPending}
        onRefresh={result.refresh}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAutomationHome={openAutomationHome}
        showUsage={showUsage}
        onToggleUsage={() => setShowUsage(!showUsage)}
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
            <ProjectOpenWaMcpSection environmentId={environmentId} projectId={project.id} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
