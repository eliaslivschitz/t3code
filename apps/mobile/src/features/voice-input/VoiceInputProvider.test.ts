import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import type { HexLiveMobileRoute } from "./hexLiveMobileSession";

vi.mock("expo", () => ({
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-reanimated", () => ({ makeMutable: () => ({ set() {} }) }));
vi.mock("../showcase/nativeShowcaseScene", () => ({ getNativeShowcaseScene: () => null }));
vi.mock("expo-file-system", () => ({
  File: class {
    delete() {}
  },
}));
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: async () => {},
  deactivateKeepAwake: async () => {},
}));
const audioRecorder = vi.hoisted(() => vi.fn());
vi.mock("expo-audio", () => ({
  AudioModule: {
    AudioRecorder: function AudioRecorder() {
      return audioRecorder();
    },
  },
  RecordingPresets: { HIGH_QUALITY: { ios: {}, android: {} } },
  getRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  setAudioModeAsync: vi.fn(async () => {}),
  setIsAudioActiveAsync: async () => {},
}));
vi.mock("../../native/hexPcmRecorder", () => ({ createHexPcmRecorder: vi.fn() }));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return { mobilePreferencesAtom: Atom.make(AsyncResult.initial()) };
});
vi.mock("./phoneSteps", async () => {
  const { Atom } = await import("effect/reactivity");
  return { phoneStepsRouteAtom: Atom.make(null), phoneStepsTranscriberAtom: Atom.make(null) };
});
vi.mock("./voiceDestination", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    voiceGrantAtom: Atom.make(null),
    voiceRouteAtom: Atom.make(null),
    voiceHexLiveRouteAtom: Atom.make<HexLiveMobileRoute | null>(null),
  };
});

import { setAudioModeAsync } from "expo-audio";
import { Platform } from "react-native";
import { isAudioSessionHeld } from "../../lib/audioSession";
import { isForegroundHandoffActive } from "../../lib/foreground-handoff";
import type { MicrophoneEntry } from "../../lib/microphonePriority";
import { createHexPcmRecorder } from "../../native/hexPcmRecorder";
import { phoneStepsTranscriberAtom } from "./phoneSteps";
import type { VoiceTranscriber } from "@t3tools/client-runtime/voice-input";
import { mobilePreferencesAtom } from "../../state/preferences";
import { voiceInputAtom } from "./VoiceInputProvider";
import { createVoiceInputTarget } from "./voiceInputSession";
import { voiceHexLiveRouteAtom } from "./voiceDestination";

function setupLocalRecorder() {
  const setInput = vi.fn();
  audioRecorder.mockReturnValue({
    uri: "file:///voice.m4a",
    prepareToRecordAsync: async () => {},
    record() {},
    stop: async () => {},
    getStatus: () => ({
      canRecord: true,
      isRecording: false,
      durationMillis: 0,
      fileSize: 0,
      mediaServicesDidReset: false,
      url: null,
    }),
    addListener: () => ({ remove() {} }),
    getAvailableInputs: () => [{ uid: "iphone", name: "iPhone", type: "MicrophoneBuiltIn" }],
    setInput,
    release() {},
  });
  return setInput;
}

it("uses the loaded microphone order when recording starts", async () => {
  const registry = AtomRegistry.make();
  const preferences = mobilePreferencesAtom as Atom.Writable<
    AsyncResult.AsyncResult<{ microphones: ReadonlyArray<MicrophoneEntry> }>,
    AsyncResult.AsyncResult<{ microphones: ReadonlyArray<MicrophoneEntry> }>
  >;
  // Dictation cannot start until preferences load, so the order is always known by then.
  registry.set(
    preferences,
    AsyncResult.success({
      microphones: [
        { kind: "builtIn" },
        { kind: "wired" },
        { kind: "bluetooth" },
        { kind: "carPlay" },
      ],
    }),
  );
  const setInput = setupLocalRecorder();
  registry.set(phoneStepsTranscriberAtom as Atom.Writable<VoiceTranscriber | null>, {
    prepare: async () => ({ locale: "en-US", transcribe: async () => "" }),
  });
  const { session } = registry.get(voiceInputAtom);
  try {
    await session.start(createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }));
    expect(setAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsRecording: true, allowBluetoothRecording: false }),
    );
    expect(setInput).toHaveBeenCalledWith("iphone");
  } finally {
    await session.controller.stop();
    session.controller.cancel();
    registry.dispose();
  }
});

