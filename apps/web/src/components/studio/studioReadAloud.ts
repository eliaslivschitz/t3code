import type { StudioReadAloud } from "@t3tools/client-runtime/studio/host";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  subscribeClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { readAloudController } from "../../speech/readAloud";

/** Browsers load their voices after the first time that somebody asks, and some have none. */
function loadVoices() {
  if (!("speechSynthesis" in window)) return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise<SpeechSynthesisVoice[]>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      speechSynthesis.removeEventListener("voiceschanged", done);
      resolve(speechSynthesis.getVoices());
    };
    const timer = setTimeout(done, 2_000);
    speechSynthesis.addEventListener("voiceschanged", done);
  });
}

/** What the studio page can see and change of how this browser reads replies aloud. */
export const studioReadAloud: StudioReadAloud = {
  read: async () => {
    await ensureClientSettingsHydrated();
    return getClientSettings().readAloud;
  },
  save: (readAloud) => updateClientSettings({ readAloud }),
  onChanged: subscribeClientSettings,
  voices: async () => (await loadVoices()).map((voice) => [voice.voiceURI, voice.name] as const),
  background: false,
  controller: readAloudController,
};
