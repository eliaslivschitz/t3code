import { parseSrt, secToSrt, srtTimeToSeconds } from "./srt.ts";

export interface TimeRange {
  readonly start: number;
  readonly end: number;
}

export interface TimedText extends TimeRange {
  readonly text: string;
}

/** Drop empty ranges and order them by start. Shared by captions and hooks. */
export function normalizeKeep(keep: ReadonlyArray<TimeRange>): Array<TimeRange> {
  return keep
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start);
}

/** One source instant, mapped through the kept ranges onto the output timeline. */
export function mapRawToOutput(time: number, segments: ReadonlyArray<TimeRange>): number {
  let cursor = 0;
  for (const segment of segments) {
    if (time >= segment.end) cursor += segment.end - segment.start;
    else if (time > segment.start) {
      cursor += time - segment.start;
      break;
    } else break;
  }
  return cursor;
}

/** A source range after the cuts. Null when the range was removed entirely. */
export function retimeRange(
  start: number,
  end: number,
  segments: ReadonlyArray<TimeRange>,
): TimeRange | null {
  if (!segments.length) return { start, end };
  const overlapping = segments.filter((segment) => end > segment.start && start < segment.end);
  const first = overlapping[0];
  const last = overlapping.at(-1);
  if (!first || !last) return null;
  const mappedStart = mapRawToOutput(Math.max(start, first.start), segments);
  const mappedEnd = mapRawToOutput(Math.min(end, last.end), segments);
  return mappedEnd > mappedStart ? { start: mappedStart, end: mappedEnd } : null;
}

/** SRT cues on the source timeline, rewritten for the cut timeline. */
export function retimeSrt(srt: string, keep: ReadonlyArray<TimeRange>): string {
  const segments = normalizeKeep(keep);
  if (!segments.length) return srt;
  const cues: Array<string> = [];
  for (const cue of parseSrt(srt)) {
    const mapped = retimeRange(
      srtTimeToSeconds(cue.startTime),
      srtTimeToSeconds(cue.endTime),
      segments,
    );
    if (!mapped) continue;
    cues.push(
      `${cues.length + 1}\n${secToSrt(mapped.start)} --> ${secToSrt(mapped.end)}\n${cue.text}`,
    );
  }
  return cues.length ? `${cues.join("\n\n")}\n` : "";
}

export function retimeHooks<T extends TimedText>(
  hooks: ReadonlyArray<T>,
  keep: ReadonlyArray<TimeRange>,
): Array<T> {
  const segments = normalizeKeep(keep);
  if (!segments.length) return [...hooks];
  return hooks.flatMap((hook) => {
    const mapped = retimeRange(hook.start, hook.end, segments);
    return mapped ? [{ ...hook, ...mapped }] : [];
  });
}
