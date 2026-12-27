import { FFT, concat, rms } from "./dsp.ts";
import { PROCESSORS } from "./processors.ts";
import { mergeSpans, summarizeSpeakers, type SpeakerSpan } from "./speaker-track.ts";
import { SR, type SpeakerItem, type NodeContext, type AudioItem } from "./types.ts";

export interface SplitTrack {
  readonly label: string;
  readonly spans: readonly SpeakerSpan[];
  readonly audio: Float32Array<ArrayBuffer>;
}
export type SplitPart = { overlap: SpeakerSpan[] } | { track: SplitTrack };

/** Apply a soft spectral mask to the mixture. The extracted voice need not be phase aligned. */
export function suppressVoice(mix: Float32Array, voice: Float32Array) {
  const n = 512,
    hop = n / 4,
    fft = new FFT(n);
  const window = Float64Array.from({ length: n }, (_, i) => Math.sin((Math.PI * i) / n));
  const out = new Float32Array(mix.length);
  const real = new Float64Array(n),
    imag = new Float64Array(n),
    ref = new Float64Array(n),
    phase = new Float64Array(n);
  for (let start = hop - n; start < mix.length; start += hop) {
    for (let i = 0; i < n; i++) {
      real[i] = (mix[start + i] ?? 0) * window[i]!;
      ref[i] = (voice[start + i] ?? 0) * window[i]!;
    }
    imag.fill(0);
    phase.fill(0);
    fft.run(real, imag);
    fft.run(ref, phase);
    for (let i = 0; i < n; i++) {
      const energy = real[i]! ** 2 + imag[i]! ** 2;
      const own = ref[i]! ** 2 + phase[i]! ** 2;
      const mask = Math.max(0.015, 1 - Math.sqrt(own / (energy + 1e-12)));
      real[i]! *= mask;
      imag[i]! *= mask;
    }
    fft.run(real, imag, true);
    // Four shifted sine windows have a squared sum of two.
    for (let i = Math.max(0, -start); i < Math.min(n, mix.length - start); i++)
      out[start + i]! += (real[i]! * window[i]!) / (2 * n);
  }
  return out;
}

/** Independent, local analysis of a finished take. Nothing here feeds the draft. */
export async function splitRecording(
  samples: Float32Array,
  voice: Float32Array,
  threshold: number,
  run: NodeContext["run"],
  note: NodeContext["note"],
  emit: (part: SplitPart) => void,
): Promise<void> {
  if (voice.length < SR) throw new Error("חסרה דגימת הקול שלי");
  const speakers = new Map<string, SpeakerItem>(),
    simultaneous: SpeakerSpan[] = [];
  const unused = async (): Promise<never> => {
    throw new Error("Unsupported audio operation");
  };
  const context = { run, note, tool: unused, bytes: unused, text: unused };
  note("מזהה דוברים וחפיפות");
  const detector = await PROCESSORS.diarize!({
    ...context,
    voice,
    params: { model: "spk-base" },
    overlap: (t0, t1) => simultaneous.push({ t0, t1 }),
    emit: (_port, _kind, item) => {
      const span = item as SpeakerItem;
      if (!span.drop) speakers.set(span.id, span);
      else note("זיהוי דוברים · " + Math.round(((span.t1 * SR) / samples.length) * 100) + "%");
    },
  });
  await detector.push("in", { t: 0, x: samples });
  await detector.flush?.();
  const overlap = mergeSpans(simultaneous, 0.001);
  emit({ overlap });
  const add = (track: SplitTrack) => emit({ track });
  const isolate = async (target: Float32Array, label: string) => {
    let last = 0;
    const output = new Float32Array(samples.length);
    const processor = await PROCESSORS.isolate!({
      ...context,
      voice: target,
      params: { residue: 0.02 },
      emit: (_port, _kind, item) => {
        const { x, t } = item as AudioItem;
        output.set(x, t);
        const share = Math.floor(((t + x.length) / samples.length) * 100);
        if (share >= last + 5) {
          note(label + " · " + share + "%");
          last = share;
        }
      },
    });
    await processor.push("in", { t: 0, x: samples });
    await processor.flush?.();
    return output;
  };
  // A speaker who only interrupted may have no clean reference of their own.
  let owner: Float32Array | undefined;
  let residual: Float32Array<ArrayBuffer> | undefined;
  if (overlap.length) {
    note("מחליש את הקול שלי בזמן חפיפה");
    const mine = await isolate(voice, "החלשת הקול שלי");
    const reduced = suppressVoice(samples, mine);
    const changed = overlap.some(
      ({ t0, t1 }) => rms(mine, Math.round(t0 * SR), Math.round(t1 * SR)) > 0.0001,
    );
    if (changed) {
      owner = mine;
      residual = reduced.slice();
      add({ label: "חפיפה · הקול שלי מוחלש", spans: overlap, audio: reduced });
    }
  }
  const identified = summarizeSpeakers(speakers.values(), 0, false).speakers;
  const others = identified.filter((s) => s.me !== undefined && s.me < threshold);
  for (const s of others) {
    const name = "דובר " + (s.speaker + 1);
    // In a two-person exchange the residual already is the second voice. Another extraction
    // can lock onto the louder voice again and costs a full pass over the recording.
    if (residual && identified.length === 2 && others.length === 1 && s.overlapSeconds) {
      add({ label: name + " · בידוד משוער", spans: s.allSpans, audio: residual });
      continue;
    }
    const ref = concat(
      s.soloSpans.map((p) => samples.subarray(Math.round(p.t0 * SR), Math.round(p.t1 * SR))),
    );
    if (!ref.length) continue;
    if (ref.length < SR || !s.overlapSeconds) {
      add({ label: name + " · דיבור לבד", spans: s.soloSpans, audio: samples.slice() });
      continue;
    }
    note("מבודד את הקול של " + name);
    const audio = await isolate(ref, "בידוד " + name);
    add({
      label: name + " · בידוד משוער",
      spans: s.allSpans,
      audio: owner ? suppressVoice(audio, owner) : audio,
    });
  }
}
