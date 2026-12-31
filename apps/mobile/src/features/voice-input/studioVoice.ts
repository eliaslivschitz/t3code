import type { StudioVoice } from "@t3tools/client-runtime/studio/host";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { hasNativeHexPcmRecorder } from "../../native/hexPcmRecorder";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { chooseDraftCorrection, loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { drawnStepsAtom, hexConnectionAtom, phoneSteps, runsDrawnSteps } from "./phoneSteps";
import { runSpeech, voiceGrantAtom } from "./voiceDestination";

const saved = new Set<() => void>();

/** What the last dictation went on without, as long as the way is still the one that it took. */
function failures() {
  const { problems } = phoneSteps.getSnapshot();
  return problems && Equal.equals(problems.steps, appAtomRegistry.get(drawnStepsAtom))
    ? problems.list
    : [];
}
/** Whole percents, because it is told many times a second. */
function loading() {
  const { loading } = phoneSteps.getSnapshot();
  return loading === null ? null : Math.floor(loading * 100) / 100;
}
function onSteps(listener: () => void) {
  const now = () => [phoneSteps.getSnapshot().problems, loading()] as const;
  let before = now();
  return phoneSteps.subscribe(() => {
    const next = now();
    if (next.every((value, i) => value === before[i])) return;
    before = next;
    listener();
  });
}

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
      steps: runsDrawnSteps
        ? {
            failures: failures(),
            loading: loading(),
            hex: appAtomRegistry.get(hexConnectionAtom) !== null,
          }
        : null,
    };
  },
  save: async ({ correction }) => {
    if (correction !== undefined) chooseDraftCorrection(correction);
    for (const tell of saved) tell();
  },
  onChanged: (listener) => {
    saved.add(listener);
    const stops = [
      () => void saved.delete(listener),
      appAtomRegistry.subscribe(voiceGrantAtom, listener),
      appAtomRegistry.subscribe(mobilePreferencesAtom, listener),
      appAtomRegistry.subscribe(hexConnectionAtom, listener),
      onSteps(listener),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  },
  run: (request, signal) => runSpeech(request, signal),
  ...(runsDrawnSteps && {
    hear: (recording, signal) => phoneSteps.hear(recording, signal),
    openTrial: (input) => phoneSteps.open({ ...input, tried: true }),
  }),
};
