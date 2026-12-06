import { encodePcm16Base64, type GeminiLiveAudioFrame } from "@t3tools/client-runtime/voice-input";

// Both native playback engines discard queued speech above three seconds. Feed them
// small batches ahead of the speaker clock when the provider generates faster than realtime.
const BATCH_MS = 200;

export class MobileLivePlayback {
  private frames: GeminiLiveAudioFrame[] = [];
  private ready = false;
  private offset = 0;
  private until = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly write: (base64: string) => void) {}

  start() {
    this.ready = true;
    this.pump();
  }

  enqueue(frame: GeminiLiveAudioFrame) {
    if (!frame.bytes.length) return;
    this.frames.push(frame);
    if (this.ready && this.timer === null) this.pump();
  }

  clear() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.frames = [];
    this.offset = 0;
    this.until = 0;
  }

  private pump() {
    this.timer = null;
    const now = performance.now();
    this.until = Math.max(this.until, now);
    while (this.frames.length > 0) {
      const delay = this.until - now - BATCH_MS;
      if (delay > 0) {
        this.timer = setTimeout(() => this.pump(), Math.ceil(delay));
        return;
      }
      const frame = this.frames[0]!;
      const size = Math.min(
        frame.bytes.length - this.offset,
        2 * Math.round((frame.sampleRate * BATCH_MS) / 1000),
      );
      this.write(
        size === frame.bytes.length
          ? frame.base64
          : encodePcm16Base64(frame.bytes.subarray(this.offset, this.offset + size)),
      );
      this.until += (size * 500) / frame.sampleRate;
      this.offset += size;
      if (this.offset === frame.bytes.length) {
        this.frames.shift();
        this.offset = 0;
      }
    }
  }
}
