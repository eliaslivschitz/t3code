import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { useAtomValue } from "@effect/atom-react";
import { machineStandingThreads } from "@t3tools/client-runtime/state/project-board";
import { environmentWorkingThreads } from "@t3tools/client-runtime/state/thread-inbox";
import { AuthDiagnosticsReadScope } from "@t3tools/contracts/auth";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentMachine, useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { ThreadDetailsMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { MachineProcesses } from "./ProjectsFleetStrip";

/** One host machine in full: status, load, processes and the threads running on it. */
export function MachineDetail({ environmentId }: { readonly environmentId: string }) {
  const gt = useGT();
  const resolve = useMessages();
  const { environments, isReady } = useEnvironments();
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const threads = useQuietThreadShells();
  const kind = useEnvironmentMachine(environment?.environmentId ?? null);
  const canReadProcesses = useEnvironmentScope(
    environment?.environmentId ?? null,
    AuthDiagnosticsReadScope,
  );
  const connected = environment?.connection.phase === "connected";
  const running = connected ? environmentWorkingThreads(threads, environment.environmentId) : [];
  // Another server may hold these, so they show while this machine is offline too.
  const operations = machineStandingThreads(
    useAtomValue(environmentThreadShells.standingThreadsAtom),
    environmentId,
  );
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <WorkspaceBreadcrumb ariaLabel={gt`Projects`}>
          <WorkspaceBreadcrumbItem>
            <Link
              to="/projects"
              className="rounded-sm hover:text-foreground focus-visible:outline-2"
            >{gt`Projects`}</Link>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current>
            <span dir="auto" className="truncate">
              {environment?.label ?? gt`Machine`}
            </span>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          {!environment ? (
            <p role="status" className="text-sm text-muted-foreground">
              {isReady ? gt`This machine is unavailable.` : gt`Loading…`}
            </p>
          ) : (
            <div className="flex max-w-2xl flex-col gap-4">
              <div className="flex items-center gap-2 text-sm">
                <ConnectionStatusDot
                  dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                />
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={kind}
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <h1 dir="auto" className="min-w-0 flex-1 truncate font-medium">
                  {environment.label}
                </h1>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {connected
                    ? gt`Connected`
                    : connectionStatusTitle(environment.connection, resolve)}
                </span>
              </div>
              {connected ? (
                <div className="rounded-xl border bg-card">
                  <ThreadDetailsMachineLoad environmentId={environment.environmentId} />
                </div>
              ) : null}
              {operations.length > 0 ? (
                <section aria-label={gt`Operations`} className="rounded-xl border bg-card">
                  <h2 className="px-4.5 pt-2.5 text-sm font-medium">{gt`Operations`}</h2>
                  <ul className="flex flex-col py-1">
                    {operations.map((thread) => (
                      <li key={`${thread.environmentId}:${thread.id}`}>
                        <Link
                          to="/$environmentId/$threadId"
                          params={{ environmentId: thread.environmentId, threadId: thread.id }}
                          dir="auto"
                          className="block truncate px-4.5 py-1.5 text-sm hover:bg-accent/40 focus-visible:outline-2"
                        >
                          {thread.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              <section aria-label={gt`Running threads`} className="rounded-xl border bg-card">
                <h2 className="px-4.5 pt-2.5 text-sm font-medium">{gt`Running threads`}</h2>
                {running.length === 0 ? (
                  <p className="px-4.5 pt-1 pb-3 text-xs text-muted-foreground">
                    {connected
                      ? gt`No threads running.`
                      : gt`Not connected, so running threads are unknown.`}
                  </p>
                ) : (
                  <ul className="flex flex-col py-1">
                    {running.map((thread) => (
                      <li key={thread.id}>
                        <Link
                          to="/$environmentId/$threadId"
                          params={{ environmentId: thread.environmentId, threadId: thread.id }}
                          dir="auto"
                          className="block truncate px-4.5 py-1.5 text-sm hover:bg-accent/40 focus-visible:outline-2"
                        >
                          {thread.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {connected && canReadProcesses ? (
                <section
                  aria-label={gt`T3 Code processes`}
                  className="rounded-xl border bg-card pt-2.5"
                >
                  <div className="flex items-center justify-between gap-2 px-4.5 pb-1">
                    <h2 className="text-sm font-medium">{gt`T3 Code processes`}</h2>
                    <Button
                      size="xs"
                      variant="ghost"
                      render={
                        <Link
                          to="/settings/diagnostics"
                          search={{ machine: environment.environmentId }}
                        />
                      }
                    >
                      {gt`Diagnostics`}
                    </Button>
                  </div>
                  <MachineProcesses environmentId={environment.environmentId} />
                </section>
              ) : null}
            </div>
          )}
        </WorkspacePageContainer>
      </div>
    </>
  );
}
