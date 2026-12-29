import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  createQuickDictation,
  formatProjectAssistantMessage,
  quickDictationFailure,
  resolveAssistantThread,
  resolveProjectDevAssistant,
  type QuickDictation,
  type QuickDictationDelivery,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import type { AnyRouter } from "@tanstack/react-router";
import { getMessages, msg } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
} from "../components/chat/composerAttachmentFiles";
import { prepareTurnAttachments } from "../components/chat/chatViewSend";
import { recordingFile } from "../components/files/voiceWaveform";
import {
  composerDraftHasUserContent,
  dictatedMessageDraftId,
  dictatedMessageThreadRef,
  DraftId,
  useComposerDraftStore,
} from "../composerDraftStore";
import {
  createNewThreadHandler,
  readLastUsedProjectKey,
  resolveDefaultProjectRef,
} from "../hooks/useHandleNewThread";
import { getClientSettings } from "../hooks/useSettings";
import {
  releaseDraftAttachments,
  retryAttachmentUpload,
  readAttachmentUpload,
  startAttachmentUpload,
} from "../lib/attachmentUploadQueue";
import { buildMessageContext } from "../lib/composerContextRecords";
import { discardComposerDraft, discardComposerDraftContent } from "../lib/discardComposerDraft";
import { readNewThreadProject } from "../lib/newThreadProject";
import { newDraftId, newMessageId, newThreadId, randomUUID } from "../lib/utils";
import { saveVoiceRecording } from "../lib/voiceRecordingStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProject, readProjects, readThreadShell, readThreadShells } from "../state/entities";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope, readPreparedConnection } from "../state/session";
import { startComposerTurn } from "../state/threads";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { hexLiveActive } from "./hexLiveSession";
import { readLiveCall } from "./liveCall";
import {
  ensureProjectDevAssistantThread,
  projectScratchRoot,
  resolveProjectDevAssistantModelSelection,
} from "./projectAssistant";
import { readAudioChoice, readRawAudioChoice } from "./voiceConsent";
import {
  activeVoiceInputTarget,
  IDLE_VOICE_STATE,
  readVoiceInputSession,
  subscribeVoiceInputSessions,
} from "./voiceInputSession";

/** The mounted editor-less recorder of one delivery; see `QuickDictationRecorder`. */
type Recorder = {
  readonly ownerKey: string;
  readonly audio: boolean;
  readonly start: () => Promise<void>;
};

const SEND_REQUEST_MS = 15_000;

let router: AnyRouter | null = null;
let recorder: Recorder | null = null;
const recorderWaiters = new Set<() => void>();
let sendRequest: { readonly draftId: DraftId; readonly at: number } | null = null;
const sendRequestListeners = new Set<() => void>();
const quickNewThreadDrafts = new Set<string>();

const threadRef = (delivery: Pick<QuickDictationDelivery, "environmentId" | "threadId">) =>
  scopeThreadRef(delivery.environmentId, delivery.threadId);
const readDraft = (ownerKey: string) =>
  useComposerDraftStore.getState().getComposerDraft(DraftId.make(ownerKey));
const readAssistantThread = () => resolveAssistantThread(readThreadShells(), readProjects());

/** Resolves once React has mounted the recorder of this delivery in this mode. */
async function waitForRecorder(ownerKey: string, audio: boolean): Promise<Recorder | null> {
  for (;;) {
    if (quickDictation.getSnapshot().delivery?.ownerKey !== ownerKey) return null;
    if (recorder?.ownerKey === ownerKey && recorder.audio === audio) return recorder;
    await new Promise<void>((resolve) => recorderWaiters.add(resolve));
  }
}
function wakeRecorderWaiters() {
  const waiters = [...recorderWaiters];
  recorderWaiters.clear();
  for (const wake of waiters) wake();
}

export function publishQuickRecorder(next: Recorder): () => void {
  recorder = next;
  wakeRecorderWaiters();
  return () => {
    if (recorder === next) recorder = null;
  };
}

function readModelSelection(delivery: QuickDictationDelivery): ModelSelection | null {
  if (delivery.kind === "assistant") {
    const existing = readThreadShell(threadRef(delivery))?.modelSelection;
    if (existing) return existing;
    return delivery.projectAssistant
      ? resolveProjectDevAssistantModelSelection({
          environmentId: delivery.environmentId,
          projectId: delivery.projectId,
          sourceThread: delivery.sourceThread,
        })
      : null;
  }
  const draft = readDraft(delivery.ownerKey);
  return draft?.activeProvider
    ? (draft.modelSelectionByProvider[draft.activeProvider] ?? null)
    : null;
}

