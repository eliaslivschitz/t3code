import type { AcceptedEdit } from "./draftCorrection.ts";

export type DraftCorrectionEdit = AcceptedEdit;

export type DraftDiffSegmentKind =
  | "equal"
  | "deleted"
  | "inserted"
  | "merged"
  | "replaced"
  | "rewritten";

export interface DraftDiffSegment {
  readonly kind: DraftDiffSegmentKind;
  readonly before: string;
  readonly after: string;
  readonly direction?: "join" | "split";
}

export interface DraftCorrectionDiff {
  readonly mode: "inline" | "rewritten";
  readonly before: string;
  readonly after: string;
  readonly changedCount: number;
  readonly segments: readonly DraftDiffSegment[];
}

const WORD_TOKEN_RE = /[\p{L}\p{N}\p{M}\u05F3\u05F4\u05BE]/u;

function countWords(value: string): number {
  return value
    .trim()
    .split(/\s+/u)
    .filter((token) => WORD_TOKEN_RE.test(token)).length;
}

/** Wraps mixed-direction runs in Unicode FSI/PDI isolates for BiDi-safe rendering. */
export function wrapBidiIsolate(text: string): string {
  return `\u2068${text}\u2069`;
}

function classifyEdit(
  orig: string,
  next: string,
  spanWords: number,
  editCount: number,
): {
  readonly kind: Exclude<DraftDiffSegmentKind, "equal">;
  readonly direction?: "join" | "split";
} {
  const origWords = countWords(orig);
  const nextWords = countWords(next);
  if (origWords === 0 && nextWords > 0) return { kind: "inserted" };
  if (origWords > 0 && nextWords === 0) return { kind: "deleted" };
  if (origWords > 1 && nextWords === 1) return { kind: "merged", direction: "join" };
  if (origWords === 1 && nextWords > 1) return { kind: "merged", direction: "split" };
  if (editCount === 1 && spanWords >= 3 && origWords > 0 && origWords / spanWords >= 0.75) {
    return { kind: "rewritten" };
  }
  if (orig.length === 0 && next.length > 0) return { kind: "inserted" };
  if (orig.length > 0 && next.length === 0) return { kind: "deleted" };
  return { kind: "replaced" };
}

/** Builds a lossless segmented diff directly from validated non-overlapping draft edits. */
export function diffFromDraftEdits(
  span: string,
  edits: readonly DraftCorrectionEdit[],
): DraftCorrectionDiff {
  const sorted = [...edits]
    .filter((edit) => edit.start >= 0 && edit.end >= edit.start && edit.end <= span.length)
    .sort((left, right) => left.start - right.start || left.end - right.end);

  const nonOverlapping: DraftCorrectionEdit[] = [];
  let guard = 0;
  for (const edit of sorted) {
    if (edit.start < guard) continue;
    const orig = span.slice(edit.start, edit.end);
    if (orig === edit.replacement) continue;
    nonOverlapping.push(edit);
    guard = edit.end;
  }

  const spanWords = countWords(span);
  const segments: DraftDiffSegment[] = [];
  let cursor = 0;
  let after = "";
  let changedCount = 0;
  let mode: "inline" | "rewritten" = "inline";

  for (const edit of nonOverlapping) {
    if (edit.start > cursor) {
      const equal = span.slice(cursor, edit.start);
      segments.push({ kind: "equal", before: equal, after: equal });
      after += equal;
    }
    const orig = span.slice(edit.start, edit.end);
    const next = edit.replacement;
    const classified = classifyEdit(orig, next, spanWords, nonOverlapping.length);
    if (classified.kind === "rewritten") mode = "rewritten";
    segments.push({
      kind: classified.kind,
      before: orig,
      after: next,
      ...(classified.direction ? { direction: classified.direction } : {}),
    });
    after += next;
    changedCount += 1;
    cursor = edit.end;
  }

  if (cursor < span.length) {
    const equal = span.slice(cursor);
    segments.push({ kind: "equal", before: equal, after: equal });
    after += equal;
  }

  return { mode, before: span, after, changedCount, segments };
}
