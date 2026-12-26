import { resample } from "./dsp.ts";
import { onPhone } from "./host.ts";
import type { Gap } from "./store.ts";
import type { PlayableTrack } from "./speaker-track.ts";
import { FULL, SR, type AudioItem } from "./types.ts";

export interface MicOptions {
  readonly echo: boolean;
  readonly noise: boolean;
  readonly gain: boolean;
}
export interface MicHooks {
  hear(x: Float32Array): void;
  /** The microphone closed by itself. An empty reason means that the owner did it elsewhere. */
  lost(reason: string): void;
  /** Another app took the microphone, or gave it back. Meanwhile the sound is silence. */
  silenced(on: boolean): void;
  /** Everything missing so far, from a phone that keeps count itself. */
  gaps(all: readonly Gap[]): void;
}
export interface Mic {
  /** Settles when the last of the sound has been handed over, and fails when some of it was not. */
  stop(drain?: boolean): Promise<void>;
}
const WORKLET = `registerProcessor("tap", class extends AudioWorkletProcessor {
  constructor() {
    super(); this.b = new Float32Array(1600); this.n = 0;
    this.port.onmessage = () => { this.port.postMessage(this.b.slice(0, this.n)); this.port.postMessage(null); this.n = 0; };
  }
  process(inputs) {
    const x = inputs[0][0];
    if (!x) return true;
    for (let i = 0; i < x.length; i++) {
      this.b[this.n++] = x[i];
      if (this.n === 1600) { this.port.postMessage(this.b, [this.b.buffer]); this.b = new Float32Array(1600); this.n = 0; }
    }
    return true;
  }
});`;

/** The microphone runs until stop() is called. Nothing here knows how long that is. */
export async function openMic(
  options: MicOptions,
  hooks: Pick<MicHooks, "hear" | "lost" | "silenced">,
): Promise<Mic> {
  // A sandboxed copy, such as a thread page, is never given the microphone.
  const nowhere = "כאן אין מיקרופון. מקליטים באולפן שנפתח מהתפריט של האפליקציה, או מביאים קובץ.";
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(nowhere);
  const stream = await navigator.mediaDevices
    .getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: options.echo,
        noiseSuppression: options.noise,
        autoGainControl: options.gain,
      },
    })
    .catch((e: unknown) => {
      const name = e instanceof Error ? e.name : "";
      throw new Error(
        name === "NotFoundError"
          ? "לא נמצא מיקרופון."
          : origin === "null"
            ? nowhere
            : `אין הרשאה למיקרופון. מאשרים אותה בהגדרות ${onPhone ? "של T3Code+\u200e" : "הדפדפן"} ומנסים שוב.`,
      );
    });
  let opened: AudioContext | undefined;
  try {
    // Large buffers: a busy moment must not cost sound, and nothing is played from here.
    const context = (opened = new AudioContext({ sampleRate: SR, latencyHint: "playback" })),
      module = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(module);
    } finally {
      URL.revokeObjectURL(module);
    }
    const node = new AudioWorkletNode(context, "tap", { numberOfOutputs: 1 }),
      source = context.createMediaStreamSource(stream);
    let on = true,
      drained = () => {};
    const end = () => {
      on = false;
      source.disconnect();
      node.disconnect();
      node.port.close();
      for (const t of stream.getTracks()) t.stop();
      void context.close().catch(() => undefined);
    };
    node.port.addEventListener("message", (e: MessageEvent<Float32Array | null>) => {
      if (!e.data) drained();
      else if (e.data.length) hooks.hear(e.data);
    });
    node.port.start();
    // The output stays silent; without a path to the speakers some engines never run the worklet.
    source.connect(node).connect(context.destination);
    for (const t of stream.getTracks()) {
      t.addEventListener(
        "ended",
        () => on && hooks.lost("המיקרופון נותק או נתפס על ידי אפליקציה אחרת."),
      );
      t.addEventListener("mute", () => on && hooks.silenced(true));
      t.addEventListener("unmute", () => on && hooks.silenced(false));
    }
    context.addEventListener("statechange", () => {
      if (on && context.state === "suspended") void context.resume().catch(() => undefined);
    });
    await context.resume();
    if (!on || stream.getAudioTracks().some((t) => t.readyState === "ended")) {
      end();
      throw new Error("המיקרופון נותק בזמן הפתיחה.");
    }
    return {
      stop: async (drain = true) => {
        if (!on) return;
        on = false;
        if (!drain) return end();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const last = new Promise<void>((resolve) => {
          drained = resolve;
          // A context that the system suspended never answers.
          timeout = setTimeout(resolve, 1000);
        });
        try {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A MessagePort has no target origin.
          node.port.postMessage("end");
          await last;
        } finally {
          clearTimeout(timeout);
          end();
        }
      },
    };
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    await opened?.close().catch(() => undefined);
    throw error;
  }
}