it("keeps Android file dictation on the native recorder and commits to the original draft", async () => {
  const registry = AtomRegistry.make();
  registry.set(
    mobilePreferencesAtom as Atom.Writable<AsyncResult.AsyncResult<{ microphones: [] }>>,
    AsyncResult.success({ microphones: [] }),
  );
  registry.set(phoneStepsTranscriberAtom as Atom.Writable<VoiceTranscriber | null>, {
    prepare: async () => ({ locale: "en-US", transcribe: async () => "after Home" }),
  });
  const frame = Promise.withResolvers<Uint8Array | null>();
  const start = vi.fn();
  const stop = vi.fn(async () => frame.resolve(null));
  vi.mocked(createHexPcmRecorder).mockReturnValueOnce({
    prepareToRecordAsync: async () => {},
    prepareVoiceMessageAsync: async () => "file:///assistant.m4a",
    start,
    stop,
    readFrame: () => frame.promise,
    getStatus: () => ({ isRecording: true, durationMillis: 900, metering: 0, canRecord: true }),
    cancel: async () => {},
    getAvailableInputs: () => [],
    setInput: async () => {},
    cancelInputSelection() {},
    release() {},
  });
  const commit = vi.fn();
  const os = Platform.OS;
  Object.assign(Platform, { OS: "android" });
  const { session } = registry.get(voiceInputAtom);
  try {
    await session.start({
      ...createVoiceInputTarget("draft", () => "", commit, { start: 0, end: 0 }),
      notification: { title: "Dictation", stop: "Stop", saving: "Saving" },
    });
    expect(start).toHaveBeenCalledOnce();
    await session.appMovedToBackground(true);
    expect(stop).not.toHaveBeenCalled();
    await session.controller.stop();
    expect(stop).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0]?.[0]).toBe("after Home");
  } finally {
    Object.assign(Platform, { OS: os });
    frame.resolve(null);
    session.controller.cancel();
    registry.dispose();
  }
});

it("holds back a restart until what was said is in its draft", async () => {
  const registry = AtomRegistry.make();
  registry.set(
    mobilePreferencesAtom as Atom.Writable<AsyncResult.AsyncResult<{ microphones: [] }>>,
    AsyncResult.success({ microphones: [] }),
  );
  const transcribing = Promise.withResolvers<void>();
  const transcript = Promise.withResolvers<string>();
  registry.set(phoneStepsTranscriberAtom as Atom.Writable<VoiceTranscriber | null>, {
    prepare: async () => ({
      locale: "en-US",
      transcribe: () => {
        transcribing.resolve();
        return transcript.promise;
      },
    }),
  });
  setupLocalRecorder();
  const commitDraft = vi.fn(() => expect(isForegroundHandoffActive()).toBe(true));
  const { session } = registry.get(voiceInputAtom);
  try {
    await session.start(
      createVoiceInputTarget("draft", () => "", commitDraft, { start: 0, end: 0 }),
    );
    const stopped = session.controller.stop();
    await transcribing.promise;
    // The microphone is free again, so nothing else tells that the words are still on their way.
    expect(isAudioSessionHeld()).toBe(false);
    expect(isForegroundHandoffActive()).toBe(true);
    transcript.resolve("spoken words");
    await stopped;
    expect(commitDraft).toHaveBeenCalledOnce();
    expect(isForegroundHandoffActive()).toBe(false);
  } finally {
    transcript.resolve("");
    session.controller.cancel();
    registry.dispose();
  }
});

it("keeps the local recording audio session when delayed Hex cancellation finishes", async () => {
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("test-environment");
  const base = { environmentId, label: "Test environment", httpBaseUrl: "http://example.test" };
  registry.set(voiceHexLiveRouteAtom as Atom.Writable<HexLiveMobileRoute | null>, {
    atOnce: false,
    canSend: () => true,
    prepared: {
      ...base,
      socketUrl: "ws://example.test",
      httpAuthorization: null,
      target: new PrimaryConnectionTarget({ ...base, wsBaseUrl: "ws://example.test" }),
    },
  });
  registry.set(
    mobilePreferencesAtom as Atom.Writable<AsyncResult.AsyncResult<{ microphones: [] }>>,
    AsyncResult.success({ microphones: [] }),
  );
  registry.set(phoneStepsTranscriberAtom as Atom.Writable<VoiceTranscriber | null>, {
    prepare: async () => ({ locale: "en-US", transcribe: async () => "" }),
  });
  setupLocalRecorder();
  const preparingHex = Promise.withResolvers<void>();
  const preparedHex = Promise.withResolvers<void>();
  const cancelHex = Promise.withResolvers<void>();
  vi.mocked(createHexPcmRecorder).mockReturnValue({
    prepareToRecordAsync: () => {
      preparingHex.resolve();
      return preparedHex.promise;
    },
    start() {},
    readFrame: async () => null,
    stop: async () => {},
    cancel: () => cancelHex.promise,
    getStatus: () => ({ canRecord: true, isRecording: false, durationMillis: 0, metering: -160 }),
    getAvailableInputs: () => [],
    setInput: async () => {},
    cancelInputSelection() {},
    release() {},
  });

  const { session, hexLiveSession } = registry.get(voiceInputAtom);
  try {
    const hexStarted = hexLiveSession.start({
      ownerKey: "draft",
      readText: () => "",
      readSelection: () => ({ start: 0, end: 0 }),
      readResetGeneration: () => 0,
      commitDraft() {},
    });
    await preparingHex.promise;
    hexLiveSession.cancel();
    await session.start(createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }));
    expect(session.getSnapshot().state.phase).toBe("recording");

    vi.mocked(setAudioModeAsync).mockClear();
    cancelHex.resolve();
    preparedHex.resolve();
    await hexStarted;
    expect(setAudioModeAsync).not.toHaveBeenCalledWith({ allowsRecording: false });

    await session.controller.stop();
    expect(setAudioModeAsync).toHaveBeenCalledWith({ allowsRecording: false });
  } finally {
    cancelHex.resolve();
    preparedHex.resolve();
    await session.controller.stop();
    session.controller.cancel();
    registry.dispose();
  }
});
