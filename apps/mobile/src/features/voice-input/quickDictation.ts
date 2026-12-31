import {
  createQuickDictation,
  formatProjectAssistantMessage,
  quickDictationFailure,
  resolveAssistantThread,
  resolveProjectDevAssistant,
  voiceInputBlocksSubmission,
  type QuickDictation,
  type QuickDictationDelivery,
} from "@t3tools/client-runtime/voice-input";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  QUICK_DICTATION_SOURCE_TAG,
  quickDictationRequestSnippet,
} from "@t3tools/contracts/threadTags";
import Constants from "expo-constants";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { StackActions } from "@react-navigation/native";
import { mSource, msg } from "gt-react-native";

import {
  buildModelOptions,
  describeUnavailableModelSelection,
  findSelectedModel,
  isModelSelectionUnavailable,
  resolveThreadModelSelection,
  serverConfigForCwd,
  type ModelOption,
} from "../../lib/modelOptions";
import { rootNavigationRef, whenRootNavigationReady } from "../../lib/rootNavigation";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { readNewThreadProject } from "../../state/new-thread-project";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  environmentSession,
  readEnvironmentScope,
  readEnvironmentScopeDenied,
} from "../../state/session";
import { enqueueThreadOutboxMessage } from "../../state/thread-outbox";
import { environmentThreadShells } from "../../state/threads";
import {
  captureComposerDraftInsertion,
  clearComposerDraft,
  composerDraftsAtom,
  createNewTaskDraft,
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  readComposerDraftReset,
  rememberComposerDraftSelection,
  scheduleUnusedComposerAttachmentCleanup,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import type { useNewTaskFlow } from "../threads/new-task-flow-provider";
import { openThreadAction } from "../threads/thread-inspector-navigation";
import { liveCallSession } from "./geminiLiveMobileSession";
import {
  ensureMobileProjectDevAssistantThread,
  mobileProjectScratchRoot,
  resolveMobileProjectDevAssistantModelSelection,
} from "./projectAssistant";
import { attachVoiceRecording } from "./rawAudio";
import { beforeDeliverQuickDictation, clearQuickDictationMagic } from "./quickDictationMagic";
import { hasEnvironmentVoiceCapture } from "./voiceDestination";
import {
  liveAvailableAtom,
  rawAudioChoiceAtom,
  voiceInputAtom,
  voiceInputAvailableAtom,
} from "./VoiceInputProvider";
import { createVoiceInputTarget, type VoiceInputTarget } from "./voiceInputSession";

const FLOW_TIMEOUT_MS = 10_000;
/** Holds one recording for the assistant apart from what its composer already contains. */
const ASSISTANT_DRAFT = /^(.+):quick:[^:]+$/u;

type NewTaskFlow = ReturnType<typeof useNewTaskFlow>;

let flow: { readonly draftKey: string; readonly value: NewTaskFlow } | null = null;
const flowListeners = new Set<() => void>();

const MODEL_SKIP_WORDS = new Set([
  "claude",
  "gpt",
  "gemini",
  "muse",
  "grok",
  "anthropic",
  "openai",
  "google",
  "augment",
  "codex",
]);
const MODEL_VARIANT_WORDS = new Set([
  "pro",
  "flash",
  "mini",
  "max",
  "lite",
  "nano",
  "ultra",
  "plus",
  "fast",
  "turbo",
  "preview",
  "latest",
  "thinking",
  "reasoning",
  "medium",
  "high",
  "low",
]);
const MODEL_VERSION_WORD = /^v?\d+(?:\.\d+)*[a-z]?$/i;

/** Reduces a model label or slug to one scannable word (e.g. "Astra", "Fable", "Opus"), or the cleaned name when no word uniquely identifies it. */
export function singleWordModelName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^[A-Z][\w.&\- ]{0,24}: (?=\S)/, "")
    .replace(/^.*\//, "")
    .replace(/\(.*?\)/g, " ")
    .trim();
  if (!cleaned) return null;
  const words = cleaned.split(/[\s\-_/]+/).filter((word) => word.length > 0);
  if (words.length === 0) return null;
  const hasFamilyOrVersion = words.some(
    (word) => MODEL_VERSION_WORD.test(word) || MODEL_SKIP_WORDS.has(word.toLowerCase()),
  );
  if (!hasFamilyOrVersion && words.length > 1) return cleaned;
  const meaningful = words.find(
    (word) =>
      !MODEL_VERSION_WORD.test(word) &&
      !MODEL_SKIP_WORDS.has(word.toLowerCase()) &&
      !MODEL_VARIANT_WORDS.has(word.toLowerCase()),
  );
  if (!meaningful) return cleaned;
  return meaningful === meaningful.toLowerCase()
    ? meaningful.charAt(0).toUpperCase() + meaningful.slice(1)
    : meaningful;
}

