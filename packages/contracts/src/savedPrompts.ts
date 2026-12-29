import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SAVED_PROMPT_TITLE_MAX_LENGTH = 200;
export const SAVED_PROMPT_CATEGORY_MAX_LENGTH = 80;
export const SAVED_PROMPT_BODY_MAX_LENGTH = 32_000;
export const SAVED_PROMPTS_MAX_COUNT = 500;
/** Every connecting client downloads the library with the settings, so all texts share one limit. */
export const SAVED_PROMPTS_MAX_TOTAL_LENGTH = 500_000;

/** Also the end of the prompt's sync key, which has a limit of its own. */
const SavedPromptId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

/** A prompt as someone writes it; its text is kept to the character. */
export const SavedPromptInput = Schema.Struct({
  id: SavedPromptId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(SAVED_PROMPT_TITLE_MAX_LENGTH)),
  category: TrimmedNonEmptyString.check(Schema.isMaxLength(SAVED_PROMPT_CATEGORY_MAX_LENGTH)),
  body: Schema.String.check(
    Schema.isPattern(/\S/u),
    Schema.isMaxLength(SAVED_PROMPT_BODY_MAX_LENGTH),
  ),
});
export type SavedPromptInput = typeof SavedPromptInput.Type;

export const SavedPrompt = Schema.Struct({
  ...SavedPromptInput.fields,
  /** Its place in the library, given when it is added. Synced lists do not keep one themselves. */
  order: Schema.Int,
});
export type SavedPrompt = typeof SavedPrompt.Type;

/** Which limit of the whole library `prompts` would break. */
export function savedPromptsOverLimit(
  prompts: ReadonlyArray<SavedPrompt>,
): "count" | "length" | null {
  if (prompts.length > SAVED_PROMPTS_MAX_COUNT) return "count";
  const length = prompts.reduce((total, { body }) => total + body.length, 0);
  return length > SAVED_PROMPTS_MAX_TOTAL_LENGTH ? "length" : null;
}

export const SavedPrompts = Schema.Array(SavedPrompt).check(
  Schema.makeFilter((prompts) => savedPromptsOverLimit(prompts) === null, {
    expected: "a library within its limits",
  }),
);

/** Named prompts only, so a client with an old copy of the library cannot undo another's change. */
export const SavedPromptsUpdate = Schema.Struct({
  remove: Schema.optionalKey(
    Schema.Array(SavedPromptId).check(Schema.isMaxLength(SAVED_PROMPTS_MAX_COUNT)),
  ),
  upsert: Schema.optionalKey(
    Schema.Array(SavedPromptInput).check(Schema.isMaxLength(SAVED_PROMPTS_MAX_COUNT)),
  ),
});
export type SavedPromptsUpdate = typeof SavedPromptsUpdate.Type;

/** The library after `update`. A prompt that was there keeps its place; a new one goes last. */
export function updateSavedPrompts(
  prompts: ReadonlyArray<SavedPrompt>,
  { remove = [], upsert = [] }: SavedPromptsUpdate,
): ReadonlyArray<SavedPrompt> {
  const next = new Map(prompts.map((prompt) => [prompt.id, prompt]));
  for (const id of remove) next.delete(id);
  let last = prompts.reduce((order, prompt) => Math.max(order, prompt.order), 0);
  for (const prompt of upsert) {
    next.set(prompt.id, { ...prompt, order: next.get(prompt.id)?.order ?? ++last });
  }
  return [...next.values()];
}
