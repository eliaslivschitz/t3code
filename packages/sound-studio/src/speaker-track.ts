import type { SpeakerItem } from "./types.ts";

export interface SpeakerSpan {
  readonly t0: number;
  readonly t1: number;
}

export type SpeakerPlayMode = "all" | "solo";

export interface PlayableTrack {
  readonly id: string;
  readonly rate: number;
  readonly samples: number;
  readonly full?: PlayableTrack;
  read(from: number, to: number): Promise<Float32Array<ArrayBuffer>>;
}

export interface SpeakerSummary {
  readonly speaker: number;
  readonly me: number | undefined;
  readonly active: boolean;
  readonly overlappingNow: boolean;
  readonly totalSeconds: number;
  readonly soloSeconds: number;
  readonly overlapSeconds: number;
  readonly turnCount: number;
  readonly allSpans: readonly SpeakerSpan[];
  readonly soloSpans: readonly SpeakerSpan[];
}

export interface MultiVoiceState {
  readonly speakers: readonly SpeakerSummary[];
  readonly parallelNow: number;
  readonly hasAnyOverlap: boolean;
}

const MERGE_GAP = 0.08;
const MIN_SOLO = 0.05;
const LIVE_TAIL_GRACE = 0.6;
const LIVE_LEAD_GRACE = 0.1;

export const speakerHearKey = (nodeId: string, speaker: number, mode: SpeakerPlayMode = "all") =>
  `speaker:${nodeId}:${speaker}:${mode}`;

export const isSpeakerHearKey = (key: string | undefined) => key?.startsWith("speaker:") ?? false;

/** Merges overlapping or near-adjacent time spans, sorted chronologically. */
export function mergeSpans(spans: readonly SpeakerSpan[], gap = MERGE_GAP): SpeakerSpan[] {
  const valid = spans
    .filter((s) => Number.isFinite(s.t0) && Number.isFinite(s.t1) && s.t1 > s.t0)
    .toSorted((a, b) => a.t0 - b.t0 || a.t1 - b.t1);
  const out: { t0: number; t1: number }[] = [];
  for (const s of valid) {
    const prev = out.at(-1);
    if (prev && s.t0 <= prev.t1 + gap) {
      if (s.t1 > prev.t1) prev.t1 = s.t1;
    } else {
      out.push({ t0: s.t0, t1: s.t1 });
    }
  }
  return out;
}

/** Subtracts `blocked` spans from `source` spans (both assumed merged and sorted). */
export function subtractSpans(
  source: readonly SpeakerSpan[],
  blocked: readonly SpeakerSpan[],
  minSeconds = MIN_SOLO,
): SpeakerSpan[] {
  const out: SpeakerSpan[] = [];
  let bi = 0;
  for (const s of source) {
    let cursor = s.t0;
    while (bi < blocked.length && blocked[bi]!.t1 <= cursor) bi++;
    let j = bi;
    while (j < blocked.length && blocked[j]!.t0 < s.t1) {
      const b = blocked[j]!;
      if (b.t0 > cursor && b.t0 - cursor >= minSeconds) {
        out.push({ t0: cursor, t1: b.t0 });
      }
      if (b.t1 > cursor) cursor = b.t1;
      if (cursor >= s.t1) break;
      j++;
    }
    if (s.t1 - cursor >= minSeconds) {
      out.push({ t0: cursor, t1: s.t1 });
    }
  }
  return out;
}

const sumDuration = (spans: readonly SpeakerSpan[]) =>
  spans.reduce((acc, s) => acc + Math.max(0, s.t1 - s.t0), 0);