function modelWordForSelection(
  config: ServerConfig | null,
  selection: ModelSelection | null,
): string | null {
  if (!selection) return null;
  const provider = config?.providers.find((entry) => entry.instanceId === selection.instanceId);
  const model = findSelectedModel(provider, selection.model);
  const shortName =
    model && provider
      ? resolveModelShortName(model, isProviderDriverKind(provider.driver) ? provider.driver : null)
      : undefined;
  return singleWordModelName(shortName ?? model?.name ?? selection.model);
}

export function readQuickDictationModelLabel(
  delivery: QuickDictationDelivery | null,
): string | null {
  if (!delivery) return null;
  if (delivery.kind === "new-thread") {
    if (flow?.draftKey !== delivery.ownerKey) return null;
    const selection = flow.value.selectedModel;
    const config = serverConfigForCwd(
      appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId) ?? null,
      flow.value.workspaceCwd,
    );
    return modelWordForSelection(config, selection);
  }
  const project = findProject(delivery);
  if (delivery.projectAssistant) {
    const thread = appAtomRegistry
      .get(environmentThreadShells.allThreadShellsAtom)
      .find(
        (candidate) =>
          candidate.environmentId === delivery.environmentId &&
          candidate.id === delivery.threadId &&
          !candidate.archivedAt,
      );
    const config = serverConfigForCwd(
      appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId) ?? null,
      thread?.worktreePath ?? project?.workspaceRoot ?? null,
    );
    const selection = thread
      ? resolveThreadModelSelection(config, thread)
      : resolveMobileProjectDevAssistantModelSelection({
          environmentId: delivery.environmentId,
          projectId: delivery.projectId,
          sourceThread: delivery.sourceThread,
        });
    return modelWordForSelection(config, selection);
  }
  const thread = readAssistantThread();
  if (!thread || thread.id !== delivery.threadId) return null;
  const config = serverConfigForCwd(
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId) ?? null,
    thread.worktreePath ?? project?.workspaceRoot ?? null,
  );
  return modelWordForSelection(config, resolveThreadModelSelection(config, thread));
}

export function subscribeQuickDictationModelLabel(listener: () => void): () => void {
  flowListeners.add(listener);
  const stops = [
    appAtomRegistry.subscribe(environmentServerConfigsAtom, listener),
    appAtomRegistry.subscribe(environmentThreadShells.allThreadShellsAtom, listener),
    appAtomRegistry.subscribe(environmentProjects.projectsAtom, listener),
  ];
  return () => {
    flowListeners.delete(listener);
    for (const stop of stops) stop();
  };
}

/** The headless new-thread flow reports here, so a send resolves exactly what the composer would. */
export function publishQuickDictationFlow(draftKey: string, value: NewTaskFlow | null) {
  if (value === null && flow?.draftKey !== draftKey) return;
  flow = value && { draftKey, value };
  for (const listener of flowListeners) listener();
}

function readyFlow(delivery: QuickDictationDelivery): NewTaskFlow | null {
  if (flow?.draftKey !== delivery.ownerKey) return null;
  const { value } = flow;
  return value.selectedProject?.id === delivery.projectId &&
    value.selectedProject.environmentId === delivery.environmentId &&
    value.draftKey === delivery.ownerKey &&
    value.selectedModel !== null &&
    (value.workspaceMode !== "worktree" ||
      (value.isGitRepoKnown && (!value.isGitRepo || value.selectedBranchName !== null)))
    ? value
    : null;
}

