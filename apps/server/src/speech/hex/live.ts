// One live dictation on the machine: the phrase still being spoken, and what each push of audio does with it.
// Ported verbatim from bb-plugin-hex for exact segmentation, VAD, and pacing parity.

export const RATE = 16_000;
const BYTES_PER_MS = (RATE * 2) / 1000;
/** The level is judged every 20 ms. */
const FRAME_BYTES = 20 * BYTES_PER_MS;

/** New audio the open phrase needs before it is transcribed again. */
const MIN_NEW_MS = 350;
/** A phrase is first transcribed at this length: a shorter scrap gives a guess that is thrown away at once. */
const FIRST_MS = 600;
/** Quiet this long after speech ends the phrase. Shorter pauses are breaths inside a sentence. */
const PAUSE_MS = 800;
/** Once a phrase is this long, a breath ends it: its text locks sooner, and the limit below rarely cuts a word. */
const LONG_PHRASE_MS = 12_000;
const BREATH_MS = 300;
/** A phrase without even a breath is ended at this length: Whisper hears 30 seconds at a time. */
const MAX_PHRASE_MS = 24_000;
/** Quiet kept before speech starts, so the first sound of a word is not cut off. */
const LEAD_MS = 300;
/** Speech this long makes a phrase; a click or a knock does not. */
const MIN_SPEECH_MS = 100;
/** A phrase's last transcription must have heard this much quiet after the speech to be its final text. */
const TAIL_MS = 200;
/** Loudness (0..1) that counts as speech: at least SPEECH_MIN, more above steady noise, never more than SPEECH_CAP. */
const SPEECH_MIN = 0.006;
const SPEECH_CAP = 0.02;
/** Hex failing this many times in a row ends the dictation with the reason; one failure is tried again. */
const MAX_FAILURES = 3;

export type LiveReply = {
  /** Text locked since the last reply; it will not change. */
  add: string;
  /** The open phrase so far; the next reply replaces it. */
  tentative: string;
  /** How long Hex worked for this push; 0 when it was not asked. The browser paces itself by it. */
  hexMs: number;
  /** A phrase has started and needs this much more audio before Hex is asked; 0 when there is no hurry. */
  soonMs: number;
  /** Something was said that is not in `add` yet: a phrase is being spoken, or its text is still to be locked. */
  open: boolean;
  /** How much quiet the microphone has heard since the last speech. A pause that ended a phrase keeps counting. */
  quietMs: number;
  /** How much of the sound so far, back from its end, has no final words yet. */
  heldMs?: number;
};

/** What the hearer is told about the audio it gets: enough to keep its own notes from one phrase to the next. */
export type About = {
  /** Which phrase of the dictation this is: 0, 1, 2, … */
  phrase: number;
  /** How much of it there is, from its first sound (and the lead before it) to its last. */
  ms: number;
};

export type Hear = (wav: Buffer, about: About) => Promise<string>;

/** 16 kHz mono 16-bit samples as a WAV file. */
export function wav(chunks: readonly Buffer[], bytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes, 40);
  return Buffer.concat([header, ...chunks], 44 + bytes);
}

/** Converts 16 kHz mono Float32 PCM samples [-1, 1] into signed 16-bit LE PCM Buffer. */
export function float32ToPcm16(pcm: Float32Array): Buffer {
  const out = Buffer.allocUnsafe(pcm.length * 2);
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    out.writeInt16LE(sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767), i * 2);
  }
  return out;
}

/** Loudness of 16-bit samples, 0..1. */
function rms(pcm: Buffer, from: number, to: number): number {
  let sum = 0;
  for (let at = from; at + 1 < to; at += 2) {
    const sample = pcm.readInt16LE(at) / 32768;
    sum += sample * sample;
  }
  return Math.sqrt(sum / Math.max(1, (to - from) >> 1));
}

export class LiveSession {
  private lockMs: number;

  constructor(pauseMs = PAUSE_MS) {
    this.lockMs = pauseMs;
  }

  private chunks: Buffer[] = [];
  private bytes = 0;
  private speechMs = 0;
  private quietMs = 0;
  private newMs = 0;
  private fresh = false;
  private tailMs = 0;
  private begun = false;
  private tentative = "";
  private ended = false;
  private rest: Buffer | null = null;
  private failures = 0;
  private phrase = 0;
  private floor = 0.004;
  private pauseMs = 0;

  private get heard(): boolean {
    return this.speechMs >= MIN_SPEECH_MS;
  }

