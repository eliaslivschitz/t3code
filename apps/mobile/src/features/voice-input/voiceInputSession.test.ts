import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createFloatingDictation,
  type PreparedVoiceTranscription,
} from "@t3tools/client-runtime/voice-input";
import { resetVoiceInputGlobalsForTests } from "../../../../../packages/client-runtime/src/voice-input/controller";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";

const audio = vi.hoisted(() => ({
  setMode: vi.fn(async (_mode: unknown) => {}),
  setActive: vi.fn(async (_active: boolean) => {}),
}));
vi.mock("expo-audio", () => ({
  AudioModule: {},
  setAudioModeAsync: audio.setMode,
  setIsAudioActiveAsync: audio.setActive,
}));

import {
  createVoiceInputTarget,
  STORAGE_LOW,
  VoiceInputSession,
  type VoiceInputSessionDependencies,
  type VoiceInputTarget,
  type VoiceRecordingSample,
} from "./voiceInputSession";

function createSession(
  overrides?: Partial<
    Pick<
      VoiceInputSessionDependencies,
      | "canStart"
      | "configureRecording"
      | "deleteRecording"
      | "isStorageLow"
      | "keepRecording"
      | "releaseRecording"
      | "sampleRecording"
    >
  >,
) {
  const releaseKeepAwake = vi.fn();
  const keepAwake = vi.fn(() => releaseKeepAwake);
  const publishAudioLevels = vi.fn();
  const recorder = {
    uri: "file:///voice.m4a",
    prepareToRecordAsync: vi.fn(async () => {}),
    record: vi.fn(),
    stop: vi.fn(async () => {}),
  };
  const prepare = vi.fn(async (): Promise<PreparedVoiceTranscription> => ({
    locale: "en-US",
    transcribe: async () => "spoken text",
  }));
  const session = new VoiceInputSession({
    recorder,
    canStart: () => true,
    getTranscriber: () => ({ prepare }),
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => {},
    releaseRecording: vi.fn(async () => {}),
    deleteRecording: vi.fn(),
    sampleRecording: () => null,
    publishAudioLevels,
    keepAwake,
    ...overrides,
  });
  return { session, recorder, prepare, keepAwake, releaseKeepAwake, publishAudioLevels };
}

