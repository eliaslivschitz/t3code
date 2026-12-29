import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  devAssistantThreadTitle,
  quickDictationFailure,
  resolveProjectDevAssistant,
  type AssistantSourceThread,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Option from "effect/Option";
import { mSource, msg } from "gt-react-native";

import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";

export type ResolvedMobileAssistantTarget = {
  readonly kind: "global" | "project";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly worktreePath: string | null;
  readonly lastError: string | null;
  readonly isActive: boolean;
};

const creatingByProjectKey = new Map<string, Promise<ResolvedMobileAssistantTarget>>();

export function mobileProjectScratchRoot(environmentId: EnvironmentId): string | null {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.scratchWorkspaceRoot ??
    null
  );
}

export function resolveMobileProjectDevAssistantModelSelection(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): ModelSelection | null {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId) ?? null;
  const project = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find(
      (candidate) =>
        candidate.environmentId === input.environmentId && candidate.id === input.projectId,
    );
  if (config) {
    const resolved = resolveProjectSettings(config.settings, input.projectId, project ?? undefined)
      .settings.defaultModelSelection;
    if (resolved) return resolved;
  }
  if (input.sourceThread) {
    const sourceShell = appAtomRegistry
      .get(environmentThreadShells.allThreadShellsAtom)
      .find(
        (candidate) =>
          candidate.environmentId === input.sourceThread!.environmentId &&
          candidate.id === input.sourceThread!.threadId,
      );
    if (sourceShell) return sourceShell.modelSelection;
  }
  const provider = config?.providers.find((entry) => entry.enabled && entry.models.length > 0);
  const model =
    provider?.models.find((entry) => entry.isDefault) ??
    provider?.models.find((entry) => !entry.isLegacy) ??
    provider?.models[0];
  return provider && model ? { instanceId: provider.instanceId, model: model.slug } : null;
}

function resolveMobileProjectDevAssistantRuntimeMode(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): RuntimeMode {
  if (input.sourceThread) {
    const sourceShell = appAtomRegistry
      .get(environmentThreadShells.allThreadShellsAtom)
      .find(
        (candidate) =>
          candidate.environmentId === input.sourceThread!.environmentId &&
          candidate.id === input.sourceThread!.threadId,
      );
    if (sourceShell) return sourceShell.runtimeMode;
  }
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId) ?? null;
  const project = appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find(
      (candidate) =>
        candidate.environmentId === input.environmentId && candidate.id === input.projectId,
    );
  return config
    ? resolveProjectSettings(config.settings, input.projectId, project ?? undefined).settings
        .defaultRuntimeMode
    : "full-access";
}

function isRuntimeActive(status: string | undefined): boolean {
  return (
    status !== undefined &&
    status !== "idle" &&
    status !== "completed" &&
    status !== "failed" &&
    status !== "cancelled" &&
    status !== "interrupted"
  );
}

export async function ensureMobileProjectDevAssistantThread(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly preferredThreadId?: ThreadId | undefined;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): Promise<ResolvedMobileAssistantTarget> {
  const key = `${input.environmentId}:${input.projectId}`;
  const inFlight = creatingByProjectKey.get(key);
  if (inFlight) return inFlight;

  const work = (async (): Promise<ResolvedMobileAssistantTarget> => {
    const threads = appAtomRegistry.get(environmentThreadShells.allThreadShellsAtom);
    const projects = appAtomRegistry.get(environmentProjects.projectsAtom);
    const resolution = resolveProjectDevAssistant(
      threads,
      projects,
      { environmentId: input.environmentId, projectId: input.projectId },
      mobileProjectScratchRoot(input.environmentId),
    );

    if (resolution.kind === "global") {
      const thread = resolution.thread;
      if (!thread) {
        throw quickDictationFailure(
          msg("The assistant thread is unavailable. Check your connection and try again."),
        );
      }
      return {
        kind: "global",
        environmentId: thread.environmentId,
        projectId: thread.projectId,
        projectTitle: thread.title,
        threadId: thread.id,
        title: thread.title,
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        worktreePath: thread.worktreePath,
        lastError: thread.runtime?.lastError ?? null,
        isActive: isRuntimeActive(thread.runtime?.status),
      };
    }

    if (resolution.kind === "project") {
      const { project, thread } = resolution;
      return {
        kind: "project",
        environmentId: thread.environmentId,
        projectId: thread.projectId,
        projectTitle: project.title,
        threadId: thread.id,
        title: thread.title,
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        worktreePath: thread.worktreePath,
        lastError: thread.runtime?.lastError ?? null,
        isActive: isRuntimeActive(thread.runtime?.status),
      };
    }

    const { project } = resolution;
    if (
      !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope) ||
      Option.isNone(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(project.environmentId)),
      )
    ) {
      throw quickDictationFailure(
        msg("Connect to the assistant server with permission to send messages."),
      );
    }

    const modelSelection = resolveMobileProjectDevAssistantModelSelection(input);
    if (!modelSelection) {
      throw quickDictationFailure(
        msg("No model is available for this project. Choose one in settings and try again."),
      );
    }
    const runtimeMode = resolveMobileProjectDevAssistantRuntimeMode(input);
    const interactionMode = DEFAULT_PROVIDER_INTERACTION_MODE;
    const threadId = input.preferredThreadId ?? ThreadId.make(uuidv4());
    const title = devAssistantThreadTitle(project.title, mSource);

    const created = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.create,
      {
        environmentId: project.environmentId,
        input: {
          commandId: CommandId.make(uuidv4()),
          threadId,
          projectId: project.id,
          title,
          modelSelection,
          runtimeMode,
          interactionMode,
          branch: null,
          worktreePath: null,
        },
      },
      { reportFailure: false },
    );
    if (created._tag === "Failure") throw squashAtomCommandFailure(created);

    const linked = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.update,
      {
        environmentId: project.environmentId,
        input: {
          commandId: CommandId.make(uuidv4()),
          projectId: project.id,
          devAssistantThreadId: threadId,
        },
      },
      { reportFailure: false },
    );
    if (linked._tag === "Failure") throw squashAtomCommandFailure(linked);

    return {
      kind: "project",
      environmentId: project.environmentId,
      projectId: project.id,
      projectTitle: project.title,
      threadId,
      title,
      modelSelection,
      runtimeMode,
      interactionMode,
      worktreePath: null,
      lastError: null,
      isActive: false,
    };
  })();

  creatingByProjectKey.set(key, work);
  try {
    return await work;
  } finally {
    if (creatingByProjectKey.get(key) === work) {
      creatingByProjectKey.delete(key);
    }
  }
}
