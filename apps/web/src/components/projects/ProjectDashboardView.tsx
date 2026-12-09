import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectLiveThreads } from "@t3tools/client-runtime/state/thread-inbox";
import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
} from "@t3tools/client-runtime/state/project-board";
import { useQuietThreadShells } from "../../state/entities";
import { Link } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  AuthWhatsAppReadScope,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { ProjectDashboardDom } from "@t3tools/project-dashboard-dom";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import {
  beginProjectVisit,
  newestSeenUpdatedAt,
  recordProjectVisit,
  type ProjectVisitStorage,
} from "@t3tools/shared/projectVisit";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useEnvironment } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ProjectOpenWaMcpSection } from "./ProjectOpenWaMcpSection";
import { ProjectPreview, ThreadPreviewLookup } from "./ProjectPreview";

function webVisitStorage(area: "local" | "session"): ProjectVisitStorage {
  const store = area === "local" ? window.localStorage : window.sessionStorage;
  return {
    getItem: (key) => store.getItem(key),
    setItem: (key, value) => {
      store.setItem(key, value);
    },
  };
}

function recordWebVisit(projectKey: string, seenAt: string | null) {
  try {
    recordProjectVisit(webVisitStorage("local"), projectKey, seenAt, Date.now());
  } catch {
    // Leave the previous stamp when storage is blocked.
  }
}

/** The baseline this visit compares against, chosen once when the dashboard mounts. */
function useProjectVisitBaseline(projectKey: string) {
  const [lastVisitedAt] = useState(() => {
    try {
      return beginProjectVisit(
        webVisitStorage("local"),
        webVisitStorage("session"),
        projectKey,
        Date.now(),
      );
    } catch {
      return null;
    }
  });
  return lastVisitedAt;
}

/**
 * Records what the reader saw. `seen` is null until a live load settles; the first settled
 * stamp is stored at once so a closed tab keeps it, and every hide or leave stores the newest
 * one. A component, not a hook, so the dashboard calls no hook after its derivations.
 */
