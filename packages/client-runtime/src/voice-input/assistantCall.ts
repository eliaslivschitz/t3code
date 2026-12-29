import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { assistantInbox, isAssistantInbox } from "@t3tools/shared/assistantInbox";
import type { EnvironmentProject, EnvironmentThreadShell } from "../state/models.ts";
import { isScratchProject } from "../state/projects.ts";
import { createLiveTimers } from "./liveTimers.ts";
import { msg, type M } from "gt-i18n";
import { liveCaptionStatusText } from "./liveCaptions.ts";
import { searchLiveThreads } from "./liveControl.ts";
import type { LiveCallOptions } from "./geminiLive.ts";

type Target = Pick<EnvironmentThreadShell, "environmentId" | "id">;
type Project = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "archivedAt" | "devAssistantThreadId"
> & {
  readonly workspaceRoot?: string;
  readonly isScratch?: true;
};
type Thread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "projectId" | "title" | "archivedAt"
>;

export type AssistantSourceThread = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
};

export type ProjectAssistantContext = {
  readonly projectTitle: string;
  readonly sourceThread?: AssistantSourceThread | undefined;
};

export type AssistantIntent = "thread-search";

export type ProjectDevAssistantResolution<TThread extends Thread, TProject extends Project> =
  | { readonly kind: "global"; readonly thread: TThread | null }
  | { readonly kind: "project"; readonly project: TProject; readonly thread: TThread }
  | { readonly kind: "create-project"; readonly project: TProject };

function isGlobalAssistantProject(
  project: Project,
  projects: readonly Project[],
  scratchWorkspaceRoot?: string | null,
): boolean {
  if (
    project.workspaceRoot !== undefined &&
    isScratchProject(
      {
        workspaceRoot: project.workspaceRoot,
        ...(project.isScratch ? { isScratch: true as const } : {}),
      },
      scratchWorkspaceRoot,
    )
  ) {
    return true;
  }
  if (project.isScratch) return true;
  if (
    project.environmentId === assistantInbox.environmentId &&
    project.id === assistantInbox.projectId
  ) {
    return true;
  }
  if (
    !projects.some((candidate) => candidate.environmentId === assistantInbox.environmentId) &&
    project.title.trim().toLowerCase() === "assistant"
  ) {
    return true;
  }
  return false;
}

export function devAssistantThreadTitle(projectTitle: string, resolve: M): string {
  const trimmed = projectTitle.trim();
  return trimmed
    ? resolve(msg`Development Assistant · ${{ project: trimmed }}`)
    : resolve(msg("Development Assistant"));
}

export function resolveProjectDevAssistant<TThread extends Thread, TProject extends Project>(
  threads: readonly TThread[],
  projects: readonly TProject[],
  projectRef: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  scratchWorkspaceRoot?: string | null,
): ProjectDevAssistantResolution<TThread, TProject> {
  const project = projects.find(
    (candidate) =>
      candidate.environmentId === projectRef.environmentId &&
      candidate.id === projectRef.projectId &&
      !candidate.archivedAt,
  );
  if (!project || isGlobalAssistantProject(project, projects, scratchWorkspaceRoot)) {
    return { kind: "global", thread: resolveAssistantThread(threads, projects) };
  }
  const boundId = project.devAssistantThreadId ?? null;
  if (boundId !== null) {
    const thread = threads.find(
      (candidate) =>
        candidate.environmentId === project.environmentId &&
        candidate.projectId === project.id &&
        candidate.id === boundId &&
        !candidate.archivedAt,
    );
    if (thread) {
      return { kind: "project", project, thread };
    }
  }
  return { kind: "create-project", project };
}

export function projectDevAssistantCandidates<
  TThread extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "id" | "projectId" | "title" | "archivedAt" | "updatedAt" | "lineage"
  >,
