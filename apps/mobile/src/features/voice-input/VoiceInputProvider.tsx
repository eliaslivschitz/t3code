import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { useMessages } from "gt-react-native";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AudioModule, RecordingPresets, type RecordingStatus } from "expo-audio";
import { File } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useCallback, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { makeMutable } from "react-native-reanimated";

import {
  type MicrophoneEntry,
  microphoneOrder,
  preferredMicrophoneInput,
  rememberMicrophones,
} from "../../lib/microphonePriority";
import { createHexPcmRecorder } from "../../native/hexPcmRecorder";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { getNativeShowcaseScene } from "../showcase/nativeShowcaseScene";
import {
  resolveVoiceInputState,
  voiceInputBlocksSubmission,
} from "@t3tools/client-runtime/voice-input";
import { keepThreadRecording } from "./liveDuplexAudio";
import { createLazyVoiceRecorder } from "./lazyVoiceRecorder";
import { voiceMessageRecorder } from "./voiceMessageRecorder";
import { HexLiveMobileSession } from "./hexLiveMobileSession";
import { VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { VoiceInputSession } from "./voiceInputSession";
import { createVoiceRecordingPermission } from "./voiceRecordingPermission";
import {
  drawnStepsAtom,
  phoneSteps,
  phoneStepsRouteAtom,
  phoneStepsTranscriberAtom,
} from "./phoneSteps";
import {
  voiceGrantAtom,
  voiceHexLiveRouteAtom,
  voiceRouteAtom,
  voiceSpeechStatusAtom,
} from "./voiceDestination";
import { subscribeAppActive } from "../../lib/appState";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";

// The native constructor expects platform-flattened options, as built by useAudioRecorder.
const { ios: IOS_RECORDING_OPTIONS, android: ANDROID_RECORDING_OPTIONS } =
  RecordingPresets.HIGH_QUALITY;
const VOICE_RECORDING_OPTIONS = {
  extension: RecordingPresets.HIGH_QUALITY.extension,
  sampleRate: RecordingPresets.HIGH_QUALITY.sampleRate,
  numberOfChannels: RecordingPresets.HIGH_QUALITY.numberOfChannels,
  bitRate: RecordingPresets.HIGH_QUALITY.bitRate,
  isMeteringEnabled: true,
  ...(Platform.OS === "ios" ? IOS_RECORDING_OPTIONS : ANDROID_RECORDING_OPTIONS),
};

function keepScreenAwake(tag: string): () => void {
  const activation = activateKeepAwakeAsync(tag);
  void activation.catch(() => {});
  // Release after activation settles, even if the recording ends immediately.
  return () => void activation.then(() => deactivateKeepAwake(tag)).catch(() => {});
}

export const deviceMicrophoneOrder = (saved?: ReadonlyArray<MicrophoneEntry>) =>
  microphoneOrder(saved, Platform.OS === "android" ? "android" : "ios");

export const rawAudioChoiceAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && preferences.value.dictationEnabled !== false
    ? preferences.value.rawAudioEnabled
    : false;
});

const dictationWantedAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && preferences.value.dictationEnabled !== false;
});
const dictationEnabledAtom = Atom.make((get) => {
  if (!get(dictationWantedAtom)) return false;
  const destination = get(voiceGrantAtom)?.destination;
  if (!destination) return true;
  if (destination.kind === "cloud") return false;
  const statusAtom = voiceSpeechStatusAtom(destination.environmentId);
  const result = get(statusAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  if (!status?.supported || status.state !== "missing-model") return status?.supported ?? true;
  if (!result.waiting) get.addFinalizer(subscribeAppActive(() => get.refresh(statusAtom)));
  return false;
});

/** Where words are written down while they are spoken: a computer with Hex, or the drawn way here. */
const liveRouteAtom = Atom.make((get) => get(voiceHexLiveRouteAtom) ?? get(phoneStepsRouteAtom));
export const liveAvailableAtom = Atom.make(
  (get) => get(dictationWantedAtom) && get(liveRouteAtom) !== null,
);

export const voiceInputAvailableAtom = Atom.make((get) => {
  if (!get(dictationEnabledAtom)) return false;
  if (getNativeShowcaseScene() !== null) return true;
  const route = get(voiceRouteAtom);
  if (route) return route.transcriber !== null;
  return get(phoneStepsTranscriberAtom) !== null;
});

/**
 * The app has one microphone and one dictation at a time, so the session
 * lives for the registry's lifetime rather than any screen's.
 */
export const voiceInputAtom = Atom.make((get) => {
  const registry = get.registry;
  // Mounted so the recorder can read known microphones synchronously.
  get.mount(mobilePreferencesAtom);
  const audioLevels = makeMutable<ReadonlyArray<number>>(
    Array<number>(VOICE_WAVEFORM_SAMPLE_COUNT).fill(0),
  );
  let keepAwakeSequence = 0;
  let releaseLegacyRecording: (() => Promise<void>) | null = null;
  let recordingMicrophoneOrder: ReadonlyArray<MicrophoneEntry> | null = null;
  let recording: VoiceInputSession | HexLiveMobileSession | undefined;
  let service: ReturnType<typeof keepThreadRecording> = null;
  const permission = createVoiceRecordingPermission(() => {
    void session.appMovedToBackground(!!service?.ready() && recording === session);
    hexLiveSession.appMovedToBackground(!!service?.ready() && recording === hexLiveSession);
  });
  // True only during acquire. The displaced token cancels synchronously, and that cancel
  // must not abort the recording that is taking the session from Hex.
  let handingOffRecording = false;
  const configureRecording = async () => {
    handingOffRecording = true;
    const token = acquireAudioSession("recording", () => {
      if (!handingOffRecording) session.controller.cancel();
      hexLiveSession.cancel();
    });
    handingOffRecording = false;
    try {
      const current = registry.get(mobilePreferencesAtom);
      const preferences = AsyncResult.isSuccess(current)
        ? current.value
        : await Effect.runPromise(
            AtomRegistry.getResult(registry, mobilePreferencesAtom).pipe(
              Effect.orElseSucceed(() => null),
            ),
          );
      recordingMicrophoneOrder = preferences
        ? deviceMicrophoneOrder(preferences.microphones)
        : null;
      const builtInMicFirst =
        Platform.OS === "ios" && recordingMicrophoneOrder?.[0]?.kind === "builtIn";
      // iOS doNotMix adds ~800 ms to AVAudioSession.setActive(true) even when idle.
      const activated = await activateAudioSession(token, {
        allowBluetoothRecording: !builtInMicFirst,
        mixWithOthers: Platform.OS === "ios",
      });
      if (!activated) {
        await releaseAudioSession(token).catch(() => {});
        throw new Error("Audio session displaced before recording activated.");
      }
      return () => releaseAudioSession(token);
    } catch (error) {
      await releaseAudioSession(token).catch(() => {});
      throw error;
    }
  };
  const selectInput = (
    inputs: ReadonlyArray<{ readonly uid: string; readonly name: string; readonly type: string }>,
  ) => {
    const known = recordingMicrophoneOrder;
    if (!known) return null;
    const order = rememberMicrophones(known, inputs);
    if (order !== known) {
      void runAtomCommand(registry, saveMobilePreferences, {
        transform: (current) => ({
          microphones: rememberMicrophones(deviceMicrophoneOrder(current.microphones), inputs),
        }),
      });
    }
    return preferredMicrophoneInput(inputs, order);
  };
  let supportsBackgroundRecording = false;
  const recorder = createLazyVoiceRecorder({
    getDestination: () => {
      if (session.getSnapshot().rawAudio) return "message";
      return Platform.OS === "android" && session.requestsBackgroundRecording
        ? "background-dictation"
        : "dictation";
    },
    create: (destination) => {
      // Expo pauses its recorder on Home even when our own microphone service is running.
      supportsBackgroundRecording = false;
      if (destination === "background-dictation") {
        const pcm = createHexPcmRecorder();
        const file = pcm && voiceMessageRecorder(pcm);
        if (file) {
          supportsBackgroundRecording = true;
          return file;
        }
      }
      if (destination === "message") {
        const pcm = createHexPcmRecorder();
        const message =
          pcm &&
          voiceMessageRecorder(
            pcm,
            (options) =>
              phoneSteps.open({
                ...options,
                steps: registry.get(drawnStepsAtom) ?? deviceDictationSteps(null),
                localOnly: true,
                previewAudio: true,
              }),
            (text) => session.showCaption(text),
            () => session.captionUnavailable(),
            (pcm) => session.keepPreview(pcm),
          );
        if (message) {
          supportsBackgroundRecording = true;
          return message;
        }
        session.captionUnavailable();
      }
      return new AudioModule.AudioRecorder(VOICE_RECORDING_OPTIONS);
    },
    onStatus: (status: RecordingStatus) => {
      session.controller.handleRecorderStatus({
        isFinished: status.isFinished,
        hasError: status.hasError || status.mediaServicesDidReset === true,
        error: status.error,
        url: status.url,
      });
    },
    selectInput,
  });
  const session: VoiceInputSession = new VoiceInputSession({
    recorder,
    recordingDurationMillis: () => recorder.getStatus()?.durationMillis,
    canStart: (rawAudio) =>
      rawAudio ? registry.get(rawAudioChoiceAtom) === true : registry.get(voiceInputAvailableAtom),
    getTranscriber: () => {
      const route = registry.get(voiceRouteAtom);
      if (route) return route.transcriber;
      return registry.get(phoneStepsTranscriberAtom);
    },
    requestPermission: permission.requestPermission,
    configureRecording: async () => {
      releaseLegacyRecording = await configureRecording();
    },
    releaseRecording: async () => {
      const release = releaseLegacyRecording;
      if (!release) return;
      await release();
      if (releaseLegacyRecording === release) releaseLegacyRecording = null;
    },
    deleteRecording: (uri) => new File(uri).delete(),
    sampleRecording: () => {
      const status = recorder.getStatus();
      return status?.isRecording
        ? { durationMillis: status.durationMillis, metering: status.metering }
        : null;
    },
    publishAudioLevels: (levels) => audioLevels.set(levels),
    keepAwake: () => keepScreenAwake(`voice-input:${++keepAwakeSequence}`),
  });
  const hexLiveSession = new HexLiveMobileSession({
    getRoute: () => registry.get(liveRouteAtom),
    requestPermission: async () => (await permission.requestPermission()).granted,
    configureRecording,
    selectInput: (inputs) => selectInput(inputs)?.uid ?? null,
    publishAudioLevels: (levels) => audioLevels.set(levels),
    keepAwake: () => keepScreenAwake(`hex-live:${++keepAwakeSequence}`),
  });
  // A restart into an update would lose what was said and is not in its draft yet.
  let endHandoff: (() => void) | undefined;
  const holdRestart = () => {
    if (
      [session, hexLiveSession].some((input) =>
        voiceInputBlocksSubmission(input.getSnapshot().state),
      )
    ) {
      endHandoff ??= beginForegroundHandoff();
    } else {
      endHandoff?.();
      endHandoff = undefined;
    }
  };
  const updateNotification = () => {
    const owner = hexLiveSession.notification
      ? hexLiveSession
      : supportsBackgroundRecording && session.notification
        ? session
        : undefined;
    if (!owner && recording) {
      const phase = recording.getSnapshot().state.phase;
      if (phase === "transcribing" || phase === "post-processing") {
        service?.save();
        return;
      }
    }
    if (owner === recording) return;
    service?.release();
    recording = owner;
    const next = owner?.notification;
    service = next
      ? keepThreadRecording(next, () => {
          if (hexLiveSession.notification === next) hexLiveSession.appMovedToBackground();
          if (session.notification === next) {
            void session.appMovedToBackground(true);
            void session.controller.stop();
          }
        })
      : null;
  };
  session.subscribe(updateNotification);
  hexLiveSession.subscribe(updateNotification);
  session.subscribe(holdRestart);
  hexLiveSession.subscribe(holdRestart);
  get.subscribe(voiceRouteAtom, () => {
    if (!session.getSnapshot().rawAudio) session.controller.cancel();
    hexLiveSession.cancel();
  });
  get.subscribe(liveRouteAtom, (route) => {
    if (!route && !hexLiveSession.hearsHere) hexLiveSession.cancel();
  });
  get.subscribe(rawAudioChoiceAtom, (enabled) => {
    const { rawAudio, state } = session.getSnapshot();
    if (!enabled && rawAudio && (state.phase === "preparing" || state.phase === "error")) {
      session.controller.cancel();
    }
  });
  get.subscribe(voiceInputAvailableAtom, (available) => {
    if (
      !available &&
      !session.getSnapshot().rawAudio &&
      session.controller.currentState.phase === "preparing"
    ) {
      session.controller.cancel();
    }
  });
  get.addFinalizer(() => {
    permission.dispose();
    service?.release();
    service = null;
    hexLiveSession.dispose();
    session.dispose();
    endHandoff?.();
    recorder.release();
  });
  return { session, hexLiveSession, audioLevels };
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:voice-input"));

export function useGlobalVoiceInput() {
  const { session, hexLiveSession, audioLevels } = useAtomValue(voiceInputAtom);
  const isTranscriberAvailable = useAtomValue(voiceInputAvailableAtom);
  const isHexLiveAvailable = useAtomValue(liveAvailableAtom);
  const batchSnapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const hexSnapshot = useSyncExternalStore(hexLiveSession.subscribe, hexLiveSession.getSnapshot);
  const hexActive = hexSnapshot.state.phase !== "idle";
  const activeState = hexActive ? hexSnapshot.state : batchSnapshot.state;
  const activeOwnerKey = hexActive ? hexSnapshot.ownerKey : batchSnapshot.ownerKey;
  const activeLabel = hexActive ? hexSnapshot.label : batchSnapshot.label;
  const activeElapsedSeconds = hexActive
    ? hexSnapshot.elapsedSeconds
    : batchSnapshot.elapsedSeconds;
  const m = useMessages();
  return {
    ...batchSnapshot,
    state: resolveVoiceInputState(activeState, m),
    ownerKey: activeOwnerKey,
    label: activeLabel,
    elapsedSeconds: activeElapsedSeconds,
    ownerFocused: activeOwnerKey !== null && batchSnapshot.focusedOwners.has(activeOwnerKey),
    isAvailable: isTranscriberAvailable || isHexLiveAvailable,
    canRetry: !hexActive && !batchSnapshot.rawAudio && isTranscriberAvailable,
    openDraft: () => (hexActive ? hexLiveSession : session).openDraft(),
    isHexLiveAvailable,
    isHexLiveActive: hexActive,
    heldPreview: hexActive ? hexSnapshot.preview : undefined,
    correctionState:
      hexSnapshot.correctionState && hexSnapshot.correctionState !== "skipped"
        ? hexSnapshot.correctionState
        : null,
    correctionOwnerKey: hexSnapshot.correctionOwnerKey ?? null,
    correctionResetGeneration: hexSnapshot.correctionResetGeneration ?? null,
    correctionPreview: hexSnapshot.correctionPreview ?? null,
    undoCorrection: useCallback(
      (ownerKey: string, correctionId: string) =>
        hexLiveSession.undoCorrection(ownerKey, correctionId),
      [hexLiveSession],
    ),
    dismissCorrection: useCallback(
      (ownerKey?: string | null, correctionId?: string | null) =>
        hexLiveSession.dismissCorrection(ownerKey, correctionId),
      [hexLiveSession],
    ),
    audioLevels,
    isBusy: voiceInputBlocksSubmission(activeState),
    session,
    hexLiveSession,
    stop: () => {
      if (hexLiveSession.isActive) {
        void hexLiveSession.stop();
      } else {
        session.controller.stop();
      }
    },
    cancel: useCallback(() => {
      if (hexLiveSession.isActive || hexSnapshot.state.phase === "error") {
        hexLiveSession.cancel();
        return;
      }
      if (
        batchSnapshot.state.phase === "error" &&
        session.getSnapshot().state !== batchSnapshot.state
      )
        return;
      session.cancel(batchSnapshot.ownerKey);
    }, [
      batchSnapshot.ownerKey,
      batchSnapshot.state,
      hexLiveSession,
      hexSnapshot.state.phase,
      session,
    ]),
  };
}