describe("global voice input", () => {
  beforeEach(() => resetVoiceInputGlobalsForTests());

  it("never inserts a late transcript into the next external editor", async () => {
    const { session, prepare } = createSession();
    const waiting = Promise.withResolvers<string>();
    const transcribing = Promise.withResolvers<void>();
    prepare.mockResolvedValueOnce({
      locale: "en-US",
      transcribe: () => {
        transcribing.resolve();
        return waiting.promise;
      },
    });
    let started: Promise<void> | undefined;
    let stopped: Promise<void> | undefined;
    const update = vi.fn();
    const release = vi.fn();
    const bridge = createFloatingDictation({
      session: () => ({
        subscribe: session.subscribe,
        getSnapshot: session.getSnapshot,
        start: (target) => (started = session.start(target)),
        stop: () => {
          stopped = session.controller.stop();
        },
        cancel: (key) => session.cancel(key),
        release,
      }),
      describe: (state) => state.phase,
      update,
    });
    bridge.receive("old", "start");
    await started;
    bridge.receive("old", "stop");
    await transcribing.promise;
    bridge.receive("old", "cancel");
    expect(release).toHaveBeenCalledWith("floating:old");
    waiting.resolve("private words");
    await stopped;
    bridge.receive("new", "start");
    await started;
    bridge.receive("old", "stop");
    expect(session.getSnapshot().state.phase).toBe("recording");
    bridge.receive("new", "stop");
    await stopped;
    expect(update.mock.calls.filter(([, phase]) => phase === "idle")).toEqual([
      ["new", "idle", "spoken text"],
    ]);
    bridge.dispose();
    expect(release.mock.calls).toEqual([["floating:old"], ["floating:new"]]);
  });

  it("protects recording from inline playback and releases its session after complete", async () => {
    const pause = vi.fn();
    const playback = acquireAudioSession("playback", pause);
    await activateAudioSession(playback);
    let recording!: ReturnType<typeof acquireAudioSession>;
    const { session, recorder } = createSession({
      configureRecording: async () => {
        recording = acquireAudioSession("recording");
        try {
          await activateAudioSession(recording, { allowBluetoothRecording: false });
        } catch (error) {
          await releaseAudioSession(recording);
          throw error;
        }
      },
      releaseRecording: () => releaseAudioSession(recording),
    });

    await session.start(createVoiceInputTarget("first", () => "", vi.fn(), { start: 0, end: 0 }));
    expect(audio.setMode).toHaveBeenCalledWith(
      expect.objectContaining({ allowsRecording: true, allowBluetoothRecording: false }),
    );
    expect(pause).toHaveBeenCalledOnce();
    expect(isAudioSessionOwner(playback)).toBe(false);
    expect(recorder.record).toHaveBeenCalledOnce();
    expect(session.controller.currentState.phase).toBe("recording");
    audio.setMode.mockClear();
    audio.setActive.mockClear();
    await releaseAudioSession(playback);
    const blockedPlayback = acquireAudioSession("playback");
    expect(await activateAudioSession(blockedPlayback)).toBe(false);
    await releaseAudioSession(blockedPlayback);
    expect(audio.setMode).not.toHaveBeenCalled();
    expect(audio.setActive).not.toHaveBeenCalled();
    expect(isAudioSessionOwner(recording)).toBe(true);
    await session.controller.stop();
    expect(audio.setActive).toHaveBeenLastCalledWith(false);
    expect(isAudioSessionOwner(recording)).toBe(false);
    const replay = acquireAudioSession("playback");
    expect(await activateAudioSession(replay)).toBe(true);
    expect(audio.setMode).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ allowBluetoothRecording: false }),
    );
    expect(audio.setActive).toHaveBeenLastCalledWith(true);
    await releaseAudioSession(replay);
    vi.clearAllMocks();
  });

  it.each([{ selection: { start: 6, end: 6 }, expected: "hello spoken text world", cursor: 18 }])(
    "keeps the starting selection $selection after navigation",
    async ({ selection, expected, cursor }) => {
      const { session } = createSession();
      const commit = vi.fn();
      await session.start(createVoiceInputTarget("first", () => "hello world", commit, selection));
      await session.start(
        createVoiceInputTarget("second", () => "other prompt", vi.fn(), { start: 12, end: 12 }),
      );
      await session.controller.stop();
      expect(commit).toHaveBeenCalledWith(
        expected,
        {
          start: cursor,
          end: cursor,
        },
        expect.any(Function),
      );
    },
  );

  it("appends to the starting draft after its screen leaves and another draft opens", async () => {
    const { session, recorder } = createSession();
    const drafts = new Map([
      ["first", "original prompt"],
      ["second", "other prompt"],
    ]);
    let visibleDraft = "first";
    const targetKey = visibleDraft;
    await session.start(
      createVoiceInputTarget(
        targetKey,
        () => drafts.get(targetKey) ?? null,
        (text) => drafts.set(targetKey, text),
        { start: 15, end: 15 },
      ),
    );
    visibleDraft = "second";
    expect(session.controller.currentState.phase).toBe("recording");
    expect(session.getSnapshot().draftHadText).toBe(true);
    expect(recorder.stop).not.toHaveBeenCalled();
    await session.controller.stop();

    expect(drafts.get("first")).toBe("original prompt spoken text");
    expect(session.getSnapshot().draftHadText).toBe(true);
    expect(drafts.get(visibleDraft)).toBe("other prompt");
    expect(session.controller.currentState.phase).toBe("idle");

    await session.start(createVoiceInputTarget("second", () => " ", vi.fn(), { start: 1, end: 1 }));
    expect(session.getSnapshot().draftHadText).toBe(false);
    session.cancel("second");
  });

  it.each(["changed", "removed"] as const)(
    "does not overwrite a %s starting draft",
    async (change) => {
      const { session } = createSession();
      let text: string | null = "first";
      const commit = vi.fn();
      await session.start(
        createVoiceInputTarget("first", () => text, commit, { start: 5, end: 5 }),
      );
      text = change === "removed" ? null : "edited prompt";
      await session.controller.stop();
      expect(commit).not.toHaveBeenCalled();
      expect(session.controller.currentState.error).toContain("draft changed");
    },
  );

  it.each([false, true])("keeps edits made during dictation (draft reset: %s)", async (reset) => {
    const { session } = createSession();
    let text = "";
    let generation = 0;
    const commit = vi.fn<VoiceInputTarget["commitDraft"]>();
    await session.start({
      ...createVoiceInputTarget(
        "first",
        () => text,
        commit,
        () => ({
          start: text.length,
          end: text.length,
        }),
      ),
      readResetGeneration: () => generation,
    });
    text = "typed";
    if (reset) generation++;
    await session.controller.stop();
    if (reset) expect(commit).not.toHaveBeenCalled();
    else {
      expect(commit).toHaveBeenCalledWith(
        "typed spoken text",
        { start: 17, end: 17 },
        expect.any(Function),
      );
      const rebase = commit.mock.calls[0]![2]!;
      expect(
        rebase({ ownerKey: "first", text: "typed!", selection: { start: 1, end: 6 } }),
      ).toEqual({
        kind: "commit",
        text: "typed! spoken text",
        selection: { start: 1, end: 6 },
        range: { start: 6, end: 18 },
      });
    }
  });

  it("reconciles a native edit from the reopened draft until native acknowledges the transcript", async () => {
    const { session } = createSession();
    let text = "";
    session.setOwnerFocused("first", true);
    await session.start({
      ...createVoiceInputTarget(
        "first",
        () => text,
        (next) => {
          text = next;
        },
        { start: 0, end: 0 },
      ),
      readResetGeneration: () => 4,
    });
    session.setOwnerFocused("first", false);
    session.setOwnerFocused("first", true);
    const editor = session.dictationEditFor("first");
    text = "typed";
    await session.controller.stop();
    expect(text).toBe("typed spoken text");
    const id = editor.idFor(text);
    expect(id).toBeDefined();
    const edit = { value: "typed!", selection: { start: 6, end: 6 }, dictationId: 0 };
    expect(session.dictationEditFor("other").rebase(edit)).toBeUndefined();
    const merged = editor.rebase(edit);
    expect(merged?.value).toBe("typed! spoken text");
    text = merged!.value;
    expect(editor.idFor(text)).toBe(id);
    expect(editor.rebase({ ...edit, value: text + "!", dictationId: id! })).toBeUndefined();
    expect(editor.idFor(text)).toBeUndefined();
  });

  it("abandons a prepared recorder when dictation was disabled during startup", async () => {
    let enabled = true;
    const releaseRecording = vi.fn(async () => {});
    const { session, recorder } = createSession({ canStart: () => enabled, releaseRecording });
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    recorder.prepareToRecordAsync.mockImplementationOnce(() => {
      preparing.resolve();
      return prepared.promise;
    });
    const target = createVoiceInputTarget("first", () => "", vi.fn(), { start: 0, end: 0 });
    const starting = session.start(target);
    await preparing.promise;
    enabled = false;
    prepared.resolve();
    await starting;
    expect(recorder.record).not.toHaveBeenCalled();
    expect(releaseRecording).toHaveBeenCalledOnce();
    expect(session.getSnapshot().state.phase).toBe("idle");

    enabled = true;
    await session.start(target);
    expect(recorder.record).toHaveBeenCalledOnce();
    await session.controller.stop();
  });

  it.each([false, true])(
    "can stop while disabled but only retries after re-enabling dictation (raw audio %s)",
    async (rawAudio) => {
      let enabled = true;
      const { session, recorder, prepare } = createSession({ canStart: () => enabled });
      const transcribe = vi
        .fn<PreparedVoiceTranscription["transcribe"]>()
        .mockRejectedValue(new Error("Transcription failed"));
      prepare.mockResolvedValue({ locale: "en-US", transcribe });
      const target = {
        ...createVoiceInputTarget("first", () => "", vi.fn(), { start: 0, end: 0 }),
        recordingHandler: rawAudio
          ? async () => {
              throw new Error("Recording failed");
            }
          : null,
      };
      await session.start(target);
      enabled = false;
      await session.controller.stop();
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(session.getSnapshot().state.phase).toBe("error");

      await session.retry();
      await session.start(target);
      expect(recorder.record).toHaveBeenCalledOnce();
      expect(transcribe).toHaveBeenCalledTimes(rawAudio ? 0 : 1);
      expect(session.getSnapshot().state.phase).toBe("error");

      enabled = true;
      await session.retry();
      expect(recorder.record).toHaveBeenCalledOnce();
      if (rawAudio) {
        // A failed raw recording is never kept: the next start records again.
        await session.start(target);
        expect(recorder.record).toHaveBeenCalledTimes(2);
      } else {
        expect(transcribe).toHaveBeenCalledTimes(2);
      }
      session.cancel("first");
    },
  );

  it("finishes the original draft at the recording limit while it is off screen", async () => {
    const { session, recorder } = createSession();
    const commit = vi.fn();
    await session.start(
      createVoiceInputTarget("first", () => "first", commit, { start: 5, end: 5 }),
    );
    await session.controller.handleRecorderStatus({
      isFinished: true,
      hasError: false,
      error: null,
      url: recorder.uri,
    });
    expect(commit).toHaveBeenCalledWith(
      "first spoken text",
      { start: 17, end: 17 },
      expect.any(Function),
    );
    expect(session.controller.currentState.phase).toBe("idle");
  });

  it.each(["spoken", "silent", "cancelled", "left"] as const)(
    "sends a dictated draft only once the transcript lands (%s)",
    async (outcome) => {
      const { session, prepare } = createSession();
      let finishTranscript!: (text: string) => void;
      const transcribing = new Promise<void>((started) =>
        prepare.mockResolvedValueOnce({
          locale: "en-US",
          transcribe: () =>
            new Promise<string>((resolve) => {
              finishTranscript = resolve;
              started();
            }),
        }),
      );
      let draft = "hello";
      const sentDrafts: string[] = [];
      await session.start(
        createVoiceInputTarget(
          "first",
          () => draft,
          (text) => (draft = text),
          {
            start: 5,
            end: 5,
          },
        ),
      );
      expect(session.queueSend("other", () => sentDrafts.push(draft))).toBe(false);
      expect(session.queueSend("first", () => sentDrafts.push(draft))).toBe(true);
      expect(session.getSnapshot().pendingSendOwnerKey).toBe("first");
      await transcribing;
      const settled = new Promise<void>((resolve) =>
        session.subscribe(() => {
          if (!["transcribing", "post-processing"].includes(session.getSnapshot().state.phase)) {
            resolve();
          }
        }),
      );
      if (outcome === "cancelled") session.cancel("first");
      // Leaving the draft's screen drops the queued send but keeps the transcript.
      if (outcome === "left") session.setOwnerFocused("first", false);
      finishTranscript(outcome === "silent" ? "" : "spoken text");
      await settled;

      const transcribed = outcome === "spoken" || outcome === "left";
      expect(sentDrafts).toEqual(outcome === "spoken" ? ["hello spoken text"] : []);
      expect(draft).toBe(transcribed ? "hello spoken text" : "hello");
      expect(session.getSnapshot().pendingSendOwnerKey).toBeNull();
    },
  );

  it.each(["attached", "cancelled", "failed", "left", "background"] as const)(
    "sends only the draft that received the recording (%s)",
    async (outcome) => {
      const { session, recorder } = createSession();
      const send = vi.fn();
      const saving = Promise.withResolvers<void>();
      const saved = Promise.withResolvers<void>();
      await session.start({
        ...createVoiceInputTarget("first", () => "caption", vi.fn(), { start: 7, end: 7 }),
        recordingHandler: async () => {
          saving.resolve();
          await saved.promise;
          if (outcome === "failed") throw new Error("Recording failed");
          if (outcome === "cancelled") return "cancelled" as const;
        },
      });
      expect(session.queueSend("first", send)).toBe(true);
      expect(session.queueSend("first", send)).toBe(false);
      await saving.promise;
      expect(send).not.toHaveBeenCalled();
      if (outcome === "left") session.setOwnerFocused("first", false);
      if (outcome === "background") {
        expect(session.getSnapshot().pendingSendOwnerKey).toBe("first");
        await session.appMovedToBackground(true);
        expect(session.getSnapshot().pendingSendOwnerKey).toBeNull();
      }
      const settled = new Promise<void>((resolve) =>
        session.subscribe(() => {
          if (session.getSnapshot().state.phase !== "transcribing") resolve();
        }),
      );
      saved.resolve();
      await settled;
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledTimes(outcome === "attached" ? 1 : 0);
      expect(session.getSnapshot().pendingSendOwnerKey).toBeNull();
    },
  );

  it.each([true, false])(
    "preserves the voice message and caption after Home (service ready: %s)",
    async (ready) => {
      const { session, recorder, prepare } = createSession();
      const commit = vi.fn();
      const attach = vi.fn(async () => {});
      await session.start({
        ...createVoiceInputTarget("draft", () => "typed", commit, { start: 5, end: 5 }),
        recordingHandler: attach,
      });
      session.showCaption("בוקר טוב");
      expect(session.getSnapshot().caption).toBe("בוקר טוב");
      await session.appMovedToBackground(ready);
      if (ready) {
        expect(recorder.stop).not.toHaveBeenCalled();
        expect(session.getSnapshot().state.phase).toBe("recording");
        await session.controller.stop();
      }
      expect(attach).toHaveBeenCalledWith(recorder.uri, expect.anything(), "בוקר טוב");
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(prepare).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      session.showCaption("late");
      expect(session.getSnapshot().state.phase).toBe("idle");
      expect(session.getSnapshot().caption).toBeUndefined();
    },
  );

  it("keeps a manual voice edit when late captions arrive and resets on the next recording", async () => {
    const { session, recorder } = createSession();
    const attach = vi.fn(async () => {});
    const target = {
      ...createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }),
      recordingHandler: attach,
    };
    await session.start(target);
    session.showCaption("original");
    session.editCaption("other");
    expect(session.getSnapshot().caption).toBe("original");
    session.editCaption("draft");
    session.showCaption("late");
    expect(session.getSnapshot().caption).toBeUndefined();
    await session.controller.stop();
    expect(attach).toHaveBeenCalledWith(recorder.uri, expect.anything(), "");
    await session.start(target);
    session.showCaption("next");
    expect(session.getSnapshot().caption).toBe("next");
    await session.controller.stop();
  });

  it("attaches the final words returned while the recorder is stopping", async () => {
    const { session, recorder } = createSession();
    const preview = Uint8Array.of(12, 15);
    recorder.stop.mockImplementationOnce(async () => {
      session.showCaption("מילים אחרונות");
      session.keepPreview(preview);
    });
    const attach = vi.fn(async () => {});
    await session.start({
      ...createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }),
      recordingHandler: attach,
    });
    await session.controller.stop();
    expect(attach).toHaveBeenCalledWith(recorder.uri, expect.anything(), "מילים אחרונות", preview);
  });

  it("holds the screen awake and meters only while recording", async () => {
    vi.useFakeTimers();
    try {
      let sample: VoiceRecordingSample = { durationMillis: 0, metering: -100 };
      const { session, keepAwake, releaseKeepAwake, publishAudioLevels } = createSession({
        sampleRecording: () => sample,
      });
      const snapshots: number[] = [];
      session.subscribe(() => snapshots.push(session.getSnapshot().elapsedSeconds));

      await session.start(
        createVoiceInputTarget("first", () => "first", vi.fn(), { start: 5, end: 5 }),
      );
      expect(session.getSnapshot().state.phase).toBe("recording");
      expect(keepAwake).toHaveBeenCalledTimes(1);
      // Silence on a silent history publishes nothing.
      expect(publishAudioLevels).not.toHaveBeenCalled();

      sample = { durationMillis: 2_400, metering: 0 };
      vi.advanceTimersByTime(80);
      expect(session.getSnapshot().elapsedSeconds).toBe(2);
      expect(publishAudioLevels).toHaveBeenLastCalledWith(expect.arrayContaining([1]));

      await session.controller.stop();
      expect(releaseKeepAwake).toHaveBeenCalledTimes(1);
      const publishedLevels = publishAudioLevels.mock.calls.length;
      const publishedSnapshots = snapshots.length;
      vi.advanceTimersByTime(800);
      expect(publishAudioLevels).toHaveBeenCalledTimes(publishedLevels);
      expect(snapshots).toHaveLength(publishedSnapshots);
      // The finished recording's time stays readable until the next one starts.
      expect(session.getSnapshot().elapsedSeconds).toBe(2);

      sample = { durationMillis: 0, metering: -100 };
      await session.start(
        createVoiceInputTarget("first", () => "first", vi.fn(), { start: 5, end: 5 }),
      );
      expect(session.getSnapshot().elapsedSeconds).toBe(0);
      expect(publishAudioLevels).toHaveBeenLastCalledWith(expect.not.arrayContaining([1]));
      expect(keepAwake).toHaveBeenCalledTimes(2);
      session.dispose();
      expect(releaseKeepAwake).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a dictation whose transcription failed and retries the same audio", async () => {
    const deleteRecording = vi.fn();
    const { session, recorder, prepare } = createSession({ deleteRecording });
    const transcribe = vi
      .fn<PreparedVoiceTranscription["transcribe"]>()
      .mockRejectedValueOnce(new Error("Voice transcription failed."))
      .mockResolvedValue("spoken text");
    // The environment transcriber's start resolves null: the whole file is sent after Stop.
    prepare.mockResolvedValue({ locale: "en-US", start: async () => null, transcribe });
    const commit = vi.fn();
    await session.start(createVoiceInputTarget("draft", () => "", commit, { start: 0, end: 0 }));
    await session.controller.stop();
    expect(session.controller.currentState.phase).toBe("error");
    expect(deleteRecording).not.toHaveBeenCalled();

    await session.retry();
    expect(recorder.record).toHaveBeenCalledOnce();
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("ends safely when storage is almost full, and names the thread it recorded for", async () => {
    vi.useFakeTimers();
    try {
      const keepRecording = vi.fn();
      const deleteRecording = vi.fn();
      const isStorageLow = vi.fn(() => false);
      const { session } = createSession({
        keepRecording,
        deleteRecording,
        isStorageLow,
        sampleRecording: () => ({ durationMillis: 1_000, metering: undefined }),
      });
      const target = {
        ...createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }),
        label: "Release notes",
      };
      await session.start(target);
      session.setInBackground(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(session.controller.currentState.phase).toBe("recording");
      isStorageLow.mockReturnValue(true);
      session.cancel("draft");

      await session.start(target);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(session.controller.currentState).toMatchObject({ phase: "error", error: STORAGE_LOW });
      // The next dictation takes over before the first recording is let go of.
      await session.start(createVoiceInputTarget("other", () => "", vi.fn(), { start: 0, end: 0 }));
      expect(keepRecording).toHaveBeenCalledWith("file:///voice.m4a", "draft");
      expect(session.labelOf("draft")).toBe("Release notes");
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells about a silent microphone and keeps the recording as it is", async () => {
    vi.useFakeTimers();
    try {
      let durationMillis = 0;
      let metering = -160;
      const { session, recorder } = createSession({
        sampleRecording: () => ({ durationMillis: (durationMillis += 80), metering }),
      });
      await session.start(createVoiceInputTarget("draft", () => "", vi.fn(), { start: 0, end: 0 }));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(session.getSnapshot().silentMicrophone).toBe(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(session.getSnapshot()).toMatchObject({
        silentMicrophone: true,
        state: { phase: "recording" },
      });
      expect(recorder.prepareToRecordAsync).toHaveBeenCalledOnce();
      metering = -50;
      await vi.advanceTimersByTimeAsync(200);
      expect(session.getSnapshot().silentMicrophone).toBe(false);
      metering = -160;
      await vi.advanceTimersByTimeAsync(70_000);
      expect(session.getSnapshot().silentMicrophone).toBe(true);
      await session.controller.stop();
      expect(session.getSnapshot().silentMicrophone).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts screenshots between the words of a recording, and removes them when it is cancelled", async () => {
    vi.useFakeTimers({ now: 100_000, toFake: ["Date"] });
    try {
      const { session, prepare } = createSession({
        sampleRecording: () => ({ durationMillis: 10_000, metering: undefined }),
      });
      const transcribeParts = vi.fn(async () => ["look at", "this button", "please"]);
      prepare.mockResolvedValue({ locale: "en-US", transcribe: async () => "", transcribeParts });
      const remove = vi.fn();
      const inDraft = new Set<string>();
      const commit = vi.fn<VoiceInputTarget["commitDraft"]>();
      const target: VoiceInputTarget = {
        ...createVoiceInputTarget("draft", () => "", commit, { start: 0, end: 0 }),
        pictures: {
          directory: () => "file:///pictures",
          room: () => 5,
          add: ({ picture: id, uri, sizeBytes }) => {
            inDraft.add(id);
            return {
              attachment: {
                id,
                type: "image",
                name: id,
                mimeType: "image/jpeg",
                sizeBytes,
                fileUri: uri,
                previewUri: uri,
              },
              reference: `[${id}]`,
            };
          },
          has: ({ attachment }) => inDraft.has(attachment.id),
          remove,
        },
      };
      const taken = { picture: "A", uri: "file:///A.jpg", sizeBytes: 1, held: true };

      await session.start(target);
      session.addPicture({ ...taken, atMillis: 95_000 });
      // If the app ends now, the picture is in the draft already.
      expect([...inDraft]).toEqual(["A"]);
      session.releasePicture("A", 98_000);
      session.addPicture({ ...taken, picture: "B", held: false, atMillis: 99_000 });
      inDraft.delete("B");
      await session.controller.stop();
      expect(transcribeParts).toHaveBeenCalledWith(
        "file:///voice.m4a",
        expect.objectContaining({ cutsMillis: [5_000, 8_000] }),
      );
      expect(commit).toHaveBeenCalledOnce();
      expect(commit.mock.calls[0]![0]).toBe("look at [A] (this button) please");
      expect(commit.mock.calls[0]![3]).toEqual([expect.objectContaining({ reference: "[A]" })]);
      expect(remove).not.toHaveBeenCalled();

      await session.start(target);
      session.addPicture({ ...taken, atMillis: 95_000 });
      session.cancel("draft");
      expect(commit).toHaveBeenCalledOnce();
      expect(remove).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
