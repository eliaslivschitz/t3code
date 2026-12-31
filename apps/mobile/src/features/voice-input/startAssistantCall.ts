import {
  assistantCallOptions,
  assistantRequest,
  liveCallFailureText,
  liveProviderNames,
  requestAssistant,
  takeAssistantRequest,
  type AssistantIntent,
  type AssistantSourceThread,
  type LiveCallOptions,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { missingWorkspacePath } from "@t3tools/contracts/orchestrationV2";
import { assistantInbox } from "@t3tools/shared/assistantInbox";
import * as Option from "effect/Option";
import { msg, type M } from "gt-react-native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { mobileAssistantPipelines, openMobileAssistantInput } from "./assistantPipeline";
import { liveCallSession, type GeminiLiveSnapshot } from "./geminiLiveMobileSession";
import { liteAssistantBook, mobileLiveNotebook } from "./geminiLiveNotebook";

type AssistantCallTarget = {
  readonly kind: "global" | "project";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly worktreePath: string | null;
  readonly lastError: string | null;
};

export type AssistantCallProblem = "disconnected" | "workspace" | "unavailable" | "pipeline";

export function assistantCallProblemText(problem: AssistantCallProblem, m: M): string {
  switch (problem) {
    case "disconnected":
      return m(msg("Connect to the assistant server with permission to send messages."));
    case "workspace":
      return m(msg("Check the assistant workspace before starting a call."));
    case "unavailable":
      return m(msg("The assistant thread is unavailable. Check your connection and try again."));
    case "pipeline":
      return liveCallFailureText(
        "pipeline",
        { provider: mobileLiveNotebook().provider(), machine: "" },
        m,
      );
  }
}

/** Starts the assistant's call, for its button in T3 and for its window over other apps. */
export function startAssistantCall(input: {
  readonly target: AssistantCallTarget;
  readonly tools: LiveCallOptions;
  readonly screen: () => string;
  readonly open: () => void;
  readonly presentation?: GeminiLiveSnapshot["presentation"];
  readonly lite?: boolean;
  readonly sourceThread?: AssistantSourceThread | undefined;
  readonly intent?: AssistantIntent | undefined;
  readonly m: M;
}): AssistantCallProblem | null {
  const { target, open, m } = input;
  const { environmentId, threadId } = target;
  if (
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
    Option.isNone(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
    )
  )
    return "disconnected";
  const project = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find((p) => p.id === target.projectId && p.environmentId === environmentId);
  const cwd = target.worktreePath ?? project?.workspaceRoot;
  if (cwd && missingWorkspacePath(target.lastError) === cwd) return "workspace";
  requestAssistant(
    { environmentId, id: threadId },
    () => ({
      screen: input.screen(),
      projects: appAtomRegistry.get(environmentProjects.projectsAtom),
      threads: appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
    }),
    target.kind === "project"
      ? { projectTitle: target.projectTitle, sourceThread: input.sourceThread }
      : undefined,
    input.intent,
  );
  const request = assistantRequest.get();
  const options =
    request &&
    takeAssistantRequest(request, environmentId, {
      ...input.tools,
      thread: target.title,
      threadId,
      onOpenAssistantThread: open,
    });
  if (!options) return "unavailable";
  const book = input.lite
    ? liteAssistantBook
    : mobileLiveNotebook(
        environmentId === assistantInbox.environmentId &&
          threadId === assistantInbox.threadId &&
          target.projectId === assistantInbox.projectId &&
          target.kind !== "project",
      );
  let selected;
  try {
    selected = assistantCallOptions(
      options,
      book,
      mobileAssistantPipelines,
      openMobileAssistantInput,
    );
  } catch {
    return "pipeline";
  }
  const name = liveProviderNames[selected.provider];
  const title = target.kind === "project" ? target.projectTitle : m(msg("T3 Assistant"));
  void liveCallSession().start(
    {
      key: scopedThreadKey(environmentId, threadId),
      assistant: true,
      title,
      environmentId,
      open,
      ...(input.presentation && { presentation: input.presentation }),
    },
    { ...selected, onRecord: book.saveCall },
    { title: m(msg`${{ name }} call`), text: title, hangUp: m(msg("Hang up")) },
  );
  return null;
}