  private take(pcm: Buffer): number {
    let at = 0;
    while (at < pcm.length && !this.ended) {
      const to = Math.min(pcm.length, at + FRAME_BYTES);
      const ms = (to - at) / BYTES_PER_MS;
      const level = rms(pcm, at, to);
      this.floor = Math.max(
        0.0005,
        level < this.floor ? level : this.floor + (level - this.floor) * Math.min(1, ms / 8000),
      );
      if (level >= Math.min(SPEECH_CAP, Math.max(SPEECH_MIN, this.floor * 2.5))) {
        this.speechMs += ms;
        this.quietMs = 0;
        if (this.heard) {
          this.fresh = true;
          this.pauseMs = 0;
        }
      } else {
        this.quietMs += ms;
        this.pauseMs += ms;
      }
      if (this.speechMs > 0) this.newMs += ms;
      at = to;
      const length = (this.bytes + at) / BYTES_PER_MS;
      if (this.heard) {
        this.ended =
          this.quietMs >= (length >= LONG_PHRASE_MS ? BREATH_MS : this.lockMs) ||
          length >= MAX_PHRASE_MS;
      } else if (this.quietMs >= this.lockMs) {
        this.speechMs = 0;
        this.newMs = 0;
      }
    }
    if (at > 0) {
      this.chunks.push(pcm.subarray(0, at));
      this.bytes += at;
    }
    const lead = LEAD_MS * BYTES_PER_MS;
    if (!this.heard && this.bytes > lead) {
      const all = Buffer.concat(this.chunks, this.bytes);
      this.chunks = [all.subarray(all.length - lead)];
      this.bytes = lead;
    }
    return at;
  }

  /** Take audio, transcribe the open phrase if that is due, and say what is new. `final` ends the dictation. */
  async push(pcm: Buffer, final: boolean, hear: Hear): Promise<LiveReply> {
    const MAX_RETAINED_BYTES = 60_000 * BYTES_PER_MS;
    const retained = this.bytes + (this.rest?.byteLength ?? 0) + pcm.byteLength;
    if (!final && pcm.byteLength > 0 && retained > MAX_RETAINED_BYTES) {
      throw new Error("Hex live dictation audio buffer exceeded the 60s limit.");
    }
    let input = this.rest ? Buffer.concat([this.rest, pcm]) : pcm;
    this.rest = null;
    let add = "";
    let hexMs = 0;
    let asked = false;
    for (;;) {
      input = input.subarray(this.take(input));
      const lock = this.ended || (final && input.length === 0);
      const due =
        this.heard &&
        (lock
          ? this.fresh || (this.tailMs < TAIL_MS && this.newMs > 0)
          : this.fresh && this.newMs >= (this.begun ? MIN_NEW_MS : FIRST_MS));
      if (due) {
        if (asked && !final) break;
        asked = true;
        const tailMs = this.quietMs;
        const began = performance.now();
        try {
          this.tentative = (
            await hear(wav(this.chunks, this.bytes), {
              phrase: this.phrase,
              ms: this.bytes / BYTES_PER_MS - this.quietMs,
            })
          ).trim();
        } catch (error) {
          if (final || ++this.failures >= MAX_FAILURES) throw error;
          hexMs += Math.round(performance.now() - began);
          break;
        }
        hexMs += Math.round(performance.now() - began);
        this.failures = 0;
        this.fresh = false;
        this.newMs = 0;
        this.tailMs = tailMs;
        this.begun = true;
      }
      if (!lock) break;
      if (this.heard && this.tentative !== "") {
        add = add === "" ? this.tentative : `${add} ${this.tentative}`;
      }
      this.chunks = [];
      this.bytes = 0;
      this.speechMs = 0;
      this.quietMs = 0;
      this.newMs = 0;
      this.fresh = false;
      this.tailMs = 0;
      this.begun = false;
      this.tentative = "";
      this.ended = false;
      this.phrase++;
      if (input.length === 0) break;
    }
    if (input.length > 0) this.rest = input;
    const waiting = !this.ended && this.speechMs > 0 && (this.fresh || !this.heard);
    const soonMs = waiting
      ? Math.max(0, Math.ceil((this.begun ? MIN_NEW_MS : FIRST_MS) - this.newMs))
      : 0;
    return {
      add,
      tentative: this.tentative,
      hexMs,
      soonMs,
      open: this.heard || this.ended || this.rest !== null,
      quietMs: Math.round(this.pauseMs),
      heldMs: (this.bytes + (this.rest?.byteLength ?? 0)) / BYTES_PER_MS,
    };
  }
}
