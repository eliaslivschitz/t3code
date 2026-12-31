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

/** Digital silence is between -120 and -160, by platform. Processed quiet can average below -100. */
const DEAD_DECIBELS = -120;
/** A recording that does not grow for this long gets no sound at all. */
const STANDS_STILL_MS = 2_000;
/** A phone that held the app back proves nothing about the microphone in that time. */
const LONGEST_LOOK_MS = 1_500;

export type RecorderLook = {
  readonly durationMillis: number;
  readonly metering?: number | undefined;
  /** Where the last sound was. Better than the level, which only tells about this moment. */
  readonly lastSoundMillis?: number | undefined;
  readonly paused?: boolean | undefined;
};

/**
 * The same rules for a recorder that tells its state and not its sound. One whose recording no
 * longer grows sends nothing either.
 */
export class RecorderSilence {
  /** One sample stands for a millisecond. */
  private readonly silence = new MicrophoneSilence(1_000);
  private readonly reopen: (() => void) | undefined;
  private length = 0;
  private lastSound = 0;
  private lookedAt: number | undefined;
  /** Time that no sound answers for yet. */
  private waited = 0;
  /** The person has to know that the microphone sends nothing. */
  silent = false;

  /** Without `reopen` it only tells, and just as late as one that tries again first. */
  constructor(reopen?: () => void) {
    this.reopen = reopen;
  }

  /** `now` is any clock in milliseconds. */
  look(status: RecorderLook, now: number): boolean {
    const passed = Math.min(LONGEST_LOOK_MS, now - (this.lookedAt ?? now));
    this.lookedAt = now;
    if (status.paused) {
      this.waited = 0;
      return false;
    }
    this.waited += passed;
    const grew = status.durationMillis !== this.length;
    if (!grew && this.waited < STANDS_STILL_MS) return this.silent;
    const { lastSoundMillis } = status;
    const works =
      grew &&
      (lastSoundMillis === undefined
        ? !((status.metering ?? 0) <= DEAD_DECIBELS)
        : lastSoundMillis > this.lastSound);
    this.length = status.durationMillis;
    this.lastSound = lastSoundMillis ?? 0;
    const event = this.silence.hear(
      Array.from({ length: Math.round(this.waited) }, (_, sample) => (works ? sample % 2 : 0)),
    );
    this.waited = 0;
    if (event === "reopen") {
      this.reopen?.();
      this.silence.reopened();
    } else if (event) this.silent = event === "dead";
    return this.silent;
  }

  /** The person opened a microphone again, maybe another one. */
  reopened(): void {
    this.silent = false;
    this.waited = 0;
    this.silence.reopened(true, true);
  }
}
