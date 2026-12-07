export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface DraftEdit {
  readonly old: string;
  readonly new: string;
}

export interface AcceptedEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

const MAX_EDITS = 3;
const MAX_CHARS = 40;
const MAX_WORDS = 3;

/** One dictated range can be corrected. Split ownership would mix in text the user typed. */
export function singleOwnedRange(ranges: readonly TextRange[]): TextRange | null {
  if (ranges.length !== 1) return null;
  const range = ranges[0];
  if (!range || range.end <= range.start) return null;
  return range;
}

function wordCount(value: string): number {
  return value.trim().split(/\s+/u).filter(Boolean).length;
}

function charCount(value: string): number {
  return [...value].length;
}

function primaryScript(value: string): "he" | "latin" | "mixed" | "other" {
  let hebrew = 0;
  let latin = 0;
  for (const char of value) {
    if (/\p{Script=Hebrew}/u.test(char)) hebrew += 1;
    else if (/\p{Script=Latin}/u.test(char)) latin += 1;
  }
  if (hebrew > 0 && latin > 0) return "mixed";
  if (hebrew > 0) return "he";
  if (latin > 0) return "latin";
  return "other";
}

function overlaps(start: number, end: number, range: TextRange): boolean {
  return end > range.start && start < range.end;
}

function protectedToken(value: string): boolean {
  return (
    /[A-Za-z][a-z0-9]*[A-Z]/.test(value) ||
    /^[A-Z]{2,}$/.test(value) ||
    value.includes("/") ||
    value.includes("://") ||
    value.includes("_") ||
    value.includes("\\")
  );
}

function insideToken(text: string, start: number, end: number): boolean {
  const ident = /[\p{L}\p{N}_./\\-]/u;
  return ident.test(text[start - 1] ?? "") || ident.test(text[end] ?? "");
}

/**
 * Keeps edits that match once inside the owned range and leaves code, paths, and the caret alone.
 * Offsets are in `text`, which is the draft the model was shown.
 */
export function acceptDraftEdits(input: {
  readonly text: string;
  readonly range: TextRange;
  readonly edits: readonly DraftEdit[];
  readonly protectedRanges?: readonly TextRange[];
  readonly cursor?: number | null;
  readonly terms?: readonly string[];
}): readonly AcceptedEdit[] {
  const { range } = input;
  if (range.start < 0 || range.end > input.text.length || range.end <= range.start) return [];
  const span = input.text.slice(range.start, range.end);
  const terms = new Set((input.terms ?? []).map((term) => term.toLowerCase()));
  const accepted: AcceptedEdit[] = [];
  const claimed: TextRange[] = [];
  for (const edit of input.edits) {
    if (accepted.length >= MAX_EDITS) break;
    const oldText = edit.old;
    const newText = edit.new;
    if (!oldText || oldText === newText) continue;
    if (charCount(oldText) > MAX_CHARS || charCount(newText) > MAX_CHARS) continue;
    if (wordCount(oldText) > MAX_WORDS || wordCount(newText) > MAX_WORDS) continue;
    if (protectedToken(oldText) || protectedToken(newText)) continue;
    const fromScript = primaryScript(oldText);
    const toScript = primaryScript(newText);
    if (
      fromScript !== "other" &&
      toScript !== "other" &&
      fromScript !== toScript &&
      !terms.has(newText.toLowerCase())
    ) {
      continue;
    }
    const local = span.indexOf(oldText);
    if (local < 0 || span.indexOf(oldText, local + 1) !== -1) continue;
    if (insideToken(span, local, local + oldText.length)) continue;
    const start = range.start + local;
    const end = start + oldText.length;
    if (claimed.some((claimedRange) => overlaps(start, end, claimedRange))) continue;
    if (input.protectedRanges?.some((protectedRange) => overlaps(start, end, protectedRange))) {
      continue;
    }
    const cursor = input.cursor;
    if (cursor != null && cursor >= start && cursor < end) continue;
    accepted.push({ start, end, replacement: newText });
    claimed.push({ start, end });
  }
  return accepted;
}

/** The owned span after accepted edits, or null when nothing in that span changed. */
export function replacementForRange(
  text: string,
  range: TextRange,
  edits: readonly AcceptedEdit[],
): string | null {
  const local = edits
    .filter((edit) => edit.start >= range.start && edit.end <= range.end)
    .map((edit) => ({
      start: edit.start - range.start,
      end: edit.end - range.start,
      replacement: edit.replacement,
    }))
    .sort((left, right) => right.start - left.start);
  if (local.length === 0) return null;
  let span = text.slice(range.start, range.end);
  for (const edit of local) {
    span = span.slice(0, edit.start) + edit.replacement + span.slice(edit.end);
  }
  return span === text.slice(range.start, range.end) ? null : span;
}