function waitForFlow(delivery: QuickDictationDelivery): Promise<NewTaskFlow> {
  const ready = readyFlow(delivery);
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      flowListeners.delete(check);
    };
    const check = () => {
      const value = readyFlow(delivery);
      if (!value) return;
      finish();
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish();
      reject(
        quickDictationFailure(
          msg`${{ project: delivery.projectTitle }} is not ready for a new thread. Check its connection and try again.`,
        ),
      );
    }, FLOW_TIMEOUT_MS);
    flowListeners.add(check);
  });
}

const findProject = (ref: { readonly environmentId: string; readonly projectId: string }) =>
  appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .find((project) => project.environmentId === ref.environmentId && project.id === ref.projectId);

const readAssistantThread = () =>
  resolveAssistantThread(
    appAtomRegistry.get(environmentThreadShells.allThreadShellsAtom),
    appAtomRegistry.get(environmentProjects.projectsAtom),
  );

type SendTarget = {
  readonly config: ServerConfig | null;
  readonly modelSelection: ModelSelection;
  readonly modelOptions: ReadonlyArray<ModelOption>;
  readonly projectId: ProjectId;
};

function assistantTarget(delivery: QuickDictationDelivery) {
  if (delivery.projectAssistant) {
    const project = findProject(delivery);
    const thread = appAtomRegistry
      .get(environmentThreadShells.allThreadShellsAtom)
      .find(
        (candidate) =>
          candidate.environmentId === delivery.environmentId &&
          candidate.id === delivery.threadId &&
          !candidate.archivedAt,
      );
    const config = serverConfigForCwd(
      appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId) ?? null,
      thread?.worktreePath ?? project?.workspaceRoot ?? null,
    );
    const modelSelection = thread
      ? resolveThreadModelSelection(config, thread)
      : resolveMobileProjectDevAssistantModelSelection({
          environmentId: delivery.environmentId,
          projectId: delivery.projectId,
          sourceThread: delivery.sourceThread,
        });
    if (!modelSelection) {
      throw quickDictationFailure(
        msg("No model is available for this project. Choose one in settings and try again."),
      );
    }
    const target: SendTarget = {
      config,
      modelSelection,
      modelOptions: buildModelOptions(config, modelSelection, undefined, delivery.projectId),
      projectId: delivery.projectId,
    };
    return { thread: thread ?? null, target };
  }
  const thread = readAssistantThread();
  // An archived or replaced inbox must not receive words that were meant for the old one.
  if (!thread || thread.id !== delivery.threadId)
    throw quickDictationFailure(
      msg("The assistant thread is unavailable. Check your connection and try again."),
    );
  const config = serverConfigForCwd(
    appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId) ?? null,
    thread.worktreePath ?? findProject(delivery)?.workspaceRoot ?? null,
  );
  const modelSelection = resolveThreadModelSelection(config, thread);
  const target: SendTarget = {
    config,
    modelSelection,
    modelOptions: buildModelOptions(config, modelSelection, undefined, thread.projectId),
    projectId: thread.projectId,
  };
  return { thread, target };
}

function newThreadTarget(delivery: QuickDictationDelivery, value: NewTaskFlow): SendTarget {
  return {
    config: serverConfigForCwd(
      appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId) ?? null,
      value.workspaceCwd,
    ),
    modelSelection: value.selectedModel!,
    modelOptions: value.modelOptions,
    projectId: delivery.projectId,
  };
}

const readTarget = async (delivery: QuickDictationDelivery) =>
  delivery.kind === "assistant"
    ? assistantTarget(delivery).target
    : newThreadTarget(delivery, await waitForFlow(delivery));

const targetProvider = ({ config, modelSelection }: SendTarget) =>
  config?.providers.find((provider) => provider.instanceId === modelSelection.instanceId);

const maxAudioBytes = ({ config }: SendTarget) =>
  config?.environment.capabilities.fileAttachments?.maxUploadBytes;

const acceptsAudio = (target: SendTarget) =>
  hasEnvironmentVoiceCapture &&
  maxAudioBytes(target) !== undefined &&
  findSelectedModel(targetProvider(target), target.modelSelection.model)?.supportsAudioInput ===
    true;

