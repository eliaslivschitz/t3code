import type { MagicComposerSegment } from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";

const MAX_SEGMENTS = 4;
const MAX_TITLE_CHARS = 96;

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
  if (shouldSkipMagicAssess(text, "existing")) return [];
  const trimmed = text.trim();

  let parts: string[] = [];

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim());
  const bulletLines = lines
    .filter((line) => /^(?:\d+[.)]|[-*•])\s+\S/.test(line))
    .map((line) => line.replace(/^(?:\d+[.)]|[-*•])\s+/, "").trim())
    .filter((line) => line.length >= 12);
  if (bulletLines.length >= 2) {
    parts = bulletLines;
  }

  if (parts.length < 2) {
    const paragraphs = trimmed
      .split(/\r?\n\s*\r?\n/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 18);
    if (paragraphs.length >= 2) {
      parts = paragraphs;
    }
  }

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

  if (parts.length > MAX_SEGMENTS) return [];

  return parts.map((segmentText, index) => ({
    id: `segment-${index + 1}`,
    title: summarizeTitle(segmentText),
    text: segmentText,
  }));
}

const CONNECTIVES = /\b(?:also|separately|on another note)\b|בנוסף|וגם\s+בנפרד/giu;

/**
 * True when the segments hold every word of the prompt. Routing sends segments, not the
 * prompt, so a preamble or closing line outside them would otherwise be lost.
 */
export function segmentsCoverPrompt(
  text: string,
  segments: ReadonlyArray<MagicComposerSegment>,
): boolean {
  let rest = text;
  for (const segment of segments) {
    const at = rest.indexOf(segment.text);
    if (at === -1) return false;
    rest = rest.slice(0, at) + rest.slice(at + segment.text.length);
  }
  const leftover = rest
    .replace(CONNECTIVES, "")
    .replace(/^\s*(?:\d+[.)]|[-*•])\s+/gmu, "")
    .replace(/[\s\p{P}]/gu, "");
  return leftover.length === 0;
}
