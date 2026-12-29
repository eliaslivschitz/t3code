import type { SpeechSteps, SpeechStepVoice } from "@t3tools/contracts/speechSteps";
import type { Options } from "../board.ts";
import type { Values } from "../pipe.ts";
import type { VoiceKind } from "../registry.ts";
import type { See } from "../see.ts";
import { encodeVoice } from "../voice-code.ts";

export const STEPS = "speechSteps";
/** The person's own way between the microphone and the draft, or nothing when it is the usual one. */
export const savedSteps = (values: Values | undefined) =>
  (values?.[STEPS] ?? null) as unknown as SpeechSteps | null;

/** Voices are heard by the computer that recognizes, so those in use are kept in the settings too. */
const keptIn = (values: Values | undefined) => savedSteps(values)?.voices ?? {};
const kindOf = (voice: { readonly word?: boolean }): VoiceKind => (voice.word ? "word" : "person");

/** The voices that a card can use: those of this device, and those of the settings. */
export function voicesOf(see: See, kind: VoiceKind): Options {
  const all = new Map<string, { readonly name: string; readonly word?: boolean }>([
    ...see.recorded.map((v) => [v.id, v] as const),
    ...Object.entries(keptIn(see.base)),
  ]);
  return [...all].flatMap(([id, v]) => (kindOf(v) === kind ? [[id, v.name] as const] : []));
}

/** A recording never changes, and writing it down takes a moment on a phone. */
const written = new WeakMap<Float32Array, string>();
function write(x: Float32Array) {
  const text = written.get(x) ?? encodeVoice(x);
  written.set(x, text);
  return text;
}
/** What the settings keep of the voices that these cards name. */
export function voicesFor(ids: readonly string[], base: Values, see: See) {
  const kept = keptIn(base);
  return Object.fromEntries(
    [...new Set(ids)].flatMap((id): readonly (readonly [string, SpeechStepVoice])[] => {
      const here = see.recorded.find((v) => v.id === id);
      if (kept[id]) return [[id, kept[id]]];
      return here
        ? [
            [
              id,
              {
                name: here.name.slice(0, 200),
                ...(here.word ? { word: true } : {}),
                sound: write(here.x),
              },
            ],
          ]
        : [];
    }),
  );
}