function acceptsAudio(delivery: QuickDictationDelivery): boolean {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(delivery.environmentId);
  const connection = readPreparedConnection(delivery.environmentId);
  if (!config || environmentFileUploadLimit(config, connection).maxFileAttachmentBytes === null)
    return false;
  const selection = readModelSelection(delivery);
  return (
    config.providers
      .find((provider) => provider.instanceId === selection?.instanceId)
      ?.models.some(
        (model) => model.slug === selection?.model && model.supportsAudioInput === true,
      ) === true
  );
}

/** Adds the finished recording to its own draft, uploaded only when it is sent. */
export function attachQuickRecording(ownerKey: string, wav: Uint8Array<ArrayBuffer>): File {
  const file = recordingFile(wav);
  useComposerDraftStore.getState().addFiles(DraftId.make(ownerKey), [
    {
      type: "file",
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    },
  ]);
  saveVoiceRecording(file);
  return file;
}

/** Hands an unsent assistant message to that thread's own composer, after what it already holds. */
function moveToAssistantComposer(
  draftId: DraftId,
  overrideTarget?: Pick<QuickDictationDelivery, "environmentId" | "threadId">,
  sourceThread?: QuickDictationDelivery["sourceThread"],
) {
  const thread = overrideTarget
    ? scopeThreadRef(overrideTarget.environmentId, overrideTarget.threadId)
    : dictatedMessageThreadRef(draftId);
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(draftId);
  if (thread && draft) {
    const rawText = draft.prompt.trim();
    const text = sourceThread
      ? formatProjectAssistantMessage(rawText, sourceThread, thread.threadId)
      : rawText;
    const held = store.getComposerDraft(thread)?.prompt ?? "";
    if (text) store.setPrompt(thread, held.trim() ? `${held}\n\n${text}` : text);
    store.addFiles(thread, draft.files);
  }
  store.clearDraftThread(draftId);
}

/** A reload leaves an unsent assistant recording in its own draft, which no screen shows. */
export function recoverQuickDictations() {
  const current = quickDictation.getSnapshot().delivery?.ownerKey;
  for (const key of Object.keys(useComposerDraftStore.getState().draftsByThreadKey)) {
    if (key !== current && dictatedMessageThreadRef(key))
      moveToAssistantComposer(DraftId.make(key));
  }
}

function discard({ kind, ownerKey }: QuickDictationDelivery) {
  quickNewThreadDrafts.delete(ownerKey);
  const draftId = DraftId.make(ownerKey);
  if (kind === "new-thread" && composerDraftHasUserContent(readDraft(ownerKey))) {
    discardComposerDraft(draftId);
    return;
  }
  discardComposerDraftContent(draftId);
  useComposerDraftStore.getState().clearDraftThread(draftId);
}

export function openQuickDictationThread(delivery: QuickDictationDelivery) {
  void router?.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef(delivery)),
  });
}

const openDraft = (draftId: DraftId) =>
  router?.navigate({ to: "/draft/$draftId", params: { draftId } });

