export const ASSISTANT_CONCEPT_PROTOCOL = "t3-concept://";

const BUILTIN_CONCEPTS: ReadonlyArray<string> = [
  "React Native",
  "Side Chat",
  "Algarasi-PC",
  "LegendList",
  "TypeScript",
  "WebSocket",
  "Worktree",
  "Electron",
  "Legion7i",
  "SQLite",
  "Effect",
  "MCP",
  "OTA",
  "APK",
  "API",
  "Fold",
  "PR",
];

const CONCEPT_LOOKUP = new Map(BUILTIN_CONCEPTS.map((term) => [term.toLowerCase(), term]));

const CONCEPT_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_/.-])(${BUILTIN_CONCEPTS.map((term) =>
    term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  ).join("|")})(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`,
  "gu",
);

export function formatConceptHref(term: string): string {
  return `${ASSISTANT_CONCEPT_PROTOCOL}${encodeURIComponent(term)}`;
}

export function parseConceptHref(href: string): string | null {
  if (!href.startsWith(ASSISTANT_CONCEPT_PROTOCOL)) return null;
  const raw = href.slice(ASSISTANT_CONCEPT_PROTOCOL.length).trim();
  if (!raw) return null;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 && decoded.length <= 200 ? decoded : null;
  } catch {
    return null;
  }
}

export function normalizeAssistantConcept(term: string): string | null {
  return CONCEPT_LOOKUP.get(term.trim().toLowerCase()) ?? null;
}

/**
 * Wraps known plain-text concepts in `t3-concept://` markdown links so both web and mobile
 * render them as clickable subtle terms with zero streaming overhead. Skips fenced code blocks,
 * inline code, existing markdown links/images, raw URLs, and headings.
 */
export function linkifyAssistantConceptsMarkdown(markdown: string): string {
  if (!markdown) return markdown;
  const lines = markdown.split("\n");
  let activeFence: { marker: string; length: number } | null = null;
  const output: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      const length = fenceMatch[1]!.length;
      if (activeFence === null) {
        activeFence = { marker, length };
      } else if (
        marker === activeFence.marker &&
        length >= activeFence.length &&
        /^(`{3,}|~{3,})\s*$/.test(trimmed)
      ) {
        activeFence = null;
      }
      output.push(line);
      continue;
    }
    if (activeFence !== null || /^\s*#{1,6}\s/.test(line)) {
      output.push(line);
      continue;
    }
    output.push(linkifyLineSegments(line));
  }

  return output.join("\n");
}

// Protect inline code, markdown links/images, angle-bracket autolinks, and bare URLs.
const PROTECTED_SEGMENT_RE =
  /(`[^`]*`|!?\[[^\]]*\]\([^)]*\)|<[^>]+>|https?:\/\/\S+|t3-(?:thread|concept|context):\/\/\S+)/g;

function linkifyLineSegments(line: string): string {
  const parts = line.split(PROTECTED_SEGMENT_RE);
  return parts
    .map((part, index) => {
      if (index % 2 === 1 || !part) return part;
      return part.replace(CONCEPT_PATTERN, (match) => `[${match}](${formatConceptHref(match)})`);
    })
    .join("");
}

/**
 * Builds the concise prompt sent to a quiet background Side Chat when the user asks to explain
 * a concept or selected text. Never modifies files or runs choices in the main thread.
 */
export function buildExplainPrompt(input: {
  readonly text: string;
  readonly contextSnippet?: string | undefined;
}): string {
  const target = input.text.trim().slice(0, 600);
  const context = input.contextSnippet?.trim().slice(0, 800);
  const parts = [
    `Explain "${target}" briefly and clearly in the same language as the conversation.`,
    "Keep it compact (3-5 short lines or bullets) and practical for this thread's context.",
    "Do not edit files, run commands, or execute choices from the main thread.",
  ];
  if (context && context !== target) {
    parts.push(`Context snippet:\n> ${context.replace(/\n+/g, "\n> ")}`);
  }
  return parts.join("\n\n");
}