function ProjectVisitRecorder({
  projectKey,
  seen,
}: {
  projectKey: string;
  seen: readonly { readonly updatedAt: string }[] | null;
}) {
  const latest = useRef<string | null>(null);
  const seenAt = seen ? newestSeenUpdatedAt(seen.map((thread) => thread.updatedAt)) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest settled stamp for the leave listeners; the first one is stored right away
  useEffect(() => {
    if (seenAt === null) return;
    const first = latest.current === null;
    latest.current = seenAt;
    if (first) recordWebVisit(projectKey, seenAt);
  }, [projectKey, seenAt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the visit when the page hides or unmounts
  useEffect(() => {
    const persist = () => recordWebVisit(projectKey, latest.current);
    const onHide = () => {
      if (document.visibilityState === "hidden") persist();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", persist);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [projectKey]);
  return null;
}

export function ProjectDashboardView({
  project,
  environmentLabel,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
}) {
  const gt = useGT();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const projectKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
  const lastVisitedAt = useProjectVisitBaseline(projectKey);
  const shells = useQuietThreadShells();
  const resolve = useMessages();
  const locale = useLocale();
  const { environmentId } = project;
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const canReadWhatsApp = useEnvironmentScope(environmentId, AuthWhatsAppReadScope);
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
  const account = useEnvironmentQuery(
    connected && canReadWhatsApp
      ? serverEnvironment.whatsappAccount({ environmentId, input: {} })
      : null,
    resolve,
  );
  const chats = useEnvironmentQuery(
    account.data
      ? serverEnvironment.whatsappChats({
          environmentId,
          input: {
            sessionId: account.data.sessionId,
            phone: account.data.phone,
            offset: 0,
            search: project.title.slice(0, 200),
          },
        })
      : null,
    resolve,
  );
  const scheduled = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    resolve,
  );
  const canEditTopics =
    useEnvironmentScope(environmentId, AuthOrchestrationOperateScope) && connected;
  const organizingTopics = useAtomValue(
    projectEnvironment.organizingTopics({ environmentId, projectId: project.id }),
  );
  const organizeTopics = useOrchestrationCommand(projectEnvironment.organizeTopics);
  const setThreadTopic = useOrchestrationCommand(projectEnvironment.setThreadTopic);
  const renameTopic = useOrchestrationCommand(projectEnvironment.renameTopic);
  // Every hook runs above this line: React Compiler caches a derivation only when no hook
  // call separates it from its later uses (docs/internals/10_web-ui.md).
  const presented = presentedProjectDashboard(shells, environmentId, project.id, result.data);
  const liveSettled = connected && result.isSuccess && !result.isPending;
  const client = matchProjectWhatsAppChat(project.title, chats.data ?? []);
  const showWhatsApp = Boolean(connected && canReadWhatsApp && account.data);
  const labels = projectDashboardLabels(resolve);
  const status = connected ? null : gt`Disconnected`;
  const tasks = scheduled.data?.tasks.filter((task) => task.projectId === project.id) ?? [];
  // A topic change rewrites thread tags; read the dashboard again so no row keeps its old topic.
  const refreshAfter = (pending: Promise<unknown>) => void pending.then(result.refresh);
  return (
    <>
      <ProjectVisitRecorder
        projectKey={projectKey}
        seen={liveSettled ? presented.data.threads : null}
      />
      <ProjectDashboardDom
        title={project.title}
        workspaceRoot={project.workspaceRoot}
        environmentLabel={environmentLabel}
        data={presented.data}
        detailPending={connected && !result.error && presented.detailPending}
        marks={presented.marks}
        client={client}
        showWhatsApp={showWhatsApp}
        liveThreads={connected ? projectLiveThreads(shells, environmentId, project.id) : []}
        tasks={tasks}
        taskStatus={scheduled.error}
        status={result.error ? null : status}
        error={result.error}
        locale={locale}
        labels={labels}
        refreshDisabled={!connected || result.isPending}
        lastVisitedAt={lastVisitedAt}
        {...(canEditTopics
          ? {
              organizingTopics,
              onOrganizeTopics: () =>
                refreshAfter(organizeTopics({ environmentId, input: { projectId: project.id } })),
              onMoveThread: (threadId: string, topic: string | null) =>
                refreshAfter(
                  setThreadTopic({
                    environmentId,
                    input: { threadId: ThreadId.make(threadId), topic },
                  }),
                ),
              onRenameTopic: (from: string, to: string) =>
                refreshAfter(
                  renameTopic({ environmentId, input: { projectId: project.id, from, to } }),
                ),
            }
          : {})}
        searchHotkey
        onRefresh={result.refresh}
        onOpenSettings={() => setSettingsOpen(true)}
        icon={<ProjectFavicon project={project} className="mt-1 size-8" />}
        preview={<ProjectPreview environmentId={environmentId} threads={presented.data.threads} />}
        renderThreadPreview={(threadId) => (
          <ThreadPreviewLookup threadRef={{ environmentId, threadId: ThreadId.make(threadId) }} />
        )}
        renderLink={(target, children, className) => {
          switch (target.kind) {
            case "thread":
              return (
                <Link
                  className={className}
                  to="/$environmentId/$threadId"
                  params={{ environmentId, threadId: target.threadId }}
                >
                  {children}
                </Link>
              );
            case "whatsapp":
              return (
                <Link className={className} to="/whatsapp">
                  {children}
                </Link>
              );
            case "archive":
              return (
                <Link
                  className={className}
                  to="/settings/archived"
                  search={{ machine: environmentId }}
                >
                  {children}
                </Link>
              );
            case "task":
              return (
                <Link
                  className={className}
                  to="/settings/scheduled-tasks"
                  search={{
                    environmentId,
                    machine: environmentId,
                    taskId: ScheduledTaskId.make(target.taskId),
                  }}
                >
                  {children}
                </Link>
              );
          }
        }}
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
