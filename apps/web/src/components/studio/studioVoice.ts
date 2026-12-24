import type { StudioVoice } from "@t3tools/client-runtime/studio/host";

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
    return {
      destination: choice === null || choice === "off" ? choice : choice.destination,
      live: true,
      corrects: "draft",
      correction: readDraftCorrectionGrant() !== null,
      cleanup: readCleanupGrant() !== null,
      attach: readRawAudioChoice() === true,
      steps: null,
      terms: readCorrectionTerms(),
    };
  },
  save: async ({ correction, cleanup }) => {
    if (correction !== undefined) chooseDraftCorrection(correction);
    if (cleanup !== undefined) chooseTranscriptCleanup(cleanup);
  },
  onChanged: subscribeVoiceChoices,
  run: (request, signal) => runEnvironmentSpeech(request, { signal }),
};
