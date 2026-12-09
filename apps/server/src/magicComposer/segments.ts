import type { MagicComposerSegment } from "@t3tools/contracts";

const CONTROL_ONLY_RE =
  /^(?:ok(?:ay)?|yes|no|yep|nope|sure|continue|go|go ahead|proceed|done|thanks|thank you|thx|lgtm|approved?|confirm(?:ed)?|cancel|stop|כן|לא|סבבה|אוקיי|אוקי|המשך|תמשיך|מאשר|מאושר|תודה|ביטול|עצור)[.!?]*$/i;

const MAX_SEGMENTS = 4;
const MAX_TITLE_CHARS = 96;

export function isControlOrShortMessage(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 16) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return true;
  if (CONTROL_ONLY_RE.test(trimmed)) return true;
  return false;
}

function summarizeTitle(segment: string): string {
  const singleLine = segment.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_TITLE_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}

/**
 * Deterministically extracts 2–4 candidate independent sub-topics while preserving
 * each item's original wording. Returns empty when the prompt is a single topic.
 */
export function extractCandidateSegments(text: string): ReadonlyArray<MagicComposerSegment> {
  const trimmed = text.trim();
  if (trimmed.length < 32) return [];
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return [];
  if (CONTROL_ONLY_RE.test(trimmed)) return [];

  let parts: string[] = [];

  // 1. Numbered or bulleted list lines (`1. ...`, `- ...`, `* ...`, `• ...`).
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim());
  const bulletLines = lines
    .filter((line) => /^(?:\d+[.)]|[-*•])\s+\S/.test(line))
    .map((line) => line.replace(/^(?:\d+[.)]|[-*•])\s+/, "").trim())
    .filter((line) => line.length >= 12);
  if (bulletLines.length >= 2) {
    parts = bulletLines;
  }

  // 2. Multi-paragraph requests separated by blank lines.
  if (parts.length < 2) {
    const paragraphs = trimmed
      .split(/\r?\n\s*\r?\n/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 18);
    if (paragraphs.length >= 2) {
      parts = paragraphs;
    }
  }

  // 3. Explicit multi-topic transitions in Hebrew or English.
  if (parts.length < 2) {
    const byMarker = trimmed
      .split(
        /(?:^|\n|[.!?;]\s+)(?:בנוסף[,:\s]+|וגם\s+בנפרד[,:\s]+|also[,:\s]+|separately[,:\s]+|on another note[,:\s]+)/i,
      )
      .map((part) => part.trim())
      .filter((part) => part.length >= 18);
    if (byMarker.length >= 2) {
      parts = byMarker;
    }
  }

  if (parts.length < 2) return [];

  return parts.slice(0, MAX_SEGMENTS).map((segmentText, index) => ({
    id: `segment-${index + 1}`,
    title: summarizeTitle(segmentText),
    text: segmentText,
  }));
}