async function deliverToAssistant(delivery: QuickDictationDelivery) {
  const { environmentId } = delivery;
  const m = await getMessages();
  let targetThreadId = delivery.threadId;
  let modelSelection: ModelSelection;
  let runtimeMode: NonNullable<ReturnType<typeof readThreadShell>>["runtimeMode"];
  let interactionMode: NonNullable<ReturnType<typeof readThreadShell>>["interactionMode"];
  let isActive: boolean;

  if (delivery.projectAssistant) {
    const ensured = await ensureProjectDevAssistantThread({
      environmentId,
      projectId: delivery.projectId,
      ...(delivery.createsAssistantThread ? { preferredThreadId: delivery.threadId } : {}),
      sourceThread: delivery.sourceThread,
    });
    targetThreadId = ensured.threadId;
    modelSelection = ensured.modelSelection;
    runtimeMode = ensured.runtimeMode;
    interactionMode = ensured.interactionMode;
    isActive = ensured.isActive;
  } else {
    const thread = readThreadShell(threadRef(delivery));
    if (!thread || thread.archivedAt !== null || readAssistantThread()?.id !== delivery.threadId)
      throw quickDictationFailure(
        msg("The assistant thread is unavailable. Check your connection and try again."),
      );
    modelSelection = thread.modelSelection;
    runtimeMode = thread.runtimeMode;
    interactionMode = thread.interactionMode;
    isActive = threadRuntimeIsActive(thread.runtime);
  }
  if (
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
    !readPreparedConnection(environmentId)
  )
    throw quickDictationFailure(
      msg("Connect to the assistant server with permission to send messages."),
    );
  const draftId = DraftId.make(delivery.ownerKey);
  const draft = readDraft(delivery.ownerKey);
  if (!draft) return;
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null;
  const blocked = fileAttachmentCapabilityBlockReason(
    {
      files: draft.files,
      environmentId,
      attachmentUploadsCapabilityKnown: config !== null,
      supportsAttachmentUploads: config !== null,
      ...environmentFileUploadLimit(config, readPreparedConnection(environmentId)),
    },
    m,
  );
  if (blocked !== null) throw new Error(blocked);
  for (const file of draft.files) {
    const upload =
      readAttachmentUpload(file.id)?.status === "failed"
        ? retryAttachmentUpload
        : startAttachmentUpload;
    upload({ environmentId, image: file, draftTarget: draftId });
  }
  const attachments = await prepareTurnAttachments({
    environmentId,
    attachments: draft.files,
    usesAttachmentUploads: true,
    draftTarget: draftId,
  });
  const context = buildMessageContext({
    terminalContexts: [],
    reviewComments: [],
    previewAnnotations: [],
    attachments: draft.files.map((attachment, index) => ({
      attachment,
      attachmentId: attachments[index]?.id ?? attachment.id,
    })),
  });
  const rawText = draft.prompt.trim();
  const formattedText = delivery.projectAssistant
    ? formatProjectAssistantMessage(rawText, delivery.sourceThread, targetThreadId)
    : rawText;
  const result = await runAtomCommand(
    appAtomRegistry,
    startComposerTurn,
    {
      environmentId,
      input: {
        commandId: CommandId.make(delivery.commandId),
        threadId: targetThreadId,
        message: {
          messageId: MessageId.make(delivery.messageId),
          role: "user",
          text: formattedText || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
          attachments,
          ...(context ? { context } : {}),
        },
        modelSelection,
        runtimeMode,
        interactionMode,
        dispatchMode: isActive ? "queue" : "auto",
        createdAt: delivery.createdAt,
        waitForSession: true,
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  releaseDraftAttachments(draft.files);
  useComposerDraftStore.getState().clearDraftThread(draftId);
}

export const quickDictation: QuickDictation = createQuickDictation({
  resolve(intent) {
    if (readAudioChoice() === "off" && readRawAudioChoice() !== true)
      return "dictation-unavailable";
    if (intent.kind === "assistant") {
      if (intent.sourceThread) {
        const resolution = resolveProjectDevAssistant(
          readThreadShells(),
          readProjects(),
          intent.sourceThread,
          projectScratchRoot(intent.sourceThread.environmentId),
        );
        if (resolution.kind === "project") {
          const { project, thread } = resolution;
          if (
            !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
            !readPreparedConnection(thread.environmentId)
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
            !readPreparedConnection(project.environmentId)
          )
            return "assistant-disconnected";
          return {
            kind: "assistant",
            environmentId: project.environmentId,
            projectId: project.id,
            threadId: newThreadId(),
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
          !readPreparedConnection(thread.environmentId)
        )
          return "assistant-disconnected";
        const { environmentId, projectId, id: threadId, title: projectTitle } = thread;
        return { kind: "assistant", environmentId, projectId, threadId, projectTitle };
      }
      const thread = readAssistantThread();
      if (!thread) return "assistant-unavailable";
      if (
        !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
        !readPreparedConnection(thread.environmentId)
      )
        return "assistant-disconnected";
      const { environmentId, projectId, id: threadId, title: projectTitle } = thread;
      return { kind: "assistant", environmentId, projectId, threadId, projectTitle };
    }
    const projectRef =
      intent.projectRef ??
      resolveDefaultProjectRef(
        readProjects(),
        useUiStateStore.getState().projectOrder,
        readLastUsedProjectKey(),
        true,
        selectProjectGroupingSettings(getClientSettings()),
      );
    const picked = projectRef && readProject(projectRef);
    if (!picked || !router) return "project-unavailable";
    const project = readNewThreadProject(picked);
    return {
      kind: "new-thread",
      environmentId: project.environmentId,
      projectId: project.id,
      threadId: newThreadId(),
      projectTitle: project.title,
    };
  },
  newDelivery: () => ({
    messageId: newMessageId(),
    commandId: randomUUID(),
    createdAt: new Date().toISOString(),
  }),
  openDraft(destination) {
    if (destination.kind === "assistant" || !router)
      return dictatedMessageDraftId(threadRef(destination), randomUUID());
    const draftId = newDraftId();
    quickNewThreadDrafts.add(draftId);
    // Allocated now, so a later navigation changes neither its project nor its model.
    void createNewThreadHandler(router)(
      scopeProjectRef(destination.environmentId, destination.projectId),
      { fresh: { draftId, threadId: destination.threadId } },
    );
    return draftId;
  },
  hasContent: (delivery) => composerDraftHasUserContent(readDraft(delivery.ownerKey)),
  discardDraft: discard,
  keepDraft: (delivery) => {
    if (delivery.kind !== "assistant") return;
    const draftId = DraftId.make(delivery.ownerKey);
    if (delivery.createsAssistantThread) {
      void ensureProjectDevAssistantThread({
        environmentId: delivery.environmentId,
        projectId: delivery.projectId,
        preferredThreadId: delivery.threadId,
        sourceThread: delivery.sourceThread,
      })
        .then((target) => moveToAssistantComposer(draftId, target, delivery.sourceThread))
        .catch(() => discard(delivery));
      return;
    }
    moveToAssistantComposer(draftId, delivery, delivery.sourceThread);
  },
  review: (delivery) => {
    const draftId = DraftId.make(delivery.ownerKey);
    if (delivery.kind === "new-thread") {
      void openDraft(draftId);
      return;
    }
    if (delivery.createsAssistantThread) {
      void ensureProjectDevAssistantThread({
        environmentId: delivery.environmentId,
        projectId: delivery.projectId,
        preferredThreadId: delivery.threadId,
        sourceThread: delivery.sourceThread,
      })
        .then((target) => {
          moveToAssistantComposer(draftId, target, delivery.sourceThread);
          openQuickDictationThread({ ...delivery, threadId: target.threadId });
        })
        .catch(() => discard(delivery));
      return;
    }
    moveToAssistantComposer(draftId, delivery, delivery.sourceThread);
    openQuickDictationThread(delivery);
  },
  async deliver(delivery) {
    if (delivery.kind === "assistant") return deliverToAssistant(delivery);
    // The draft's own composer sends it: worktree approval, routing and errors belong there.
    sendRequest = { draftId: DraftId.make(delivery.ownerKey), at: Date.now() };
    for (const listener of sendRequestListeners) listener();
    await openDraft(sendRequest.draftId);
  },
  delivered: () => {},
  capture: {
    isBusy: () => activeVoiceInputTarget() !== null || hexLiveActive() || readLiveCall() !== null,
    resolveMode: (delivery) =>
      readRawAudioChoice() !== true
        ? "text"
        : acceptsAudio(delivery)
          ? "audio"
          : "audio-unsupported",
    async start({ ownerKey }, audio) {
      await (await waitForRecorder(ownerKey, audio))?.start();
    },
    getState: (ownerKey) => readVoiceInputSession(ownerKey)?.state ?? IDLE_VOICE_STATE,
    getElapsedSeconds: () => {
      const { delivery } = quickDictation.getSnapshot();
      const startedAt =
        delivery && readVoiceInputSession(delivery.ownerKey)?.getSnapshot().recordingStartedAt;
      return startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0;
    },
    isSendQueued: (ownerKey) => readVoiceInputSession(ownerKey)?.getSnapshot().sendPending === true,
    subscribe(listener) {
      const stops = [
        subscribeVoiceInputSessions(listener),
        useComposerDraftStore.subscribe(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    stop: (ownerKey) => void readVoiceInputSession(ownerKey)?.stop(),
    cancel: (ownerKey) => {
      readVoiceInputSession(ownerKey)?.cancel();
      wakeRecorderWaiters();
    },
    queueSend: (ownerKey, send) =>
      readVoiceInputSession(ownerKey)?.queueSubmission(ownerKey, send) === true,
  },
});

/** Where the audio already goes, so a refused hold can lead there. */
export function openCurrentAudioOwner(): (() => void) | null {
  const call = readLiveCall();
  if (call) return call.owner.open;
  const target = activeVoiceInputTarget();
  // This recording's own pill is on every page.
  return target?.ownerKey === quickDictation.getSnapshot().delivery?.ownerKey
    ? null
    : (target?.open ?? null);
}

export function bindQuickDictationRouter(next: AnyRouter) {
  router = next;
}

export function useQuickDictation() {
  return useSyncExternalStore(quickDictation.subscribe, quickDictation.getSnapshot);
}

const subscribeSendRequest = (listener: () => void) => {
  sendRequestListeners.add(listener);
  return () => sendRequestListeners.delete(listener);
};

/** True for drafts started by holding the web New thread button. */
export function isQuickDictationDraft(draftId: DraftId | null): boolean {
  return draftId !== null && quickNewThreadDrafts.has(draftId);
}

/** True while the pill's Send waits for this draft's composer to come on screen. */
export function useDraftSendRequested(draftId: DraftId | null): boolean {
  return useSyncExternalStore(
    subscribeSendRequest,
    () => draftId !== null && sendRequest?.draftId === draftId,
  );
}

/** Claims the request once. A draft opened long after it only shows its text. */
export function takeDraftSendRequest(draftId: DraftId): boolean {
  if (sendRequest?.draftId !== draftId) return false;
  const fresh = Date.now() - sendRequest.at < SEND_REQUEST_MS;
  sendRequest = null;
  for (const listener of sendRequestListeners) listener();
  return fresh;
}
