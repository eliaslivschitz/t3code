/** What a recording does about its microphone: open it again, say that it sends nothing, or stop saying so. */
export type MicrophoneSilenceEvent = "reopen" | "dead" | "back";

// A working microphone always moves by at least one 16-bit step, even in a quiet room. A fixed
// value away from zero is as dead as zero, so the distance counts and not the level.
const ONE_STEP = 1 / 32_768;
const WINDOWS_PER_SECOND = 10;
/** Seconds of dead signal before something happens. */
const AT_START = 4;
/** Headsets and noise filters send exact zeros while somebody thinks. */
const AFTER_SOUND = 15;
/** For a microphone that already went dead and came back by itself: it cuts silence off on purpose. */
const WHEN_IT_GATES = 60;
/** A shorter gap is a hiccup, and says nothing about the microphone. */
const GATE_SECONDS = 1;

/**
 * Finds a microphone that is on and sends nothing. It counts sound and not time, so a busy page
 * or a paused recording does not look like silence. It asks to open the microphone again only
 * before any sound was heard, and once: opening one that works loses words.
 */
export class MicrophoneSilence {
  private readonly windowLength: number;
  private filled = 0;
  private low = Infinity;
  private high = -Infinity;
  private deadWindows = 0;
  private heard = false;
  private gates = false;
  private reopenedOnce = false;
  private reopening = false;
  private reported = false;

  constructor(sampleRate: number) {
    this.windowLength = Math.round(sampleRate / WINDOWS_PER_SECOND);
  }

  /** `fullScale` is 1 for float samples and 32768 for 16-bit ones. */
  hear(samples: ArrayLike<number>, fullScale = 1): MicrophoneSilenceEvent | undefined {
    let event: MicrophoneSilenceEvent | undefined;
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i]!;
      if (sample < this.low) this.low = sample;
      if (sample > this.high) this.high = sample;
      if (++this.filled < this.windowLength) continue;
      const dead = this.high - this.low < ONE_STEP * fullScale;
      this.startWindow();
      event = (dead ? this.silence() : this.sound()) ?? event;
    }
    return event;
  }

  /** The microphone was opened again, by the recording or by the person, or did not open. */
  reopened(works = true, another = false) {
    this.reopenedOnce = true;
    this.reopening = false;
    // The person already knows about one that did not open.
    this.reported = !works;
    if (another) this.gates = false;
    this.deadWindows = 0;
    this.startWindow();
  }

  private startWindow() {
    this.filled = 0;
    this.low = Infinity;
    this.high = -Infinity;
  }

  private sound(): MicrophoneSilenceEvent | undefined {
    if (this.reopening) return;
    if (this.reported || (this.heard && this.deadWindows >= GATE_SECONDS * WINDOWS_PER_SECOND))
      this.gates = true;
    const back = this.reported;
    this.heard = true;
    this.reported = false;
    this.deadWindows = 0;
    return back ? "back" : undefined;
  }

  private silence(): MicrophoneSilenceEvent | undefined {
    if (this.reopening || this.reported) return;
    this.deadWindows++;
    const limit = this.gates ? WHEN_IT_GATES : this.heard ? AFTER_SOUND : AT_START;
    if (this.deadWindows < limit * WINDOWS_PER_SECOND) return;
    if (!this.heard && !this.reopenedOnce) {
      this.reopening = true;
      return "reopen";
    }
    this.reported = true;
    return "dead";
  }
}
