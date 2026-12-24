import type { StudioVoice } from "@t3tools/client-runtime/studio/host";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { hasNativeHexPcmRecorder } from "../../native/hexPcmRecorder";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { chooseDraftCorrection, loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { runSpeech, voiceGrantAtom } from "./voiceDestination";

const saved = new Set<() => void>();

/** This phone's dictation choices, as far as the studio page knows them. */
export const studioVoice: StudioVoice = {
  read: async () => {
    const [correction, preferences] = await Promise.all([
        loadDraftCorrectionEnabled(),
        Effect.runPromise(AtomRegistry.getResult(appAtomRegistry, mobilePreferencesAtom)),
      ]),
      grant = appAtomRegistry.get(voiceGrantAtom);
    return {
      destination:
        preferences.dictationEnabled === false
          ? "off"
          : (grant?.destination ?? { kind: "device" as const }),
      live: hasNativeHexPcmRecorder(),
      corrects: "sound",
      correction,
      // Only the web and desktop composers clean a transcript.
      cleanup: null,
      attach: preferences.rawAudioEnabled === true,
    };
  },
  save: async ({ correction }) => {
    if (correction !== undefined) chooseDraftCorrection(correction);
    for (const tell of saved) tell();
  },
  // The switch for corrections tells nobody. It is on another screen, and coming back reads it again.
  onChanged: (listener) => {
    saved.add(listener);
    const stops = [
      () => void saved.delete(listener),
      appAtomRegistry.subscribe(voiceGrantAtom, listener),
      appAtomRegistry.subscribe(mobilePreferencesAtom, listener),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  },
  run: (request, signal) => runSpeech(request, signal),
};
