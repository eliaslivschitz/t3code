import { expect, it, vi } from "vite-plus/test";
import { liveWaitCueFrame } from "../../../../../packages/client-runtime/src/voice-input/liveWaitCue.ts";
import type { GeminiLiveAudioFrame } from "../../../../../packages/client-runtime/src/voice-input/livePcm.ts";
import { MobileLivePlayback } from "./mobileLivePlayback";

function modelFrame(): GeminiLiveAudioFrame {
  const pcm16 = new Int16Array(480);
  pcm16.fill(8_000);
  return {
    base64: "model",
    bytes: new Uint8Array(pcm16.buffer),
    pcm16,
    sampleRate: 24_000,
  };
}

it("drops a queued wait cue when model audio arrives and holds the model write for the native flush", async () => {
  vi.useFakeTimers();
  try {
    const writes: string[] = [];
    const playback = new MobileLivePlayback((pcm) => {
      writes.push(pcm);
    });
    const cue = liveWaitCueFrame();
    playback.enqueue(cue);
    playback.enqueue(modelFrame());
    playback.start();
    expect(writes).toEqual(["model"]);

    playback.clear();
    writes.length = 0;
    playback.enqueue(cue);
    playback.start();
    expect(writes.length).toBeGreaterThan(0);
    const cueWrites = writes.length;
    let release: () => void = () => {};
    playback.clear();
    playback.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    playback.enqueue(modelFrame());
    expect(writes).toHaveLength(cueWrites);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes.at(-1)).toBe("model");
  } finally {
    vi.useRealTimers();
  }
});
