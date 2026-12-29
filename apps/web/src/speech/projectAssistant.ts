import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getMessages, msg } from "gt-react";

import { newThreadId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects, readThreadShell, readThreadShells } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { DEFAULT_RUNTIME_MODE } from "../types";

export type ResolvedWebAssistantTarget = {
  readonly kind: "global" | "project";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly isActive: boolean;
};

const creatingByProjectKey = new Map<string, Promise<ResolvedWebAssistantTarget>>();

export function resolveProjectDevAssistantModelSelection(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): ModelSelection | null {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId) ?? null;
  const project = readProject({ environmentId: input.environmentId, projectId: input.projectId });
  if (config) {
    const resolved = resolveProjectSettings(config.settings, input.projectId, project ?? undefined)
      .settings.defaultModelSelection;
    if (resolved) return resolved;
  }
  if (input.sourceThread) {
    const sourceShell = readThreadShell(
      scopeThreadRef(input.sourceThread.environmentId, input.sourceThread.threadId),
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

function resolveProjectDevAssistantDraftRuntimeMode(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): RuntimeMode {
  if (input.sourceThread) {
    const sourceShell = readThreadShell(
      scopeThreadRef(input.sourceThread.environmentId, input.sourceThread.threadId),
    );
    if (sourceShell) return sourceShell.runtimeMode;
  }
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId) ?? null;
  const project = readProject({ environmentId: input.environmentId, projectId: input.projectId });
  return config
    ? resolveProjectSettings(config.settings, input.projectId, project ?? undefined).settings
        .defaultRuntimeMode
    : DEFAULT_RUNTIME_MODE;
}

export function projectScratchRoot(environmentId: EnvironmentId): string | null {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.scratchWorkspaceRoot ??
    null
  );
}

/**
 * Resolves the target thread for an assistant action from a project thread.
 * Creates and binds a continuous Development Assistant thread on the project on first use.
 */
export async function ensureProjectDevAssistantThread(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly preferredThreadId?: ThreadId | undefined;
  readonly sourceThread?: AssistantSourceThread | undefined;
}): Promise<ResolvedWebAssistantTarget> {
  const key = `${input.environmentId}:${input.projectId}`;
  const inFlight = creatingByProjectKey.get(key);
  if (inFlight) return inFlight;

  const work = (async (): Promise<ResolvedWebAssistantTarget> => {
    const threads = readThreadShells();
    const projects = readProjects();
    const resolution = resolveProjectDevAssistant(
      threads,
      projects,
      { environmentId: input.environmentId, projectId: input.projectId },
      projectScratchRoot(input.environmentId),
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
        isActive:
          thread.runtime !== null &&
          thread.runtime.status !== "idle" &&
          thread.runtime.status !== "completed" &&
          thread.runtime.status !== "failed" &&
          thread.runtime.status !== "cancelled" &&
          thread.runtime.status !== "interrupted",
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
        isActive:
          thread.runtime !== null &&
          thread.runtime.status !== "idle" &&
          thread.runtime.status !== "completed" &&
          thread.runtime.status !== "failed" &&
          thread.runtime.status !== "cancelled" &&
          thread.runtime.status !== "interrupted",
      };
    }

    const { project } = resolution;
    if (
      !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope) ||
      !readPreparedConnection(project.environmentId)
    ) {
      throw quickDictationFailure(
        msg("Connect to the assistant server with permission to send messages."),
      );
    }

    const modelSelection = resolveProjectDevAssistantModelSelection(input);
    if (!modelSelection) {
      throw quickDictationFailure(
        msg("No model is available for this project. Choose one in settings and try again."),
      );
    }
    const runtimeMode = resolveProjectDevAssistantDraftRuntimeMode(input);
    const interactionMode = DEFAULT_PROVIDER_INTERACTION_MODE;
    const threadId = input.preferredThreadId ?? newThreadId();
    const title = devAssistantThreadTitle(project.title, await getMessages());

    const created = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.create,
      {
        environmentId: project.environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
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
          commandId: CommandId.make(randomUUID()),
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
