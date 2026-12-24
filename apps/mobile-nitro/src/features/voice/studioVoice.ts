import type { StudioVoice } from "@t3tools/client-runtime/studio/host";

import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { runSpeech, voiceGrantAtom } from "../../state/voice.ts";

/** What the studio page can see of this device's dictation choices. */
export const studioVoice: StudioVoice = {
  read: async () => {
    const { dictationEnabled, rawAudioEnabled } = appAtomRegistry.get(preferencesAtom);
    const grant = appAtomRegistry.get(voiceGrantAtom);
    return {
      destination: dictationEnabled ? (grant?.destination ?? { kind: "device" }) : "off",
      // This app writes the words down when the recording ends, and leaves them as they came.
      live: false,
      corrects: "sound",
      correction: null,
      cleanup: null,
      attach: rawAudioEnabled === true,
      steps: null,
    };
  },
  onChanged: (listener) => {
    const stops = [
      appAtomRegistry.subscribe(voiceGrantAtom, listener),
      appAtomRegistry.subscribe(preferencesAtom, listener),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  },
  run: (request, signal) => runSpeech(request, signal),
};