export async function decodeFile(bytes: ArrayBuffer) {
  const probe = new OfflineAudioContext(1, 1, 48_000),
    a = await probe.decodeAudioData(bytes),
    out = new Float32Array(a.length);
  for (let ch = 0; ch < a.numberOfChannels; ch++) {
    const d = a.getChannelData(ch);
    for (let i = 0; i < d.length; i++) out[i]! += d[i]! / a.numberOfChannels;
  }
  const target = new OfflineAudioContext(
      1,
      Math.max(1, Math.ceil((a.length * SR) / a.sampleRate)),
      SR,
    ),
    source = target.createBufferSource(),
    buffer = target.createBuffer(1, out.length, a.sampleRate);
  buffer.copyToChannel(out, 0);
  source.buffer = buffer;
  source.connect(target.destination);
  source.start();
  try {
    return (await target.startRendering()).getChannelData(0).slice();
  } catch {
    return resample(out, a.sampleRate, SR);
  }
}

/** Plays stored tracks of any length, one at a time, and can swap the track without losing the place. */
export class Player {
  private context?: AudioContext;
  private live: AudioBufferSourceNode[] = [];
  private turn = 0;
  private began = 0;
  private from = 0;
  private until = 0;
  track: PlayableTrack | undefined;
  readonly onChange: () => void;
  constructor(onChange: () => void) {
    this.onChange = onChange;
  }
  get playing() {
    return this.track !== undefined;
  }
  get position() {
    if (!this.track || !this.context) return this.from;
    return Math.min(this.until, this.from + Math.max(0, this.context.currentTime - this.began));
  }
  /** `grows` says that more of the track is still being made. It plays on, and waits when it has to. */
  async play(track: PlayableTrack, from = 0, grows: () => boolean = () => false) {
    this.stop();
    const turn = ++this.turn,
      sound = track.full ?? track,
      { rate } = sound,
      c = (this.context ??= new AudioContext()),
      STEP = 2;
    void c.resume();
    this.track = track;
    this.from = Math.max(0, from);
    this.until = this.from;
    this.began = c.currentTime + 0.06;
    this.onChange();
    for (let at = this.from; turn === this.turn;) {
      const more = grows();
      this.until = Math.max(this.from, sound.samples / rate);
      const x = await sound.read(
        Math.round(at * rate),
        Math.round(Math.min(this.until, at + STEP) * rate),
      );
      if (turn !== this.turn) return;
      if (!x.length) {
        if (!more) break;
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const b = c.createBuffer(1, x.length, rate),
        s = c.createBufferSource(),
        late = c.currentTime + 0.06 - (this.began + at - this.from);
      // What was not ready in time moves everything after it.
      if (late > 0.06) this.began += late;
      b.copyToChannel(x, 0);
      s.buffer = b;
      s.connect(c.destination);
      s.start(this.began + at - this.from);
      this.live.push(s);
      s.addEventListener("ended", () => (this.live = this.live.filter((v) => v !== s)));
      at += x.length / rate;
      const ahead = this.began + at - this.from - c.currentTime - 5;
      if (ahead > 0) await new Promise((r) => setTimeout(r, ahead * 1000));
    }
    // A busy device plays slower than its clock, so the end is where the sound says it is.
    for (;;) {
      const left = this.began + this.until - this.from - c.currentTime;
      if (turn !== this.turn || left <= 0) break;
      await new Promise((r) => setTimeout(r, left * 1000 + 60));
    }
    if (turn === this.turn) this.stop();
  }
  stop() {
    const was = this.track !== undefined;
    this.from = this.position;
    this.turn++;
    this.track = undefined;
    for (const s of this.live) {
      try {
        s.stop();
      } catch {
        // Not started yet.
      }
    }
    this.live = [];
    if (was) this.onChange();
  }
}

/** Plays a node's output as it is made. Skips ahead when it falls behind, so it never drifts. */
export class Monitor {
  private readonly context = new AudioContext({ latencyHint: "interactive" });
  private readonly gain = this.context.createGain();
  private next = 0;
  private readonly resume = () => {
    if (this.context.state === "suspended") void this.context.resume().catch(() => undefined);
  };
  constructor(volume: number) {
    this.volume = volume;
    this.gain.connect(this.context.destination);
    this.context.addEventListener("statechange", this.resume);
    this.resume();
  }
  set volume(value: number) {
    const level = Number.isFinite(value) ? Math.min(1.5, Math.max(0, value)) : 0;
    if (this.gain.gain.value !== level) this.gain.gain.value = level;
  }
  get volume() {
    return this.gain.gain.value;
  }
  push({ x: heard, full }: AudioItem) {
    const c = this.context,
      x = full ?? heard,
      rate = full ? FULL : SR,
      now = c.currentTime;
    if (!x.length || c.state !== "running") return false;
    if (this.next < now) this.next = now + 0.12;
    if (this.next > now + 1.5) return false;
    const b = c.createBuffer(1, x.length, rate),
      s = c.createBufferSource();
    b.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
    s.buffer = b;
    s.connect(this.gain);
    s.start(this.next);
    this.next += x.length / rate;
    return true;
  }
  close() {
    this.context.removeEventListener("statechange", this.resume);
    this.gain.disconnect();
    void this.context.close().catch(() => undefined);
  }
}

let bell: AudioContext | undefined;
/** Two short rising notes. */
export function chime() {
  const c = (bell ??= new AudioContext());
  void c.resume();
  [660, 990].forEach((hz, i) => {
    const o = c.createOscillator(),
      g = c.createGain(),
      t = c.currentTime + 0.02 + i * 0.12;
    o.frequency.value = hz;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.25, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.18);
  });
}