const sessions = () => appAtomRegistry.get(voiceInputAtom);

async function startCapture(delivery: QuickDictationDelivery, audio: boolean) {
  const { session, hexLiveSession } = sessions();
  const { ownerKey } = delivery;
  const target = audio ? await readTarget(delivery) : null;
  if (quickDictation.getSnapshot().delivery !== delivery) return;
  const variant = Constants.expoConfig?.extra?.appVariant;
  const readText = () => getComposerDraftSnapshot(ownerKey).text;
  const readSelection = () => captureComposerDraftInsertion(ownerKey);
  const readResetGeneration = () => readComposerDraftReset(ownerKey);
  const commitDraft = (text: string, selection: { start: number; end: number }) => {
    setComposerDraftText(ownerKey, text);
    rememberComposerDraftSelection(ownerKey, text, selection);
  };
  const common = {
    label: delivery.projectTitle,
    notification:
      variant === "plus" || variant === "lite"
        ? {
            title: audio ? mSource(msg("Raw audio")) : mSource(msg("Dictation")),
            stop: mSource(msg("Stop recording")),
            saving: mSource(msg("Saving…")),
            paused: mSource(msg("Paused while a call uses the microphone")),
            silent: mSource(msg("Your microphone sends no sound")),
          }
        : undefined,
    ...(delivery.kind === "new-thread" ? { open: () => openDraft(delivery) } : {}),
  };
  if (!target && appAtomRegistry.get(liveAvailableAtom)) {
    await hexLiveSession.start({
      ...common,
      ownerKey,
      readText,
      readSelection,
      readResetGeneration,
      commitDraft,
    });
    return;
  }
  const recordingHandler: VoiceInputTarget["recordingHandler"] = target
    ? (uri, { signal, durationMillis }, caption, previewPcm) =>
        attachVoiceRecording({
          previewPcm,
          caption,
          environmentId: delivery.environmentId,
          driver: targetProvider(target)?.driver,
          selectableModels: target.modelOptions
            .filter((option) => !option.isHidden)
            .map((option) => ({
              driver: option.providerDriver,
              supportsAudioInput: option.supportsAudioInput,
            })),
          capabilities: target.config?.environment.capabilities,
          durationMillis,
          draftKey: ownerKey,
          uri,
          signal,
          maxBytes: maxAudioBytes(target) ?? 0,
          readExistingCount: () => 0,
        })
    : null;
  await session.start({
    ...common,
    ...createVoiceInputTarget(ownerKey, readText, commitDraft, readSelection),
    readResetGeneration,
    recordingHandler,
  });
}

function openDraft(delivery: QuickDictationDelivery) {
  whenRootNavigationReady(() =>
    rootNavigationRef.dispatch(
      StackActions.push("Thread", { draft: { draftId: delivery.ownerKey } }),
    ),
  );
}

export function openQuickDictationThread(
  delivery: Pick<QuickDictationDelivery, "environmentId" | "threadId">,
) {
  const { environmentId, threadId } = delivery;
  whenRootNavigationReady(() =>
    rootNavigationRef.dispatch(
      openThreadAction(rootNavigationRef.getRootState(), { environmentId, threadId }),
    ),
  );
}

/** Moves an unsent recording into the assistant's composer, after what it already holds. */
async function keepAssistantDraft(
  draftKey: string,
  overrideTarget?: Pick<QuickDictationDelivery, "environmentId" | "threadId">,
  sourceThread?: QuickDictationDelivery["sourceThread"],
) {
  const composerKey = overrideTarget
    ? scopedThreadKey(overrideTarget.environmentId, overrideTarget.threadId)
    : ASSISTANT_DRAFT.exec(draftKey)?.[1];
  if (!composerKey) return;
  const { text, context, attachments } = getComposerDraftSnapshot(draftKey);
  const nextText =
    sourceThread && overrideTarget
      ? formatProjectAssistantMessage(text, sourceThread, overrideTarget.threadId)
      : text;
  if (nextText || attachments.length > 0) {
    const { skippedAttachmentCount } = await mergeComposerDraftContent(composerKey, {
      text: nextText,
      attachments,
      ...(context ? { context } : {}),
    });
    if (skippedAttachmentCount > 0) return;
  }
  clearComposerDraft(draftKey);
}

