import { encodePcm16Base64, type GeminiLiveAudioFrame } from "@t3tools/client-runtime/voice-input";

// Both native playback engines discard queued speech above three seconds. Feed them
// small batches ahead of the speaker clock when the provider generates faster than realtime.
const BATCH_MS = 200;

export class MobileLivePlayback {
  private frames: GeminiLiveAudioFrame[] = [];
  private ready = false;
  private offset = 0;
  private until = 0;
  private modelUntil = 0;
  private cueInNative = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gate: Promise<void> | null = null;

  constructor(private readonly write: (base64: string) => void) {}

  start() {
    this.ready = true;
    this.pump();
  }

  /** Android stops JavaScript timers off screen, so each microphone frame moves the queue on. */
  tick() {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.pump();
  }

  enqueue(frame: GeminiLiveAudioFrame) {
    if (!frame.bytes.length) return;
    if (frame.cue) {
      if (this.modelUntil > performance.now() || this.frames.some((queued) => !queued.cue)) return;
    } else this.dropQueuedCue();
    this.frames.push(frame);
    if (this.ready && this.timer === null) this.pump();
  }

  /** Drop a queued or already-written cue. True when native playback may still hold cue samples. */
  dropCueAudio() {
    const native = this.cueInNative;
    this.dropQueuedCue();
    this.cueInNative = false;
    return native;
  }

  /** Wait for a native flush before writing more audio, so a cue cannot sit under model speech. */
  hold(until: Promise<void>) {
    const gate = until.then(
      () => undefined,
      () => undefined,
    );
    this.gate = gate;
    void gate.then(() => {
      if (this.gate !== gate) return;
      this.gate = null;
      if (this.ready && this.timer === null && this.frames.length > 0) this.pump();
    });
  }

  clear() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.frames = [];
    this.offset = 0;
    this.until = 0;
    this.modelUntil = 0;
    this.cueInNative = false;
    this.gate = null;
  }

  private dropQueuedCue() {
    if (this.frames[0]?.cue) {
      this.frames.shift();
      this.offset = 0;
    }
    if (this.frames.some((frame) => frame.cue))
      this.frames = this.frames.filter((frame) => !frame.cue);
  }

  private pump() {
    this.timer = null;
    if (this.gate) return;
    const now = performance.now();
    this.until = Math.max(this.until, now);
    while (this.frames.length > 0) {
      const delay = this.until - now - BATCH_MS;
      if (delay > 0) {
        this.timer = setTimeout(() => this.pump(), Math.ceil(delay));
        return;
      }
      const frame = this.frames[0]!;
      if (frame.cue && this.modelUntil > now) {
        this.frames.shift();
        this.offset = 0;
        continue;
      }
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
      if (frame.cue) {
        this.modelUntil = 0;
        this.cueInNative = true;
      } else {
        this.modelUntil = this.until;
        this.cueInNative = false;
      }
      this.offset += size;
      if (this.offset === frame.bytes.length) {
        this.frames.shift();
        this.offset = 0;
      }
    }
  }
}
