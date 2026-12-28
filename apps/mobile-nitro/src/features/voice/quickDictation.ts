import {
  createQuickDictation,
  quickDictationDestinationText,
  quickDictationFailure,
  quickDictationRefusalText,
  resolveAssistantThread,
  voiceInputBlocksSubmission,
  type QuickDictation,
  type QuickDictationDelivery,
  type QuickDictationDestination,
  type QuickDictationIntent,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  type ModelSelection,
  ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import {
  openAppLink,
  openNewChatWithDraft,
  openVoiceSettings,
} from "../../navigation/rootNavigation.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID } from "../../platform/native.ts";
import {
  addVoiceRecording,
  clearDraftAttachments,
  moveDraftAttachments,
  readDraftAttachments,
  restoreDraftAttachments,
  takeDraftAttachments,
  uploadAttachmentsForSend,
} from "../../state/composerAttachments.ts";
import {
  clearComposerDraft,
  composerDraftsAtom,
  dictatedDraftKey,
  forgetNewChatTarget,
  joinDraftTexts,
  readComposerDraft,
  setComposerDraftText,
  setNewChatTarget,
} from "../../state/composerDrafts.ts";
import {
  defaultNewThreadModel,
  newChatDraftAtom,
  newChatInProject,
  readNewChatCheckout,
  resetNewChat,
  startNewChat,
} from "../../state/newChat.ts";
import { readNewThreadProject } from "../../state/newThreadProject.ts";
import { readPreferences } from "../../state/preferences.ts";
import { waitForProject } from "../../state/projects.ts";
import { appAtomRegistry, waitForValue } from "../../state/registry.ts";
import { readEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import {
  composerSettingsAtom,
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
} from "../../state/threads.ts";
import { dictationEnabledAtom, getNativeVoice, voiceRouteAtom } from "../../state/voice.ts";
import { impactHaptic, showAlert } from "../../ui/uikit.ts";
import {
  buildModelOptions,
  findModelOption,
  isModelSelectionUnavailable,
} from "../modelPicker/modelOptions.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";
import { globalVoiceSession, rawAudioEnabledAtom } from "./voiceSession.ts";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

const readAssistantThread = () =>
  resolveAssistantThread(
    appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
    appAtomRegistry.get(environmentProjects.projectsAtom),
  );

/** The model the words go to: the assistant thread's own, or what a new thread starts with. */
async function readTarget(delivery: QuickDictationDelivery) {
  const { environmentId, projectId, threadId } = delivery;
  const config = await waitForValue(serverEnvironment.configValueAtom(environmentId));
  let selection: ModelSelection | null;
  if (delivery.kind === "assistant") {
    const thread = readAssistantThread();
    // An archived or replaced inbox must not receive words that were meant for the old one.
    if (thread?.id !== threadId)
      throw quickDictationFailure(
        msg("The assistant thread is unavailable. Check your connection and try again."),
      );
    selection =
      appAtomRegistry.get(composerSettingsAtom({ environmentId, threadId })).modelSelection ??
      thread.modelSelection;
  } else {
    const project = await waitForProject({ environmentId, projectId });
    if (project === null || config === null)
      throw quickDictationFailure(
        msg`${{ project: delivery.projectTitle }} is not ready for a new thread. Check its connection and try again.`,
      );
    selection = defaultNewThreadModel(config, project);
  }
  const options = buildModelOptions(config, selection, projectId);
  return { config, selection, options, model: findModelOption(config, options, selection) };
}

type Target = Awaited<ReturnType<typeof readTarget>>;

const maxAudioBytes = ({ config }: Target) =>
  config?.environment.capabilities.fileAttachments?.maxUploadBytes;

const acceptsAudio = (target: Target) =>
  maxAudioBytes(target) !== undefined && target.model?.supportsAudioInput === true;

const newChatOf = ({ environmentId, projectId, threadId }: QuickDictationDestination) => ({
  ...newChatInProject({ environmentId, projectId, threadId }),
  environmentId,
  projectId,
});

async function startCapture(delivery: QuickDictationDelivery, audio: boolean) {
  const { ownerKey, environmentId } = delivery;
  const target = audio ? await readTarget(delivery) : null;
  if (quickDictation.getSnapshot().delivery !== delivery) return;
  await globalVoiceSession.start({
    ownerKey,
    label: quickDictationDestinationText(delivery, m),
    readDraft: () => {
      const { text } = readComposerDraft(ownerKey);
      return { ownerKey, text, selection: { start: text.length, end: text.length } };
    },
    commitDraft: (text) => setComposerDraftText(ownerKey, text),
    recordingHandler: target
      ? async (path, { signal, durationMillis }) => {
          const attachment = await addVoiceRecording({
            key: ownerKey,
            environmentId,
            path,
            driver: target.model?.driver,
            durationMillis,
            capabilities: target.config?.environment.capabilities,
            selectableModels: target.options,
            decode: () => getNativeVoice().decodeRecording(path),
            signal,
            maxBytes: maxAudioBytes(target) ?? 0,
            existingCount: 0,
          });
          if (!attachment) return "cancelled" as const;
          // Saved with the draft, so the audio is still there after a restart.
          if (delivery.kind === "new-thread")
            setNewChatTarget(newChatOf(delivery), { attachments: [attachment] });
        }
      : null,
  });
}

function discardDraft({ ownerKey, environmentId }: QuickDictationDelivery) {
  clearComposerDraft(ownerKey);
  clearDraftAttachments(ownerKey, environmentId);
  forgetNewChatTarget(ownerKey);
}

/** Moves unsent words into the assistant's composer, after what it already holds. */
function keepAssistantDraft({ kind, ownerKey, environmentId, threadId }: QuickDictationDelivery) {
  if (kind !== "assistant") return;
  const composerKey = `${environmentId}:${threadId}`;
  const { text } = readComposerDraft(ownerKey);
  if (text.trim() !== "")
    queueComposerDraft(
      { environmentId, threadId },
      joinDraftTexts(readComposerDraft(composerKey).text, text),
      "append",
    );
  moveDraftAttachments(ownerKey, composerKey, environmentId);
  clearComposerDraft(ownerKey);
}

const openThread = ({ environmentId, threadId }: QuickDictationDelivery) =>
  openAppLink({ kind: "thread", environmentId, threadId });

async function deliver(delivery: QuickDictationDelivery) {
  const { ownerKey, environmentId, projectId, threadId, createdAt } = delivery;
  const ids = {
    messageId: MessageId.make(delivery.messageId),
    commandId: CommandId.make(delivery.commandId),
  };
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
    throw quickDictationFailure(msg("This device may not send messages to that computer."));
  const target = await readTarget(delivery);
  if (isModelSelectionUnavailable(target.config, target.selection, projectId))
    throw quickDictationFailure(
      msg("This model is unavailable. Review the message to choose another one."),
    );
  const attachments = readDraftAttachments(ownerKey);
  if (attachments.length > 0 && !acceptsAudio(target))
    throw quickDictationFailure(msg("This model can’t take an audio recording."));
  const text = readComposerDraft(ownerKey).text.trim();

  if (delivery.kind === "new-thread") {
    const project = await waitForProject({ environmentId, projectId });
    const checkout = project && (await readNewChatCheckout(project));
    if (!checkout)
      throw quickDictationFailure(
        msg("T3 Code couldn't read the project's branches. Try again."),
      );
    const draft = newChatOf(delivery);
    const release = takeDraftAttachments(ownerKey, environmentId, attachments);
    const failure = await startNewChat({
      draft,
      text,
      attachments,
      ...checkout,
      ids: { ...ids, createdAt },
    }).then(
      (result) => result.failure,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    release();
    if (failure !== null) {
      restoreDraftAttachments(ownerKey, environmentId, attachments);
      throw new Error(failure);
    }
    clearComposerDraft(ownerKey);
    resetNewChat(draft);
    return;
  }

  const ref = { environmentId, threadId };
  if ((await waitForValue(environmentThreadDetails.threadAtom(ref))) === null)
    throw quickDictationFailure(
      msg("That thread didn't load. Check that its environment is connected."),
    );
  const uploaded = await uploadAttachmentsForSend(environmentId, attachments);
  if (uploaded._tag === "Failed") throw new Error(uploaded.message);
  const result = await sendMessage({
    ...ref,
    text,
    attachments: uploaded.references,
    modelSelection: target.selection,
    // Never steers a turn the user is not looking at.
    followUp: "queue",
    ids,
  });
  if (result === null) throw quickDictationFailure(msg("The message could not be sent."));
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  discardDraft(delivery);
}

export const quickDictation: QuickDictation = createQuickDictation({
  resolve(intent) {
    if (
      !appAtomRegistry.get(rawAudioEnabledAtom) &&
      !(
        appAtomRegistry.get(dictationEnabledAtom) &&
        appAtomRegistry.get(voiceRouteAtom)?.transcriber
      )
    )
      return "dictation-unavailable";
    if (intent.kind === "assistant") {
      const thread = readAssistantThread();
      if (!thread) return "assistant-unavailable";
      const { environmentId, projectId, id: threadId, title: projectTitle } = thread;
      return appAtomRegistry.get(connectedEnvironmentIdsAtom).includes(environmentId) &&
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
        ? { kind: "assistant", environmentId, projectId, threadId, projectTitle }
        : "assistant-disconnected";
    }
    const projects = appAtomRegistry
      .get(environmentProjects.projectsAtom)
      .filter((project) => project.archivedAt == null);
    const find = (ref: { readonly environmentId: string; readonly projectId: string } | null) =>
      ref
        ? projects.find(
            (project) =>
              project.environmentId === ref.environmentId && project.id === ref.projectId,
          )
        : undefined;
    const picked =
      find(intent.projectRef ?? null) ?? find(readPreferences().lastThreadProject) ?? projects[0];
    if (!picked) return "project-unavailable";
    const project = readNewThreadProject(picked);
    return {
      kind: "new-thread",
      environmentId: project.environmentId,
      projectId: project.id,
      threadId: ThreadId.make(randomUUID()),
      projectTitle: project.title,
    };
  },
  newDelivery: () => ({
    messageId: randomUUID(),
    commandId: randomUUID(),
    createdAt: new Date().toISOString(),
  }),
  openDraft(destination) {
    const key = `${destination.environmentId}:${destination.threadId}`;
    if (destination.kind === "assistant") return dictatedDraftKey(key, randomUUID());
    // The new chat's own draft, so words left unsent are listed as Unsent and reopen there.
    setNewChatTarget(newChatOf(destination), { attachments: [] });
    return key;
  },
  hasContent: ({ ownerKey }) =>
    readComposerDraft(ownerKey).text.trim() !== "" || readDraftAttachments(ownerKey).length > 0,
  discardDraft,
  keepDraft: keepAssistantDraft,
  review(delivery) {
    if (delivery.kind === "assistant") {
      keepAssistantDraft(delivery);
      openThread(delivery);
      return;
    }
    appAtomRegistry.set(newChatDraftAtom, newChatOf(delivery));
    openNewChatWithDraft();
  },
  deliver,
  delivered: (delivery) => {
    if (delivery.kind === "new-thread") openThread(delivery);
  },
  capture: {
    isBusy: () => voiceInputBlocksSubmission(globalVoiceSession.getSnapshot().state),
    async resolveMode(delivery) {
      if (!appAtomRegistry.get(rawAudioEnabledAtom)) return "text";
      return acceptsAudio(await readTarget(delivery)) ? "audio" : "audio-unsupported";
    },
    start: startCapture,
    getState(ownerKey) {
      const snapshot = globalVoiceSession.getSnapshot();
      return snapshot.ownerKey === ownerKey ? snapshot.state : IDLE_STATE;
    },
    getElapsedSeconds: () => globalVoiceSession.getSnapshot().elapsedSeconds,
    isSendQueued: (ownerKey) => globalVoiceSession.getSnapshot().pendingSend?.ownerKey === ownerKey,
    subscribe(listener) {
      const stops = [
        globalVoiceSession.subscribe(listener),
        appAtomRegistry.subscribe(composerDraftsAtom, listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    stop: () => globalVoiceSession.stop(),
    cancel: (ownerKey) => globalVoiceSession.cancel(ownerKey),
    queueSend(ownerKey, send) {
      if (!globalVoiceSession.queueSend(ownerKey)) return false;
      // Leaving the app keeps the words and drops the send, as a composer does.
      const stopWatching = onAppStateChange((state) => {
        if (state === "background") globalVoiceSession.cancelPendingSend(ownerKey);
      });
      const unsubscribe = globalVoiceSession.subscribe(() => {
        const taken = globalVoiceSession.takePendingSend(ownerKey);
        if (!taken && globalVoiceSession.getSnapshot().pendingSend?.ownerKey === ownerKey) return;
        unsubscribe();
        stopWatching();
        if (taken) send();
      });
      return true;
    },
  },
});

/** Starts a recording for a held button, with one tap of haptic feedback, or says why it cannot. */
export function startQuickDictation(intent: QuickDictationIntent): void {
  if (currentAppState() !== "active") return;
  impactHaptic();
  const refusal = quickDictation.start(intent);
  if (!refusal) return;
  const settings = refusal === "dictation-unavailable";
  void showAlert(
    intent.kind === "assistant" ? m(msg("T3 Assistant")) : m(msg("New thread")),
    quickDictationRefusalText(refusal, m),
    settings
      ? [
          { title: m(msg("OK")), style: "cancel" },
          { title: m(msg("Voice settings")), style: "default" },
        ]
      : undefined,
  ).then((choice) => {
    if (settings && choice === 1) openVoiceSettings();
  });
}
