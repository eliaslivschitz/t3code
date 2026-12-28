import { describe, expect, it, vi } from "vite-plus/test";

import { createLazyVoiceRecorder, type VoiceRecordingInput } from "./lazyVoiceRecorder";
import { voiceMessageRecorder } from "./voiceMessageRecorder";

type Status = { readonly isFinished: boolean };
type State = { readonly isRecording: boolean };

function createNativeRecorder(uri: string) {
  const listeners = new Set<(status: Status) => void>();
  // Like expo-audio on Android, preparing again requires a stop in between.
  let isPrepared = false;
  return {
    uri: null as string | null,
    prepared: uri,
    prepareToRecordAsync: vi.fn(async function (this: { uri: string | null; prepared: string }) {
      if (isPrepared) throw new Error("Recorder is already prepared");
      isPrepared = true;
      this.uri = this.prepared;
    }),
    record: vi.fn(),
    stop: vi.fn(async (): Promise<void> => {
      isPrepared = false;
    }),
    getStatus: vi.fn((): State => ({ isRecording: true })),
    addListener: vi.fn((_event: "recordingStatusUpdate", listener: (status: Status) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }),
    getAvailableInputs: vi.fn((): ReadonlyArray<VoiceRecordingInput> => [
      { uid: "car", name: "CarPlay", type: "CarAudio" },
      { uid: "built-in", name: "iPhone Microphone", type: "MicrophoneBuiltIn" },
    ]),
    setInput: vi.fn((_uid: string): void | Promise<void> => undefined),
    cancelInputSelection: vi.fn((): void => undefined),
    release: vi.fn(),
    emit: (status: Status) => listeners.forEach((listener) => listener(status)),
  };
}

describe("createLazyVoiceRecorder", () => {
  it("drains the last frame, keeps the final caption and ignores updates after stop", async () => {
    const frame = Promise.withResolvers<Uint8Array | null>();
    const pcm = {
      ...createNativeRecorder("file:///message.m4a"),
      prepareVoiceMessageAsync: async () => "file:///message.m4a",
      getStatus: () => ({ isRecording: true, durationMillis: 100, metering: 0, canRecord: true }),
      setInput: async () => {},
      cancelInputSelection: vi.fn(),
      start: vi.fn(),
      cancel: vi.fn(async () => {}),
      readFrame: () => frame.promise,
      stop: vi.fn(async () => frame.resolve(null)),
    };
    const show = vi.fn();
    const preview = vi.fn();
    let late = () => {};
    const finish = vi.fn(async () => ({
      previewPcm: Uint8Array.of(12, 15),
      sessionId: "audio",
      seq: 4,
      add: "טוב לכולם",
      text: "בוקר טוב לכולם",
    }));
    const message = voiceMessageRecorder(
      pcm,
      ({ onUpdate }) => {
        const partial = (seq: number, add: string, tentative: string) =>
          onUpdate({ sessionId: "audio", seq, add, tentative });
        partial(1, "", "בוק");
        partial(2, "בוקר", "טו");
        partial(3, "", "טוב");
        late = () => partial(4, "late", "");
        return { feedPcm16le: vi.fn(), finish, cancel: vi.fn() };
      },
      show,
      undefined,
      preview,
    )!;
    await message.prepareToRecordAsync();
    message.record();
    await Promise.resolve();
    expect(show.mock.calls.flat()).toEqual(["בוק", "בוקר טו", "בוקר טוב"]);
    await message.stop();
    late();
    expect(show).toHaveBeenCalledTimes(4);
    expect(show).toHaveBeenLastCalledWith("בוקר טוב לכולם");
    expect(finish).toHaveBeenCalledOnce();
    expect(message.uri).toBe("file:///message.m4a");
    expect(preview).toHaveBeenCalledWith(Uint8Array.of(12, 15));
    expect(pcm.stop).toHaveBeenCalledOnce();
  });

  it("keeps a short audio message usable if its local recognizer never finishes", async () => {
    vi.useFakeTimers();
    try {
      const finish = Promise.withResolvers<{
        sessionId: string;
        seq: number;
        add: string;
        text: string;
      }>();
      const show = vi.fn();
      const pcm = {
        ...createNativeRecorder("file:///short.m4a"),
        prepareVoiceMessageAsync: async () => "file:///short.m4a",
        getStatus: () => ({ isRecording: true, durationMillis: 100, metering: 0, canRecord: true }),
        setInput: async () => {},
        cancelInputSelection: vi.fn(),
        start: vi.fn(),
        cancel: vi.fn(async () => {}),
        readFrame: async () => null,
        stop: vi.fn(async () => {}),
      };
      const message = voiceMessageRecorder(
        pcm,
        () => ({ feedPcm16le: vi.fn(), finish: () => finish.promise, cancel: vi.fn() }),
        show,
      )!;
      await message.prepareToRecordAsync();
      message.record();
      const done = message.stop();
      await vi.advanceTimersByTimeAsync(2600);
      await done;
      expect(message.uri).toBe("file:///short.m4a");
      finish.resolve({ sessionId: "old", seq: 1, add: "late", text: "late" });
      await Promise.resolve();
      expect(show).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches between a voice message and an encoded file only for the next recording", async () => {
    let destination: "message" | "dictation" = "message";
    const local = createNativeRecorder("file:///local.pcm");
    const nextLocal = createNativeRecorder("file:///next-local.pcm");
    const encoded = createNativeRecorder("file:///environment.m4a");
    const localRecorders = [local, nextLocal];
    const recorder = createLazyVoiceRecorder({
      getDestination: () => destination,
      create: (mode) => (mode === "message" ? localRecorders.shift()! : encoded),
      onStatus: () => {},
    });
    await recorder.prepareToRecordAsync();
    destination = "dictation";
    expect(recorder.uri).toBe(local.prepared);
    await recorder.stop();
    await recorder.prepareToRecordAsync();
    expect(recorder.uri).toBe(encoded.prepared);
    expect(local.release).toHaveBeenCalledOnce();
    destination = "message";
    await recorder.stop();
    await recorder.prepareToRecordAsync();
    expect(recorder.uri).toBe(nextLocal.prepared);
    expect(encoded.release).toHaveBeenCalledOnce();
    recorder.release();
  });
});
