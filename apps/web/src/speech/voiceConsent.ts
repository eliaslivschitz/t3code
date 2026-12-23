import {
  activeAudioChoice as activeChoice,
  AudioChoice,
  type AudioDestination,
  AudioGrant as Grant,
  pendingAudioGrant as pendingGrant,
  VOICE_AUDIO_GRANT_STORAGE_KEY as AUDIO_KEY,
  voiceAudioGrantSavedKey as savedKey,
} from "@t3tools/client-runtime/voice-input";
import type { VoiceTranscriptionDestination } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { randomUUID } from "../lib/utils";
import {
  getLocalStorageItem,
  readLocalStorageValue,
  subscribeLocalStorageKey,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

export type { AudioDestination };

// Separate keys: a stale window saving ordinary preferences must not restore either grant.
const CLEANUP_KEY = "t3code:voice-cleanup-grant:v1";
const CORRECTION_KEY = "t3code:voice-draft-correction:v1";
const sameGrant = Schema.toEquivalence(Schema.NullOr(Grant));
const RAW_AUDIO_KEY = "t3code:voice-raw-audio:v1";
const RawAudioChoice = Schema.NullOr(Schema.Boolean);

/** Unset and false both dictate. Only unset still needs the first-use hint. */
export function useRawAudioChoice() {
  return useLocalStorage(RAW_AUDIO_KEY, null, RawAudioChoice);
}
export function readRawAudioChoice() {
  return readLocalStorageValue(RAW_AUDIO_KEY, null, RawAudioChoice);
}
const CleanupGrant = Schema.NullOr(Schema.String);
const decodeChoice = Schema.decodeSync(Schema.fromJsonString(AudioChoice));
const readChoice = () => readLocalStorageValue(AUDIO_KEY, null, AudioChoice);

function readSaveMarker(id: string | undefined) {
  try {
    return id ? window.localStorage.getItem(savedKey(id)) : null;
  } catch {
    return undefined;
  }
}

/** The destination in effect: `null` where nobody chose yet, `"off"` where dictation was turned off. */
export function readAudioChoice() {
  const choice = readChoice();
  return activeChoice(choice, readSaveMarker(pendingGrant(choice)?.id));
}
/** Hears every change of the choices that this file keeps, also one made in another tab. */
export function subscribeVoiceChoices(notify: () => void) {
  const markerKey = () => {
    const id = pendingGrant(readChoice())?.id;
    return id === undefined ? AUDIO_KEY : savedKey(id);
  };
  let stopMarker = subscribeLocalStorageKey(markerKey(), notify);
  const stops = [AUDIO_KEY, CLEANUP_KEY, CORRECTION_KEY, RAW_AUDIO_KEY].map((key) =>
    subscribeLocalStorageKey(key, () => {
      stopMarker();
      stopMarker = subscribeLocalStorageKey(markerKey(), notify);
      notify();
    }),
  );
  return () => {
    stopMarker();
    for (const stop of stops) stop();
  };
}

export function useAudioChoice() {
  const [choice] = useLocalStorage(AUDIO_KEY, null, AudioChoice);
  const id = pendingGrant(choice)?.id;
  const marker = useSyncExternalStore(
    (notify) => (id ? subscribeLocalStorageKey(savedKey(id), notify) : () => {}),
    () => readSaveMarker(id),
    () => undefined,
  );
  return activeChoice(choice, marker);
}

function replaceChoice(choice: AudioChoice, previous = readChoice()) {
  const old = pendingGrant(previous);
  writeLocalStorageValue(AUDIO_KEY, choice, null, AudioChoice);
  if (old && pendingGrant(getLocalStorageItem(AUDIO_KEY, AudioChoice))?.id !== old.id)
    window.localStorage.removeItem(savedKey(old.id));
}

export function chooseAudioDestination(destination: AudioDestination | null) {
  replaceChoice(destination ? { id: randomUUID(), destination } : "off");
}

export function pendingCloudAudioChoice(
  destination: Extract<VoiceTranscriptionDestination, { kind: "cloud" }>,
) {
  const choice = readChoice();
  const pending = { id: randomUUID(), destination };
  replaceChoice(
    { pending, previous: activeChoice(choice, readSaveMarker(pendingGrant(choice)?.id)) },
    choice,
  );
  // A late response can acknowledge only its own choice, never write the destination another tab picked.
  return () => {
    if (pendingGrant(readChoice())?.id === pending.id)
      writeLocalStorageValue(savedKey(pending.id), true, false, Schema.Boolean);
  };
}

// Bind this recording to this act of consent, even if the user later reselects the same destination.
export function bindAudioGrant(id: string) {
  try {
    let cachedRaw: string | null = null;
    let choice: AudioChoice = null;
    const current = () => {
      const raw = window.localStorage.getItem(AUDIO_KEY);
      if (raw !== cachedRaw) {
        choice = raw ? decodeChoice(raw) : null;
        cachedRaw = raw;
      }
      const active = activeChoice(choice, readSaveMarker(pendingGrant(choice)?.id));
      return active === "off" ? null : active;
    };
    const bound = current();
    if (bound?.id !== id) return () => false;
    return () => {
      try {
        return sameGrant(current(), bound);
      } catch {
        return false;
      }
    };
  } catch {
    return () => false;
  }
}

export function useCleanupGrant() {
  return useLocalStorage(CLEANUP_KEY, null, CleanupGrant)[0];
}
export function readCleanupGrant() {
  return readLocalStorageValue(CLEANUP_KEY, null, CleanupGrant);
}
export function chooseTranscriptCleanup(enabled: boolean) {
  writeLocalStorageValue(CLEANUP_KEY, enabled ? randomUUID() : null, null, CleanupGrant);
}

export function useDraftCorrectionGrant() {
  return useLocalStorage(CORRECTION_KEY, null, CleanupGrant)[0];
}
export function readDraftCorrectionGrant() {
  return readLocalStorageValue(CORRECTION_KEY, null, CleanupGrant);
}
export function chooseDraftCorrection(enabled: boolean) {
  writeLocalStorageValue(CORRECTION_KEY, enabled ? randomUUID() : null, null, CleanupGrant);
}