>(
  threads: readonly TThread[],
  projectRef: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): readonly TThread[] {
  return threads
    .filter(
      (thread) =>
        thread.environmentId === projectRef.environmentId &&
        thread.projectId === projectRef.projectId &&
        !thread.archivedAt &&
        thread.lineage.relationshipToParent !== "subagent",
    )
    .slice()
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function formatProjectAssistantMessage(
  text: string,
  source: AssistantSourceThread | null | undefined,
  targetThreadId: ThreadId,
): string {
  if (!source || source.threadId === targetThreadId) return text;
  const href = `t3-thread://v2/${source.environmentId}/${source.threadId}`;
  if (text.includes(href)) return text;
  const title = source.threadTitle.trim().replaceAll("]", "\\]") || "Thread";
  const header = `[From thread: ${title}](${href})`;
  const body = text.trim();
  return body ? `${header}\n\n${body}` : header;
}

export function resolveAssistantThread<T extends Thread>(
  threads: readonly T[],
  projects: readonly Project[],
) {
  const home = projects.find(
    (p) => p.environmentId === assistantInbox.environmentId && p.id === assistantInbox.projectId,
  );
  if (home || projects.some((p) => p.environmentId === assistantInbox.environmentId)) {
    if (!home || home.archivedAt) return null;
    return (
      threads.find(
        (t) => t.environmentId === home.environmentId && isAssistantInbox(t) && !t.archivedAt,
      ) ?? null
    );
  }
  const candidates = projects.filter(
    (p) => !p.archivedAt && p.title.trim().toLowerCase() === "assistant",
  );
  const matches = threads.filter(
    (t) =>
      !t.archivedAt &&
      /^(?:T3 Assistant|אסיסטנט ראשי \p{Pd} נתב פקודות)$/iu.test(t.title.trim()) &&
      candidates.some((p) => p.id === t.projectId && p.environmentId === t.environmentId),
  );
  return matches.length === 1 ? matches[0]! : null;
}

function signal<T>() {
  const listeners = new Set<() => void>();
  let value: T | null = null;
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T | null) {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

type Workspace = {
  screen: string;
  threads: readonly (Thread &
    Pick<EnvironmentThreadShell, "settledAt" | "updatedAt"> & {
      readonly group?: EnvironmentThreadShell["group"] | undefined;
    })[];
  projects: readonly Project[];
};

const now = () => performance.now();
const timers = createLiveTimers(now);
type Request = Target & {
  expires: number;
  screen: string;
  read: () => Workspace;
  projectAssistant?: ProjectAssistantContext | undefined;
  intent?: AssistantIntent | undefined;
};
export const assistantRequest = signal<Request>();
export const assistantActivity = signal<{
  action: string;
  environmentId: string;
  threadId: string | undefined;
  messageId: string | undefined;
}>();

export function assistantHighlightsThread(thread: Target) {
  const activity = assistantActivity.get();
  return activity?.environmentId === thread.environmentId && activity.threadId === thread.id;
}

// Only confirmed identifiers are retained. Some tools return plain text or truncated JSON.
function threadReceipt(action: string, output: string | undefined) {
  if (
    !output ||
    !["t3_thread_launch", "t3_thread_send", "t3_thread_organize", "t3_thread_update"].includes(
      action,
    )
  )
    return;
  try {
    const data: unknown = JSON.parse(output);
    if (
      data &&
      typeof data === "object" &&
      "threadId" in data &&
      typeof data.threadId === "string"
    ) {
      return {
        threadId: data.threadId,
        environmentId:
          "environmentId" in data && typeof data.environmentId === "string"
            ? data.environmentId
            : undefined,
        messageId:
          "messageId" in data && typeof data.messageId === "string" ? data.messageId : undefined,
      };
    }
  } catch {
    return;
  }
}

export function assistantActionLabel(action: string, resolve: M) {
  if (action === "send_thread_message") return liveCaptionStatusText({ kind: "sent" }, resolve);
  if (action === "stop_thread") return liveCaptionStatusText({ kind: "stopped" }, resolve);
  return action.replace(/^t3_/u, "").replaceAll("_", " ").slice(0, 70);
}

// Navigation mounts the destination composer asynchronously. Never persist a microphone request.
export function requestAssistant(
  target: Target,
  read: () => Workspace,
  projectAssistant?: ProjectAssistantContext,
  intent?: AssistantIntent,
) {
  const request: Request = {
    environmentId: target.environmentId,
    id: target.id,
    expires: now() + 8000,
    screen: read().screen,
    read,
    ...(projectAssistant ? { projectAssistant } : {}),
    ...(intent ? { intent } : {}),
  };
  assistantRequest.set(request);
  timers.after(8000, () => {
    if (assistantRequest.get() === request) assistantRequest.set(null);
  });
}

export function takeAssistantRequest(
  request: Request,
  environmentId: string,
  options: LiveCallOptions,
) {
  if (
    assistantRequest.get() !== request ||
    request.environmentId !== environmentId ||
    request.id !== options.threadId ||
    !options.onSendMessage ||
    !options.uiActions
  )
    return null;
  assistantRequest.set(null);
  if (now() >= request.expires) return null;
  const ui = options.uiActions;
  const send = options.onSendMessage;
  const projectAssistant = request.projectAssistant;
  const openAssistantThread = options.onOpenAssistantThread;
  return {
    ...options,
    assistantScreen: request.screen,
    ...(projectAssistant ? { assistantProject: projectAssistant } : {}),
    ...(request.intent ? { assistantIntent: request.intent } : {}),
    onSendMessage: projectAssistant?.sourceThread
      ? (text: string) =>
          send(formatProjectAssistantMessage(text, projectAssistant.sourceThread, request.id))
      : send,
    uiActions: {
      list: () => [
        ...ui.list().filter((action) => action.id !== "search_threads"),
        {
          id: "read_workspace",
          description:
            // oxlint-disable-next-line t3code/no-untranslated-copy -- tool description for the live model
            "Read the current screen and recent active thread and project titles on this machine.",
        },
        {
          id: "search_threads",
          description:
            // oxlint-disable-next-line t3code/no-untranslated-copy -- tool description for the live model
            "Search threads by title, project, or group across connected machines without opening any; returns ids and titles. Leave value empty for recent threads.",
          value: "keywords from the thread title, project, or group, or empty for recent threads",
        },
        ...(openAssistantThread
          ? [
              {
                id: "open_assistant_thread",
                description:
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- tool description for the live model
                  "Open your own Assistant thread so the caller can continue the conversation there.",
              },
            ]
          : []),
      ],
      async run(id: string, value: string | undefined) {
        if (id === "open_assistant_thread" && openAssistantThread) {
          await openAssistantThread();
          // oxlint-disable-next-line t3code/no-untranslated-copy -- live model tool receipt
          return "Opened the Assistant thread.";
        }
        if (id === "search_threads") {
          const workspace = request.read();
          const found = searchLiveThreads(workspace.threads, workspace.projects, value ?? "", {
            excludeThreadId: request.id,
          });
          // oxlint-disable-next-line t3code/no-untranslated-copy -- live model tool receipt
          return found.length ? JSON.stringify(found) : "No visible thread matched those keywords.";
        }
        if (id !== "read_workspace") return ui.run(id, value);
        const workspace = request.read();
        const projects = new Map(
          workspace.projects
            .filter((p) => p.environmentId === environmentId && !p.archivedAt)
            .map((p) => [p.id, p.title]),
        );
        const threads = workspace.threads
          .filter(
            (t) =>
              t.environmentId === environmentId &&
              projects.has(t.projectId) &&
              !t.archivedAt &&
              !t.settledAt &&
              t.id !== request.id,
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 10)
          .map((t) => ({
            id: t.id,
            project: projects.get(t.projectId)?.slice(0, 80),
            thread: t.title.slice(0, 120),
          }));
        return JSON.stringify({ screen: workspace.screen, threads });
      },
    },
    visibleThread: options.visibleThread ?? [],
    onAssistantAction(action: string, messageId?: string, output?: string) {
      const receipt = threadReceipt(action, output);
      const activity = {
        action,
        environmentId: receipt?.environmentId ?? environmentId,
        threadId: receipt?.threadId ?? (messageId ? request.id : undefined),
        messageId: messageId ?? receipt?.messageId,
      };
      assistantActivity.set(activity);
      timers.after(4000, () => {
        if (assistantActivity.get() === activity) assistantActivity.set(null);
      });
    },
  };
}
