import { act, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("expo", () => ({
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));

const harness = vi.hoisted(() => ({
  session: null as import("./voiceInputSession").VoiceInputSession | null,
  hexLiveSession: { isActive: false },
  correctionOwnerKey: null as string | null,
  correctionResetGeneration: null as number | null,
  correctionState: null as string | null,
  correctionPreview: null as { before: string; after: string } | null,
  correctionResult: null as {
    state: string | null;
    preview: { before: string; after: string } | null;
  } | null,
}));

vi.mock("@react-navigation/native", () => ({
  createNavigationContainerRef: () => ({ getRootState: () => undefined, dispatch: () => {} }),
  StackActions: { pop: () => ({}), push: () => ({}) },
  useRoute: () => ({ key: "route-1", name: "Thread", params: undefined }),
  useFocusEffect: (callback: () => void | (() => void)) => useEffect(callback, [callback]),
}));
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
    };
  }, [voiceInput.correctionState, voiceInput.correctionPreview]);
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

  voice.render(false);
  expect(voice.isFocused()).toBe(true);
});

it("shows correction details only to their draft and reset generation", () => {
  using voice = setup();
  harness.correctionOwnerKey = "thread-1";
  harness.correctionResetGeneration = 4;
  harness.correctionState = "applied";
  harness.correctionPreview = { before: "spoken", after: "corrected" };

  voice.renderOwner("thread-1", 4);
  expect(harness.correctionResult).toEqual({
    state: "applied",
    preview: { before: "spoken", after: "corrected" },
  });

  voice.renderOwner("thread-2", 4);
  expect(harness.correctionResult).toEqual({ state: null, preview: null });

  voice.renderOwner("thread-1", 5);
  expect(harness.correctionResult).toEqual({ state: null, preview: null });
});