/** Recordings for the assistant that an app restart left unsent. New threads already are drafts. */
export async function recoverQuickDictations() {
  await waitForComposerDraftsLoaded();
  const active = quickDictation.getSnapshot().delivery?.ownerKey;
  for (const key of Object.keys(appAtomRegistry.get(composerDraftsAtom)))
    if (key !== active) await keepAssistantDraft(key);
}

async function deliver(delivery: QuickDictationDelivery) {
  const { ownerKey, environmentId, createdAt } = delivery;
  const ids = {
    messageId: MessageId.make(delivery.messageId),
    commandId: CommandId.make(delivery.commandId),
  };
  if (readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope))
    throw quickDictationFailure(msg("This device may not send messages to that computer."));
  const ready = delivery.kind === "new-thread" ? await waitForFlow(delivery) : null;
  const ensured =
    !ready && delivery.projectAssistant
      ? await ensureMobileProjectDevAssistantThread({
          environmentId,
          projectId: delivery.projectId,
          ...(delivery.createsAssistantThread ? { preferredThreadId: delivery.threadId } : {}),
          sourceThread: delivery.sourceThread,
        })
      : null;
  const assistant = ready || ensured ? null : assistantTarget(delivery);
  const target: SendTarget = ready
    ? newThreadTarget(delivery, ready)
    : ensured
      ? (() => {
          const config = serverConfigForCwd(
            appAtomRegistry.get(environmentServerConfigsAtom).get(ensured.environmentId) ?? null,
            ensured.worktreePath ?? findProject(ensured)?.workspaceRoot ?? null,
          );
          return {
            config,
            modelSelection: ensured.modelSelection,
            modelOptions: buildModelOptions(
              config,
              ensured.modelSelection,
              undefined,
              ensured.projectId,
            ),
            projectId: ensured.projectId,
          };
        })()
      : assistant!.target;
  if (isModelSelectionUnavailable(target.config, target.modelSelection, target.projectId))
    throw new Error(
      describeUnavailableModelSelection(target.config, target.modelSelection, target.projectId)
        .detail,
    );
  const draft = getComposerDraftSnapshot(ownerKey);
  if (
    draft.attachments.some((attachment) => attachment.mimeType.startsWith("audio/")) &&
    !acceptsAudio(target)
  )
    throw quickDictationFailure(msg("This model can’t take an audio recording."));
  const targetThreadId = ensured?.threadId ?? delivery.threadId;
  const messageText = ensured
    ? formatProjectAssistantMessage(draft.text.trim(), delivery.sourceThread, targetThreadId)
    : draft.text.trim();
  const message = ready
    ? ready.buildPendingTaskMessage(
        { ...ids, threadId: delivery.threadId, createdAt },
        {
          tags: [QUICK_DICTATION_SOURCE_TAG],
          ...(quickDictationRequestSnippet(draft.text, 140)
            ? { requestSummary: quickDictationRequestSnippet(draft.text, 140) }
            : {}),
        },
      )
    : {
        ...ids,
        environmentId,
        threadId: targetThreadId,
        text: messageText,
        attachments: draft.attachments,
        ...(draft.context ? { context: draft.context } : {}),
        modelSelection: target.modelSelection,
        runtimeMode: ensured?.runtimeMode ?? assistant!.thread!.runtimeMode,
        interactionMode: ensured?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        ...((ensured ? ensured.isActive : threadRuntimeIsActive(assistant!.thread!.runtime))
          ? { dispatchMode: "queue" as const }
          : {}),
        createdAt,
      };
  if (!message) throw quickDictationFailure(msg("The message could not be sent."));
  await enqueueThreadOutboxMessage(message);
  clearComposerDraft(ownerKey, { deferAttachmentCleanup: true });
  scheduleUnusedComposerAttachmentCleanup(draft.attachments);
}