/** Summarizes every detected speaker, including which voices are running in parallel right now. */
export function summarizeSpeakers(
  items: Iterable<SpeakerItem>,
  at: number,
  moving: boolean,
): MultiVoiceState {
  const raw = new Map<number, { spans: SpeakerSpan[]; me: number | undefined }>();
  for (const item of items) {
    if (item.drop || item.speaker < 0) continue;
    let entry = raw.get(item.speaker);
    if (!entry) raw.set(item.speaker, (entry = { spans: [], me: undefined }));
    entry.spans.push({ t0: item.t0, t1: item.t1 });
    if (item.me !== undefined) entry.me = item.me;
  }

  const mergedBySpeaker = new Map<number, SpeakerSpan[]>();
  for (const [speaker, entry] of raw) {
    mergedBySpeaker.set(speaker, mergeSpans(entry.spans));
  }

  const activeNow = new Map<number, boolean>();
  if (moving) {
    for (const [speaker, spans] of mergedBySpeaker) {
      const on = spans.some((s) => s.t0 <= at + LIVE_LEAD_GRACE && s.t1 >= at - LIVE_TAIL_GRACE);
      if (on) activeNow.set(speaker, true);
    }
  }
  const parallelNow = activeNow.size >= 2 ? activeNow.size : 0;

  let hasAnyOverlap = false;
  const speakers: SpeakerSummary[] = [];
  for (const [speaker, allSpans] of mergedBySpeaker) {
    const others: SpeakerSpan[] = [];
    for (const [other, spans] of mergedBySpeaker) {
      if (other !== speaker) others.push(...spans);
    }
    const otherMerged = mergeSpans(others, 0);
    const soloSpans = otherMerged.length ? subtractSpans(allSpans, otherMerged) : allSpans;
    const totalSeconds = sumDuration(allSpans);
    const soloSeconds = sumDuration(soloSpans);
    const overlapSeconds = Math.max(0, totalSeconds - soloSeconds);
    if (overlapSeconds > MIN_SOLO) hasAnyOverlap = true;
    const active = activeNow.has(speaker);
    speakers.push({
      speaker,
      me: raw.get(speaker)?.me,
      active,
      overlappingNow: active && parallelNow >= 2,
      totalSeconds,
      soloSeconds,
      overlapSeconds,
      turnCount: allSpans.length,
      allSpans,
      soloSpans,
    });
  }

  speakers.sort((a, b) =>
    moving && a.active !== b.active ? Number(b.active) - Number(a.active) : a.speaker - b.speaker,
  );
  return { speakers, parallelNow, hasAnyOverlap };
}

/**
 * Virtual track that packs one speaker's detected turns back-to-back with short pauses
 * and 10ms linear edge fades so switching voices feels immediate and click-free.
 */
export function buildSpeakerTrack(
  source: PlayableTrack,
  spans: readonly SpeakerSpan[],
  id: string,
  gapSeconds = 0.12,
): PlayableTrack {
  const rate = source.rate;
  const gapSamples = Math.round(gapSeconds * rate);
  const fadeSamples = Math.round(0.01 * rate);
  const pieces: { dst0: number; dst1: number; src0: number; src1: number }[] = [];
  let cursor = 0;

  for (const span of spans) {
    const src0 = Math.max(0, Math.min(source.samples, Math.round(span.t0 * rate)));
    const src1 = Math.max(src0, Math.min(source.samples, Math.round(span.t1 * rate)));
    const len = src1 - src0;
    if (len <= 0) continue;
    if (pieces.length > 0 && gapSamples > 0) cursor += gapSamples;
    pieces.push({ dst0: cursor, dst1: cursor + len, src0, src1 });
    cursor += len;
  }

  const total = cursor;
  return {
    id,
    rate,
    samples: total,
    async read(from: number, to: number) {
      const a = Math.max(0, from);
      const b = Math.min(total, to);
      const out = new Float32Array(Math.max(0, b - a));
      for (const p of pieces) {
        if (p.dst1 <= a) continue;
        if (p.dst0 >= b) break;
        const start = Math.max(a, p.dst0);
        const end = Math.min(b, p.dst1);
        const srcStart = p.src0 + (start - p.dst0);
        const srcEnd = p.src0 + (end - p.dst0);
        const chunk = await source.read(srcStart, srcEnd);
        const len = p.dst1 - p.dst0;
        const fade = Math.min(fadeSamples, Math.floor(len / 4));
        for (let i = 0; i < chunk.length; i++) {
          const offset = start - p.dst0 + i;
          let gain = 1;
          if (fade > 0) {
            if (offset < fade) gain = offset / fade;
            else if (offset >= len - fade) gain = (len - 1 - offset) / fade;
          }
          out[start - a + i] = chunk[i]! * gain;
        }
      }
      return out;
    },
  };
}
