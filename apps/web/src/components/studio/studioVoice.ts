import type { StudioVoice } from "@t3tools/client-runtime/studio/host";

import {
  getClientSettings,
  subscribeClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { readCorrectionTerms } from "../../speech/correctionTerms";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import {
  chooseDraftCorrection,
  chooseTranscriptCleanup,
  readAudioChoice,
  readCleanupGrant,
  readDraftCorrectionGrant,
  readRawAudioChoice,
  subscribeVoiceChoices,
} from "../../speech/voiceConsent";

/** This browser's dictation choices, as far as the studio page knows them. */
export const studioVoice: StudioVoice = {
  read: async () => {
    const choice = readAudioChoice();
    const settings = getClientSettings();
    return {
      destination: choice === null || choice === "off" ? choice : choice.destination,
      live: true,
      corrects: "draft",
      correction: readDraftCorrectionGrant() !== null,
      cleanup: readCleanupGrant() !== null,
      cleanupPrompt: settings.speechPostProcessingPrompt,
      correctionCue: settings.speechCorrectionWord,
      attach: readRawAudioChoice() === true,
      steps: null,
      terms: readCorrectionTerms(),
    };
  },
  save: async ({ correction, cleanup, cleanupPrompt, correctionCue }) => {
    if (cleanupPrompt !== undefined || correctionCue !== undefined)
      await updateClientSettings({
        ...(cleanupPrompt !== undefined ? { speechPostProcessingPrompt: cleanupPrompt } : {}),
        ...(correctionCue !== undefined ? { speechCorrectionWord: correctionCue } : {}),
      });
    if (correction !== undefined) chooseDraftCorrection(correction);
    if (cleanup !== undefined) chooseTranscriptCleanup(cleanup);
  },
  onChanged: (notify) => {
    const stopVoice = subscribeVoiceChoices(notify);
    let previous = getClientSettings();
    const stopSettings = subscribeClientSettings(() => {
      const next = getClientSettings();
      const changed =
        previous.speechCorrectionWord !== next.speechCorrectionWord ||
        previous.speechPostProcessingPrompt !== next.speechPostProcessingPrompt;
      previous = next;
      if (changed) notify();
    });
    return () => {
      stopVoice();
      stopSettings();
    };
  },
  run: (request, signal) => runEnvironmentSpeech(request, { signal }),
};
