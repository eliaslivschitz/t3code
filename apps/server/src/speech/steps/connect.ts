import { openRehearing, withReheard } from "@t3tools/client-runtime/voice-input/rehearing";
import { SPEECH_STREAM_MAX_CHUNK_BYTES, type SpeechReheard } from "@t3tools/contracts/speech";
import type { SpeechStepCard } from "@t3tools/contracts/speechSteps";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";

import type { HexLiveSession, HexServiceError } from "../hex/HexService.ts";
import { float32ToPcm16, LiveSession, type LiveReply } from "../hex/live.ts";
import {
  decodeSpeechPcm,
  SpeechInvalidAudioError,
  type SpeechError,
  type SpeechStream,
  type SpeechStreamWire,
} from "../SpeechService.ts";
import { concat, SR, type StepsReply } from "@t3tools/sound-studio/steps";
import type { SpeechSteps, SteppedDictation } from "./SpeechSteps.ts";

/** Twice in a frame at most. The app gives up on a frame that has no answer after 25 s. */
const FRAME_LIMIT_MS = 5_000;
/** Hex refuses a frame of more than 16 s, and sound that was held back can come at once. */
const HEX_FRAME = 5 * SR;
const RECORDING_FRAME = 5 * SR;

const join = (a: string, b: string) => [a, b].filter(Boolean).join(" ");
function* pieces(x: Float32Array, size: number) {
  for (let at = 0; at < x.length; at += size) yield x.slice(at, at + size);
}

type Sound = Float32Array<ArrayBuffer>;
/** What a recognition writes for some sound. */
export type Recognize<E, R> = (heard: Sound) => Effect.Effect<string, E, R>;
export type SecondHearing = {
  /** Takes new stretches and gives what was answered by now. After the last sound it waits a while. */
  readonly take: (
    replies: ReadonlyArray<StepsReply>,
    last: boolean,
  ) => Effect.Effect<ReadonlyArray<SpeechReheard>>;
  /** What a tried way tells about it, with the text that the draft holds then. */
  readonly card: (text?: string) => SpeechStepCard;
};
/**
 * Hears the words that a dictation wrote once more, while it goes on. They go through the steps
 * that its own words go through, so they get the same marks.
 */
export const secondHearing = Effect.fn("speech.secondHearing")(function* <E, R>(
  { rehearing }: SteppedDictation,
  steps: Pick<SpeechSteps["Service"], "open">,
  recognize: Recognize<E, R>,
) {
  if (!rehearing) return undefined;
  const run = yield* FiberSet.makeRuntimePromise<R>();
  /** Undefined when a step was left out: the words would lose the marks that they have. */
  const hear = Effect.fnUntraced(function* (sound: Sound) {
    if (!rehearing.steps) return yield* recognize(sound);
    const dictation = yield* steps.open(rehearing.steps);
    if (!dictation) return undefined;
    const text = yield* steppedRecording(dictation, sound, recognize);
    return dictation.cards().some(({ failed }) => failed !== undefined) ? undefined : text;
  }, Effect.scoped);
  let ready: SpeechReheard[] = [];
  const asked = yield* Effect.acquireRelease(
    Effect.sync(() =>
      openRehearing<NonNullable<StepsReply["rehear"]>[number]>({
        wait: rehearing.wait,
        ask: async ({ sound }, signal) => {
          const text = await run(hear(sound), { signal });
          if (text === undefined) throw new Error("A step was left out.");
          return text;
        },
        onReheard: (words) => ready.push(words),
      }),
    ),
    ({ close }) => Effect.sync(close),
  );
  return {
    take: Effect.fnUntraced(function* (replies: ReadonlyArray<StepsReply>, last: boolean) {
      for (const { rehear = [] } of replies) for (const stretch of rehear) asked.add(stretch);
      if (last) yield* Effect.promise(asked.settle);
      const words = ready;
      ready = [];
      return words;
    }),
    card: asked.card,
  };
});

/**
 * Hex live dictation through the user's steps, with the same one reply per frame. Hex is opened
 * only once the steps use the recognition; until then the pauses of the reply are measured on the
 * microphone's own sound, the way Hex measures them.
 */
