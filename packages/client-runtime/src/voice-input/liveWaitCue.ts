// oxlint-disable effecttsgo/global-timers -- The cue clock follows the live socket, outside an Effect runtime.
import {
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE,
  pcm16FrameFromBytes,
  type GeminiLiveAudioFrame,
} from "./livePcm.ts";

export const LIVE_WAIT_CUE_DELAY_MS = 1_500;
export const LIVE_WAIT_CUE_REPEAT_MS = 2_500;
const CUE_PEAK = 3_600;

export type LiveWaitCueHooks = {
  readonly now: () => number;
  /** Model audio already handed to the player stays busy until this time. */
  readonly modelBusyUntil: () => number;
  readonly play: (frame: GeminiLiveAudioFrame) => void;
  /** Drop cue samples already handed to the player. */
  readonly flush: () => void;
  /** Test clock. Production uses `setTimeout`. */
  readonly schedule?: (run: () => void, ms: number) => () => void;
};

let cueFrame: GeminiLiveAudioFrame | undefined;

/** A quiet two-note chime, under 300 ms, at the live output rate. */
export function liveWaitCueFrame(): GeminiLiveAudioFrame {
  if (cueFrame) return cueFrame;
  const rate = GEMINI_LIVE_OUTPUT_SAMPLE_RATE;
  const total = Math.round(rate * 0.24);
  const mix = new Float64Array(total);
  addTone(mix, rate, 659.25, 0, 0.14);
  addTone(mix, rate, 987.77, 0.09, 0.15);
  let peak = 0;
  for (const sample of mix) peak = Math.max(peak, Math.abs(sample));
  const pcm = new Int16Array(total);
  const gain = peak > 0 ? CUE_PEAK / peak : 0;
  for (let i = 0; i < total; i += 1)
    pcm[i] = Math.max(-CUE_PEAK, Math.min(CUE_PEAK, Math.round(mix[i]! * gain)));
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  cueFrame = { ...pcm16FrameFromBytes(bytes), cue: true };
  return cueFrame;
}

function addTone(
  mix: Float64Array,
  rate: number,
  hz: number,
  startSec: number,
  durationSec: number,
) {
  const start = Math.round(rate * startSec);
  const length = Math.round(rate * durationSec);
  const attackSamples = rate * 0.008;
  for (let i = 0; i < length && start + i < mix.length; i += 1) {
    const attack = Math.min(1, i / attackSamples);
    const decay = Math.exp(-3.4 * (i / length));
    mix[start + i]! += Math.sin((2 * Math.PI * hz * i) / rate) * attack * decay;
  }
}

export function createLiveWaitCue(hooks: LiveWaitCueHooks) {
  const pending = new Map<string, number>();
  let suppressed = false;
  let closed = false;
  let cancel: (() => void) | null = null;
  let lastCueAt = Number.NEGATIVE_INFINITY;
  let cueUntil = Number.NEGATIVE_INFINITY;

  function clearTimer() {
    cancel?.();
    cancel = null;
  }

  function dropIfPlaying() {
    if (hooks.now() >= cueUntil) return;
    cueUntil = Number.NEGATIVE_INFINITY;
    try {
      hooks.flush();
    } catch {
      // Stopping the chime must not end the call.
    }
  }

  function oldestAt() {
    let oldest = Infinity;
    for (const at of pending.values()) if (at < oldest) oldest = at;
    return oldest;
  }

  function scheduleNext() {
    clearTimer();
    if (closed || suppressed || pending.size === 0) return;
    const now = hooks.now();
    const readyAt = oldestAt() + LIVE_WAIT_CUE_DELAY_MS;
    const repeatAt = Number.isFinite(lastCueAt) ? lastCueAt + LIVE_WAIT_CUE_REPEAT_MS : readyAt;
    const freeAt = Math.max(readyAt, repeatAt, hooks.modelBusyUntil(), cueUntil);
    const delay = Math.max(0, freeAt - now);
    const run = () => {
      cancel = null;
      tick();
    };
    cancel = hooks.schedule
      ? hooks.schedule(run, delay)
      : (() => {
          const timer = setTimeout(run, delay);
          return () => clearTimeout(timer);
        })();
  }

  function tick() {
    if (closed || suppressed || pending.size === 0) return;
    const now = hooks.now();
    if (
      now < oldestAt() + LIVE_WAIT_CUE_DELAY_MS ||
      now < hooks.modelBusyUntil() ||
      now < cueUntil ||
      (Number.isFinite(lastCueAt) && now < lastCueAt + LIVE_WAIT_CUE_REPEAT_MS)
    ) {
      scheduleNext();
      return;
    }
    const frame = liveWaitCueFrame();
    lastCueAt = now;
    cueUntil = now + (1_000 * frame.pcm16.length) / frame.sampleRate;
    try {
      hooks.play(frame);
    } catch {
      // A missed chime must not end the call.
    }
    scheduleNext();
  }

  return {
    start(id: string) {
      if (closed || pending.has(id)) return;
      pending.set(id, hooks.now());
      if (!suppressed) scheduleNext();
    },
    finish(id: string) {
      if (!pending.delete(id)) return;
      if (pending.size === 0) {
        suppressed = false;
        lastCueAt = Number.NEGATIVE_INFINITY;
        clearTimer();
        dropIfPlaying();
        return;
      }
      scheduleNext();
    },
    /** User barge-in: drop the chime and do not start another until these tools settle. */
    interrupt() {
      if (pending.size > 0) suppressed = true;
      clearTimer();
      dropIfPlaying();
    },
    /** Playback was cleared for a socket rotation, not because the caller barged in. */
    displaced() {
      cueUntil = Number.NEGATIVE_INFINITY;
      scheduleNext();
    },
    hangup() {
      closed = true;
      suppressed = true;
      pending.clear();
      clearTimer();
      dropIfPlaying();
    },
    /** Model audio is about to play. A queued chime has to stop first. */
    modelAudioStarting() {
      dropIfPlaying();
    },
    /** `modelBusyUntil` now includes the frame just handed to the player. */
    modelAudioScheduled() {
      scheduleNext();
    },
  };
}
