import type { StudioVoice } from "@t3tools/client-runtime/studio/host";

import { readCorrectionTerms } from "../../speech/correctionTerms";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import {
  readAudioChoice,
  readCleanupGrant,
  readDraftCorrectionGrant,
  readRawAudioChoice,
  subscribeVoiceChoices,
} from "../../speech/voiceConsent";

/** What the studio page can see of this browser's dictation choices. */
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
      terms: readCorrectionTerms(),
    };
  },
  onChanged: subscribeVoiceChoices,
  run: (request, signal) => runEnvironmentSpeech(request, { signal }),
};