export const steppedHexLive = Effect.fn("speech.steppedHexLive")(function* (
  dictation: SteppedDictation,
  openHex: Effect.Effect<HexLiveSession, HexServiceError, Scope.Scope>,
  second?: SecondHearing,
) {
  const open = openHex.pipe(Scope.provide(yield* Effect.scope));
  let hex = dictation.usesEngine ? yield* open : undefined;
  const sessionId = hex?.sessionId ?? `steps-${(yield* Clock.currentTimeMillis).toString(36)}`;
  const meter = new LiveSession();
  let seq = 0;
  let fed = 0;
  /** The first sample without final words. The steps give the recognition sound of the same length. */
  let settled = 0;

  const hear = Effect.fnUntraced(function* (heard: Float32Array, final: boolean) {
    hex ??= yield* open;
    const parts = [...pieces(heard, HEX_FRAME)];
    if (!parts.length) parts.push(new Float32Array(0));
    let add = "";
    let reply: LiveReply | undefined;
    for (const [i, part] of parts.entries()) {
      reply = yield* hex.step(float32ToPcm16(part), final && i === parts.length - 1);
      add = join(add, reply.add);
    }
    return { ...reply!, add };
  });

  return {
    sessionId,
    // Untraced: it runs for every frame.
    step: Effect.fnUntraced(function* (pcm16, final) {
      const began = yield* Clock.currentTimeMillis;
      const raw = Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength & ~1);
      const limit = final ? undefined : FRAME_LIMIT_MS;
      const sound = raw.length ? decodeSpeechPcm(raw, "pcm16") : new Float32Array(0);
      const before = yield* dictation.sound(sound, final, limit);
      let after: StepsReply | undefined;
      let reply: LiveReply;
      if (before.usesEngine) {
        reply = yield* hear(before.heard, final);
        after = yield* dictation.said(reply.add, reply.tentative, final, limit);
      } else {
        reply = yield* Effect.promise(() => meter.push(raw, final, async () => ""));
      }
      const { tentative, open: waiting, held } = after ?? before;
      const reheard = yield* (
        second?.take(after ? [before, after] : [before], final) ?? Effect.succeed([])
      );
      fed += sound.length;
      if (!held)
        settled = Math.max(
          settled,
          Math.min(fed, before.keepFrom) - (after ? ((reply.heldMs ?? 0) * SR) / 1_000 : 0),
        );
      return {
        ...reply,
        add: join(before.add, after?.add ?? ""),
        tentative,
        ...((before.unsaid || after?.unsaid) && { unsaid: true as const }),
        ...(reheard.length && { reheard }),
        open: reply.open || waiting,
        heldMs: ((fed - settled) * 1_000) / SR,
        hexMs: (yield* Clock.currentTimeMillis) - began,
        sessionId,
        seq: ++seq,
      };
    }),
    cancel: Effect.suspend(() => hex?.cancel ?? Effect.void),
  } satisfies HexLiveSession;
});

/** The built-in streaming recognition through the user's steps. */
export const steppedStream = Effect.fn("speech.steppedStream")(function* (
  dictation: SteppedDictation,
  openStream: Effect.Effect<SpeechStream, SpeechError, Scope.Scope>,
  wire: SpeechStreamWire,
) {
  const open = openStream.pipe(Scope.provide(yield* Effect.scope));
  let stream = dictation.usesEngine ? yield* open : undefined;
  let revision = 0;
  /** What steps wrote without the recognition. */
  let written = "";
  let live: Effect.Success<ReturnType<SpeechStream["feed"]>>["text"] = null;
  const samples = SPEECH_STREAM_MAX_CHUNK_BYTES / (wire.audioEncoding === "pcm16" ? 2 : 4);

  const hear = Effect.fnUntraced(function* (heard: Float32Array) {
    stream ??= yield* open;
    for (const part of pieces(heard, samples))
      live = (yield* stream.feed(
        wire.audioEncoding === "pcm16" ? float32ToPcm16(part) : new Uint8Array(part.buffer),
      )).text;
    return stream;
  });

  return {
    // Untraced: it runs for every frame.
    feed: Effect.fnUntraced(function* (pcm) {
      const sound = yield* samplesOf(pcm, wire.audioEncoding);
      const reply = yield* dictation.sound(sound, false, FRAME_LIMIT_MS);
      written = join(written, reply.add);
      revision += 1;
      if (reply.usesEngine) yield* hear(reply.heard);
      if (!wire.partialText) return { revision, text: null };
      if (reply.textSteps) {
        const open = live ? join(live.committed, live.tentative) : "";
        const { tentative } = yield* dictation.said("", open, false, FRAME_LIMIT_MS);
        return { revision, text: tentative ? { committed: written, tentative } : null };
      }
      if (!reply.usesEngine)
        return { revision, text: { committed: written, tentative: reply.tentative } };
      return {
        revision,
        text: live && written ? { ...live, committed: `${written} ${live.committed}` } : live,
      };
    }),
    finish: Effect.gen(function* () {
      const reply = yield* dictation.sound(new Float32Array(0), true);
      written = join(written, reply.add);
      if (!reply.usesEngine) return written;
      const text = yield* (yield* hear(reply.heard)).finish;
      return join(written, (yield* dictation.said(text, "", true)).add);
    }),
  } satisfies SpeechStream;
});

/** Any encoding but m4a as samples. */
export const samplesOf = (bytes: Uint8Array, encoding: SpeechStreamWire["audioEncoding"]) =>
  Effect.try({
    try: () => decodeSpeechPcm(bytes, encoding),
    catch: (cause) => cause as SpeechInvalidAudioError,
  });

/** A whole recording through the user's steps; `recognize` is not asked when they write themselves. */
export const steppedRecording = Effect.fn("speech.steppedRecording")(function* <E, R>(
  dictation: SteppedDictation,
  recording: Float32Array,
  recognize: Recognize<E, R>,
  second?: SecondHearing,
) {
  let text = "";
  let usesEngine = dictation.usesEngine;
  const reheard: SpeechReheard[] = [];
  const heard: Float32Array[] = [];
  let left = recording.length;
  for (const part of pieces(recording, RECORDING_FRAME)) {
    left -= part.length;
    const reply = yield* dictation.sound(part, left === 0);
    text = join(text, reply.add);
    heard.push(reply.heard);
    ({ usesEngine } = reply);
    if (second) reheard.push(...(yield* second.take([reply], left === 0)));
  }
  text = withReheard(text, reheard);
  const sound = concat(heard);
  if (!usesEngine || !sound.length) return text;
  return join(text, (yield* dictation.said(yield* recognize(sound), "", true)).add);
});
