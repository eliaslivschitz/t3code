export interface AssistantChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly description?: string;
}

export interface AssistantChoiceBlock {
  readonly id: string;
  readonly prompt?: string;
  readonly multiSelect: boolean;
  readonly options: ReadonlyArray<AssistantChoiceOption>;
}

export type AssistantChoiceMarkdownSegment =
  | { readonly kind: "markdown"; readonly markdown: string; readonly sourceOffset: number }
  | {
      readonly kind: "choices";
      readonly sourceOffset: number;
      readonly block: AssistantChoiceBlock;
    };

const MAX_OPTIONS = 12;
const MAX_TEXT = 280;
const MAX_ID = 120;
const CHOICE_FENCE_LANG = "t3-choices";

function nonEmptyString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

/**
 * Strictly validates a fenced `t3-choices` JSON payload. Returns null on any malformed,
 * ambiguous, or oversized payload so prose and code blocks are never misclassified as choices.
 */
export function parseAssistantChoicesBlock(raw: string): AssistantChoiceBlock | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 8192) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const id = nonEmptyString(record.id, MAX_ID);
  if (!id) return null;
  if (record.prompt !== undefined && typeof record.prompt !== "string") return null;
  const prompt =
    record.prompt !== undefined
      ? (nonEmptyString(record.prompt, MAX_TEXT) ?? undefined)
      : undefined;
  if (record.multiSelect !== undefined && typeof record.multiSelect !== "boolean") return null;
  const multiSelect = record.multiSelect === true;
  if (
    !Array.isArray(record.options) ||
    record.options.length === 0 ||
    record.options.length > MAX_OPTIONS
  ) {
    return null;
  }
  const seenIds = new Set<string>();
  const options: AssistantChoiceOption[] = [];
  for (let index = 0; index < record.options.length; index += 1) {
    const entry = record.options[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const item = entry as Record<string, unknown>;
    const label = nonEmptyString(item.label, MAX_TEXT);
    if (!label) return null;
    const optionId =
      item.id === undefined ? `option-${index + 1}` : nonEmptyString(item.id, MAX_ID);
    if (!optionId || seenIds.has(optionId)) return null;
    seenIds.add(optionId);
    const value =
      item.value === undefined ? `${index + 1}. ${label}` : nonEmptyString(item.value, MAX_TEXT);
    if (!value) return null;
    if (item.description !== undefined && typeof item.description !== "string") return null;
    const description =
      item.description !== undefined
        ? (nonEmptyString(item.description, MAX_TEXT) ?? undefined)
        : undefined;
    options.push({ id: optionId, label, value, ...(description ? { description } : {}) });
  }
  return {
    id,
    ...(prompt ? { prompt } : {}),
    multiSelect,
    options,
  };
}

/**
 * Splits markdown around top-level ```t3-choices fenced blocks.
 * Plain numbered lists, normal links, and other code fences are left untouched.
 * An unclosed `t3-choices` fence (mid-stream) is held back so raw JSON never flashes.
 */
export function splitAssistantChoices(
  markdown: string,
): ReadonlyArray<AssistantChoiceMarkdownSegment> {
  if (!markdown.includes(CHOICE_FENCE_LANG)) {
    return [{ kind: "markdown", markdown, sourceOffset: 0 }];
  }
  const segments: AssistantChoiceMarkdownSegment[] = [];
  let bufferStart = 0;
  let offset = 0;
  let activeFence: {
    marker: string;
    length: number;
    lang: string;
    start: number;
    bodyStart: number;
  } | null = null;

  const pushMarkdown = (end: number) => {
    if (end > bufferStart) {
      segments.push({
        kind: "markdown",
        markdown: markdown.slice(bufferStart, end),
        sourceOffset: bufferStart,
      });
    }
  };

  while (offset < markdown.length) {
    const newline = markdown.indexOf("\n", offset);
    const lineEnd = newline === -1 ? markdown.length : newline;
    const nextOffset = newline === -1 ? markdown.length : newline + 1;
    const line = markdown.slice(offset, lineEnd).replace(/\r$/, "");
    const fenceMatch = /^(`{3,}|~{3,})([^\n]*)$/.exec(line);

    if (activeFence === null) {
      if (fenceMatch) {
        const marker = fenceMatch[1]!;
        const info = fenceMatch[2]!.trim().toLowerCase();
        activeFence = {
          marker: marker[0]!,
          length: marker.length,
          lang: info.split(/\s+/)[0] ?? "",
          start: offset,
          bodyStart: nextOffset,
        };
      }
    } else if (
      fenceMatch &&
      fenceMatch[1]![0] === activeFence.marker &&
      fenceMatch[1]!.length >= activeFence.length &&
      fenceMatch[2]!.trim() === ""
    ) {
      if (activeFence.lang === CHOICE_FENCE_LANG) {
        const body = markdown.slice(activeFence.bodyStart, offset);
        const block = parseAssistantChoicesBlock(body);
        if (block) {
          pushMarkdown(activeFence.start);
          segments.push({ kind: "choices", sourceOffset: activeFence.start, block });
          bufferStart = nextOffset;
        }
      }
      activeFence = null;
    }

    offset = nextOffset;
  }

  if (activeFence?.lang === CHOICE_FENCE_LANG) {
    pushMarkdown(activeFence.start);
  } else {
    pushMarkdown(markdown.length);
  }

  return segments.length > 0 ? segments : [{ kind: "markdown", markdown: "", sourceOffset: 0 }];
}

/**
 * Unambiguous reply text sent when the user selects option(s) from an explicit choice block.
 */
export function formatAssistantChoiceReply(
  block: AssistantChoiceBlock,
  selectedOptions: ReadonlyArray<AssistantChoiceOption>,
): string {
  const answers = selectedOptions.map((option) => option.value).join("\n");
  if (!block.prompt) return answers;
  return `${block.prompt}\n${answers}`;
}

export function assistantChoiceSubmissionKey(
  threadKey: string,
  messageId: string,
  choiceId: string,
): string {
  return `${threadKey}\u0000${messageId}\u0000${choiceId}`;
}
