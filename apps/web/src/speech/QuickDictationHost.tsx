import {
  quickDictationDestinationText,
  quickDictationFailure,
  type QuickDictationDelivery,
} from "@t3tools/client-runtime/voice-input";
import { useRouter } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect } from "react";

import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "../composerDraftStore";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  attachQuickRecording,
  bindQuickDictationRouter,
  publishQuickRecorder,
  quickDictation,
  recoverQuickDictations,
  useQuickDictation,
} from "./quickDictation";
import {
  probeSpeechStatus,
  useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "./useEnvironmentSpeechInput";

/** Records for a held New thread or Assistant button, whichever page is open. */
export function QuickDictationHost() {
  const router = useRouter();
  const { delivery, audio } = useQuickDictation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the recorder outlives every page, so it navigates through the app's router
  useLayoutEffect(() => {
    bindQuickDictationRouter(router);
    recoverQuickDictations();
  }, [router]);
  return delivery ? (
    <QuickDictationRecorder key={delivery.ownerKey} delivery={delivery} audio={audio} />
  ) : null;
}

function QuickDictationRecorder({
  delivery,
  audio,
}: {
  delivery: QuickDictationDelivery;
  audio: boolean;
}) {
  const m = useMessages();
  const { ownerKey, environmentId, projectId, projectTitle } = delivery;
  const draftId = DraftId.make(ownerKey);
  const destination = useVoiceTranscriptionDestination();
  const readText = () => readComposerDraftPrompt(draftId) ?? "";
  const commitText = (text: string) => useComposerDraftStore.getState().setPrompt(draftId, text);
  const voice = useEnvironmentSpeechInput({
    ownerKey,
    environmentId,
    projectId,
    projectName: projectTitle,
    label: quickDictationDestinationText(delivery, m),
    presented: false,
    readsActivity: false,
    offerSetup: false,
    acceptsAudio: audio,
    attachAudio: async (wav) => attachQuickRecording(ownerKey, wav),
    readDraft: () => {
      const text = readText();
      return { text, selection: { start: text.length, end: text.length } };
    },
    commitDraft: commitText,
    persistentDraft: {
      readStoredText: readText,
      commitStoredText: commitText,
      open: quickDictation.review,
    },
  });
  const start = useStableCallback(async () => {
    if (!audio) {
      const { prepared, grantId, localDefaultEnvironmentId } = destination;
      if (!grantId && !localDefaultEnvironmentId)
        throw quickDictationFailure(msg("Choose where dictation runs in Voice settings."), {
          needsVoiceSettings: true,
        });
      if (grantId && !prepared)
        throw quickDictationFailure(
          msg("The computer that transcribes is not connected. Connect it and try again."),
        );
      if (prepared) {
        const missingModel = async (refresh: boolean) => {
          const status = await probeSpeechStatus(prepared, refresh).catch(() => null);
          return status?.supported === true && status.state === "missing-model";
        };
        // A cached answer can predate the model's download.
        if ((await missingModel(false)) && (await missingModel(true)))
          throw quickDictationFailure(
            msg("Dictation needs a speech model. Download one in Voice settings."),
            { needsVoiceSettings: true },
          );
      }
    }
    await voice.start();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this mounted recorder to the coordinator, which waits for it before it records
  useEffect(() => publishQuickRecorder({ ownerKey, audio, start }), [ownerKey, audio, start]);
  return null;
}