export const quickDictation: QuickDictation = createQuickDictation({
  announcesNewThread: true,
  resolve(intent) {
    if (
      appAtomRegistry.get(rawAudioChoiceAtom) !== true &&
      !appAtomRegistry.get(voiceInputAvailableAtom) &&
      !appAtomRegistry.get(liveAvailableAtom)
    )
      return "dictation-unavailable";
    if (intent.kind === "assistant") {
      if (intent.sourceThread) {
        const resolution = resolveProjectDevAssistant(
          appAtomRegistry.get(environmentThreadShells.allThreadShellsAtom),
          appAtomRegistry.get(environmentProjects.projectsAtom),
          intent.sourceThread,
          mobileProjectScratchRoot(intent.sourceThread.environmentId),
        );
        if (resolution.kind === "project") {
          const { project, thread } = resolution;
          if (
            !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
            Option.isNone(
              appAtomRegistry.get(
                environmentSession.preparedConnectionValueAtom(thread.environmentId),
              ),
            )
          )
            return "assistant-disconnected";
          return {
            kind: "assistant",
            environmentId: thread.environmentId,
            projectId: project.id,
            threadId: thread.id,
            projectTitle: project.title,
            projectAssistant: true,
            sourceThread: intent.sourceThread,
          };
        }
        if (resolution.kind === "create-project") {
          const { project } = resolution;
          if (
            !readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope) ||
            Option.isNone(
              appAtomRegistry.get(
                environmentSession.preparedConnectionValueAtom(project.environmentId),
              ),
            )
          )
            return "assistant-disconnected";
          return {
            kind: "assistant",
            environmentId: project.environmentId,
            projectId: project.id,
            threadId: ThreadId.make(uuidv4()),
            projectTitle: project.title,
            projectAssistant: true,
            createsAssistantThread: true,
            sourceThread: intent.sourceThread,
          };
        }
        const thread = resolution.thread;
        if (!thread) return "assistant-unavailable";
        if (
          !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
          Option.isNone(
            appAtomRegistry.get(
              environmentSession.preparedConnectionValueAtom(thread.environmentId),
            ),
          )
        )
          return "assistant-disconnected";
        const { environmentId, projectId, id: threadId } = thread;
        return {
          kind: "assistant",
          environmentId,
          projectId,
          threadId,
          projectTitle: thread.title,
        };
      }
      const thread = readAssistantThread();
      if (!thread) return "assistant-unavailable";
      if (
        !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
        Option.isNone(
          appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(thread.environmentId)),
        )
      )
        return "assistant-disconnected";
      const { environmentId, projectId, id: threadId } = thread;
      return { kind: "assistant", environmentId, projectId, threadId, projectTitle: thread.title };
    }
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    const last = AsyncResult.isSuccess(preferences)
      ? preferences.value.lastThreadProject
      : undefined;
    const lastProject = last && findProject(last);
    const picked =
      (intent.projectRef && findProject(intent.projectRef)) ??
      (lastProject?.archivedAt == null ? lastProject : undefined) ??
      appAtomRegistry
        .get(environmentProjects.projectsAtom)
        .find((project) => project.archivedAt == null);
    if (!picked) return "project-unavailable";
    const project = readNewThreadProject(picked);
    return {
      kind: "new-thread",
      environmentId: project.environmentId,
      projectId: project.id,
      threadId: ThreadId.make(uuidv4()),
      projectTitle: project.title,
    };
  },
  newDelivery: () => ({
    messageId: uuidv4(),
    commandId: uuidv4(),
    createdAt: new Date().toISOString(),
  }),
  openDraft: ({ kind, environmentId, projectId, threadId }) =>
    kind === "new-thread"
      ? createNewTaskDraft({ environmentId, projectId }, undefined, [QUICK_DICTATION_SOURCE_TAG])
      : `${scopedThreadKey(environmentId, threadId)}:quick:${uuidv4()}`,
  hasContent: ({ ownerKey }) => {
    const { text, attachments } = getComposerDraftSnapshot(ownerKey);
    return text.trim().length > 0 || attachments.length > 0;
  },
  discardDraft: ({ ownerKey }) => clearComposerDraft(ownerKey),
  keepDraft: (delivery) => {
    if (delivery.createsAssistantThread) {
      void ensureMobileProjectDevAssistantThread({
        environmentId: delivery.environmentId,
        projectId: delivery.projectId,
        preferredThreadId: delivery.threadId,
        sourceThread: delivery.sourceThread,
      })
        .then((target) => keepAssistantDraft(delivery.ownerKey, target, delivery.sourceThread))
        .catch(() => clearComposerDraft(delivery.ownerKey));
      return;
    }
    void keepAssistantDraft(delivery.ownerKey, delivery, delivery.sourceThread);
  },
  review(delivery) {
    if (delivery.kind === "new-thread") return openDraft(delivery);
    if (delivery.createsAssistantThread) {
      void ensureMobileProjectDevAssistantThread({
        environmentId: delivery.environmentId,
        projectId: delivery.projectId,
        preferredThreadId: delivery.threadId,
        sourceThread: delivery.sourceThread,
      })
        .then(async (target) => {
          await keepAssistantDraft(delivery.ownerKey, target, delivery.sourceThread);
          openQuickDictationThread({
            environmentId: target.environmentId,
            threadId: target.threadId,
          });
        })
        .catch(() => clearComposerDraft(delivery.ownerKey));
      return;
    }
    void keepAssistantDraft(delivery.ownerKey, delivery, delivery.sourceThread).then(() =>
      openQuickDictationThread(delivery),
    );
  },
  beforeDeliver: async (delivery) => {
    if (delivery.kind !== "new-thread") return "proceed";
    if (readEnvironmentScopeDenied(delivery.environmentId, AuthOrchestrationOperateScope))
      return "proceed";
    const ready = await waitForFlow(delivery);
    return beforeDeliverQuickDictation({
      delivery,
      flow: ready,
      onFinish: (override) => quickDictation.finishDelivered(delivery.ownerKey, override),
      onBypassSend: () => quickDictation.send(),
    });
  },
  onRelease: (delivery) => clearQuickDictationMagic(delivery.ownerKey),
  deliver,
  delivered: () => undefined,
  capture: {
    isBusy() {
      const { session, hexLiveSession } = sessions();
      return (
        liveCallSession().getSnapshot().phase !== "idle" ||
        [session, hexLiveSession].some((source) =>
          voiceInputBlocksSubmission(source.getSnapshot().state),
        )
      );
    },
    async resolveMode(delivery) {
      if (appAtomRegistry.get(rawAudioChoiceAtom) !== true) return "text";
      return acceptsAudio(await readTarget(delivery)) ? "audio" : "audio-unsupported";
    },
    start: startCapture,
    getState(ownerKey) {
      const { session, hexLiveSession } = sessions();
      const live = hexLiveSession.getSnapshot();
      if (live.ownerKey === ownerKey && live.state.phase !== "idle") return live.state;
      const batch = session.getSnapshot();
      return batch.ownerKey === ownerKey
        ? batch.state
        : { phase: "idle", error: null, errorAction: null };
    },
    getElapsedSeconds: () => sessions().session.getSnapshot().elapsedSeconds,
    isSendQueued(ownerKey) {
      const { session, hexLiveSession } = sessions();
      return (
        session.getSnapshot().pendingSendOwnerKey === ownerKey ||
        hexLiveSession.isSubmissionQueued(ownerKey)
      );
    },
    subscribe(listener) {
      const { session, hexLiveSession } = sessions();
      const stops = [
        session.subscribe(listener),
        hexLiveSession.subscribe(listener),
        appAtomRegistry.subscribe(composerDraftsAtom, listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    stop(ownerKey) {
      const { session, hexLiveSession } = sessions();
      if (hexLiveSession.isActive && hexLiveSession.ownerKey === ownerKey)
        void hexLiveSession.stop();
      else if (session.ownerKey === ownerKey) void session.controller.stop();
    },
    cancel(ownerKey) {
      const { session, hexLiveSession } = sessions();
      if (hexLiveSession.ownerKey === ownerKey) hexLiveSession.cancel(ownerKey);
      session.cancel(ownerKey);
    },
    queueSend(ownerKey, send) {
      const { session, hexLiveSession } = sessions();
      return hexLiveSession.isActive && hexLiveSession.ownerKey === ownerKey
        ? hexLiveSession.queueSubmission(ownerKey, send)
        : session.queueSend(ownerKey, send);
    },
  },
});
