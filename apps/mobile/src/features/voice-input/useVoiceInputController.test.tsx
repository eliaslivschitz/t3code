import { act, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: { appVariant: "plus" } } } }));
vi.mock("gt-react-native", () => ({
  msg: (text: string) => text,
  useGT: () => (parts: TemplateStringsArray) => parts[0],
}));

vi.mock("expo", () => ({
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));

import type { DraftCorrectionEdit } from "@t3tools/client-runtime/voice-input";

const harness = vi.hoisted(() => ({
  session: null as import("./voiceInputSession").VoiceInputSession | null,
  hexLiveSession: { isActive: false, ownerBlurred: vi.fn() },
  correctionOwnerKey: null as string | null,
  correctionResetGeneration: null as number | null,
  correctionState: null as string | null,
  correctionPreview: null as {
    id: string;
    before: string;
    after: string;
    edits: readonly DraftCorrectionEdit[];
  } | null,
  undoCorrection: vi.fn(async () => true),
  dismissCorrection: vi.fn(),
  correctionResult: null as {
    state: string | null;
    preview: {
      id: string;
      before: string;
      after: string;
      edits: readonly DraftCorrectionEdit[];
    } | null;
    undoCorrection: () => Promise<boolean>;
    dismissCorrection: () => void;
  } | null,
}));

vi.mock("@react-navigation/native", () => ({
  createNavigationContainerRef: () => ({ getRootState: () => undefined, dispatch: () => {} }),
  StackActions: { pop: () => ({}), push: () => ({}) },
  useRoute: () => ({ key: "route-1", name: "Thread", params: undefined }),
  useFocusEffect: (callback: () => void | (() => void)) => useEffect(callback, [callback]),
}));
vi.mock("./keptRecordings", () => {
  const none: ReadonlyArray<never> = [];
  return {
    keptRecordings: { subscribe: () => () => {}, list: () => none },
    keptRecordingUri: () => "",
  };
});
vi.mock("./voiceDestination", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    voicePrewarmConnectionAtom: Atom.make(() => null),
    prewarmVoiceDestination: () => {},
  };
});
vi.mock("./VoiceInputProvider", () => ({
  useGlobalVoiceInput: () => {
    const session = harness.session!;
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
    return {
      ...snapshot,
      isAvailable: true,
      isBusy: false,
      correctionOwnerKey: harness.correctionOwnerKey,
      correctionResetGeneration: harness.correctionResetGeneration,
      correctionState: harness.correctionState,
      correctionPreview: harness.correctionPreview,
      undoCorrection: harness.undoCorrection,
      dismissCorrection: harness.dismissCorrection,
      session,
      hexLiveSession: harness.hexLiveSession,
    };
  },
}));

import { useVoiceInputController } from "./useVoiceInputController";
import { VoiceInputSession } from "./voiceInputSession";

function Composer(props: {
  readonly hidden: boolean;
  readonly ownerKey?: string;
  readonly resetGeneration?: number;
}) {
  const voiceInput = useVoiceInputController({
    ownerKey: props.ownerKey ?? "thread-1",
    label: "Thread",
    readDraftMessage: () => "",
    readResetGeneration: () => props.resetGeneration ?? 0,
    selection: { start: 0, end: 0 },
    hidden: props.hidden,
    onChangeDraftMessage: () => {},
    onChangeSelection: () => {},
  });
  useEffect(() => {
    harness.correctionResult = {
      state: voiceInput.correctionState,
      preview: voiceInput.correctionPreview,
      undoCorrection: voiceInput.undoCorrection,
      dismissCorrection: voiceInput.dismissCorrection,
    };
  }, [
    voiceInput.correctionState,
    voiceInput.correctionPreview,
    voiceInput.undoCorrection,
    voiceInput.dismissCorrection,
  ]);
  return null;
}

function setup() {
  harness.correctionOwnerKey = null;
  harness.correctionResetGeneration = null;
  harness.correctionState = null;
  harness.correctionPreview = null;
  harness.correctionResult = null;
  const session = new VoiceInputSession({
    recorder: {
      uri: "file:///voice.m4a",
      prepareToRecordAsync: async () => {},
      record: () => {},
      stop: async () => {},
    },
    getTranscriber: () => ({
      prepare: async () => ({ locale: "en-US", transcribe: async () => "" }),
    }),
    canStart: () => true,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: async () => {},
    deleteRecording: () => {},
    sampleRecording: () => null,
    publishAudioLevels: () => {},
    keepAwake: () => () => {},
  });
  harness.session = session;
  const root = createRoot(document.createElement("div"));
  return {
    isFocused: () => session.getSnapshot().focusedOwners.has("thread-1"),
    render: (hidden: boolean) => act(() => root.render(<Composer hidden={hidden} />)),
    renderOwner: (ownerKey: string, resetGeneration: number) =>
      act(() =>
        root.render(
          <Composer hidden={false} ownerKey={ownerKey} resetGeneration={resetGeneration} />,
        ),
      ),
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      session.dispose();
    },
  };
}

// GlobalVoiceInputControl hides its dictation pill while the recording owner is focused, so a
// composer that stays mounted under display: none (e.g. behind an agent question) must unfocus.
it("unfocuses a hidden composer so the global dictation controls can show", () => {
  using voice = setup();

  voice.render(false);
  expect(voice.isFocused()).toBe(true);

  voice.render(true);
  expect(voice.isFocused()).toBe(false);
  expect(harness.hexLiveSession.ownerBlurred).toHaveBeenCalledWith("thread-1");

  voice.render(false);
  expect(voice.isFocused()).toBe(true);
});

it("shows correction details only to their draft and reset generation and forwards undo/dismiss", async () => {
  using voice = setup();
  harness.undoCorrection.mockClear();
  harness.dismissCorrection.mockClear();
  harness.correctionOwnerKey = "thread-1";
  harness.correctionResetGeneration = 4;
  harness.correctionState = "applied";
  harness.correctionPreview = {
    id: "correction-1",
    before: "spoken",
    after: "corrected",
    edits: [{ start: 0, end: 6, replacement: "corrected" }],
  };

  voice.renderOwner("thread-1", 4);
  expect(harness.correctionResult).toMatchObject({
    state: "applied",
    preview: {
      id: "correction-1",
      before: "spoken",
      after: "corrected",
      edits: [{ start: 0, end: 6, replacement: "corrected" }],
    },
  });

  await expect(harness.correctionResult!.undoCorrection()).resolves.toBe(true);
  expect(harness.undoCorrection).toHaveBeenCalledWith("thread-1", "correction-1");
  harness.correctionResult!.dismissCorrection();
  expect(harness.dismissCorrection).toHaveBeenCalledWith("thread-1", "correction-1");

  voice.renderOwner("thread-2", 4);
  expect(harness.correctionResult).toMatchObject({ state: null, preview: null });

  voice.renderOwner("thread-1", 5);
  expect(harness.correctionResult).toMatchObject({ state: null, preview: null });
});
