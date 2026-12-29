import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import {
  SAVED_PROMPT_BODY_MAX_LENGTH,
  SAVED_PROMPT_CATEGORY_MAX_LENGTH,
  SAVED_PROMPT_TITLE_MAX_LENGTH,
  type SavedPrompt,
  type SavedPromptInput,
  savedPromptsOverLimit,
  updateSavedPrompts,
} from "@t3tools/contracts/savedPrompts";
import type { ServerConfig } from "@t3tools/contracts/server";
import { normalizeSearchText } from "@t3tools/shared/searchRanking";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

type PromptsConfig = Pick<ServerConfig, "environment" | "managedPolicy" | "settings">;

const NO_PROMPTS: ReadonlyArray<SavedPrompt> = [];

/** An older server drops saved prompts without a word, so its composer does not offer them. */
export const supportsSavedPrompts = (config: PromptsConfig | null | undefined): boolean =>
  config?.environment.capabilities.savedPrompts === true;

export const savedPromptsOf = (
  config: PromptsConfig | null | undefined,
): ReadonlyArray<SavedPrompt> => config?.settings.savedPrompts ?? NO_PROMPTS;

/** `canWriteSettings` is the session's `settings:write`, which every change of the library needs. */
export const canManageSavedPrompts = (
  config: PromptsConfig | null | undefined,
  canWriteSettings: boolean,
): boolean =>
  canWriteSettings &&
  supportsSavedPrompts(config) &&
  !isManagedSettingPath(config?.managedPolicy, "savedPrompts");

export interface SavedPromptGroup {
  readonly category: string;
  readonly prompts: ReadonlyArray<SavedPrompt>;
}

/** The library as a picker shows it; `query` keeps the prompts that hold each of its words. */
export function savedPromptGroups(
  prompts: ReadonlyArray<SavedPrompt>,
  query = "",
): ReadonlyArray<SavedPromptGroup> {
  const words = normalizeSearchText(query).split(" ");
  const groups = new Map<string, SavedPrompt[]>();
  // Two machines can give new prompts the same place before they sync.
  const ordered = [...prompts].sort(
    (left, right) =>
      left.order - right.order ||
      left.title.localeCompare(right.title) ||
      left.id.localeCompare(right.id),
  );
  for (const prompt of ordered) {
    const text = normalizeSearchText(`${prompt.title}\n${prompt.category}\n${prompt.body}`);
    if (!words.every((word) => text.includes(word))) continue;
    const group = groups.get(prompt.category);
    if (group) group.push(prompt);
    else groups.set(prompt.category, [prompt]);
  }
  return [...groups].map(([category, items]) => ({ category, prompts: items }));
}

/** The categories in use that fit what is typed so far, so a library does not collect near-copies. */
export function savedPromptCategorySuggestions(
  prompts: ReadonlyArray<SavedPrompt>,
  typed: string,
): ReadonlyArray<string> {
  const search = normalizeSearchText(typed);
  return savedPromptGroups(prompts)
    .map(({ category }) => category)
    .filter((category) => category !== typed.trim())
    .filter((category) => normalizeSearchText(category).includes(search));
}

/** What to insert for a prompt's `body` before `rest` of the message, so the two stay apart. */
export const savedPromptInsertion = (body: string, rest: string): string =>
  /\S$/u.test(body) && /^\S/u.test(rest) ? `${body} ` : body;

/** A prompt being written. `id` is of the prompt it edits, or already that of the new one. */
export type SavedPromptDraft = SavedPromptInput;

export const newSavedPromptDraft = (id: string): SavedPromptDraft => ({
  id,
  title: "",
  category: "",
  body: "",
});

export function savedPromptDraftChanged(
  draft: SavedPromptDraft,
  prompts: ReadonlyArray<SavedPrompt>,
): boolean {
  const saved = prompts.find(({ id }) => id === draft.id) ?? newSavedPromptDraft(draft.id);
  return (
    draft.title !== saved.title || draft.category !== saved.category || draft.body !== saved.body
  );
}

/**
 * What to save of `draft`: `input` once every field is filled, and `problem` when it does not fit.
 * The text stays as it was typed, because spaces and lines at its ends are part of it.
 */
export function readSavedPromptDraft(
  draft: SavedPromptDraft,
  prompts: ReadonlyArray<SavedPrompt>,
  resolve: M = mSource,
): { readonly input: SavedPromptInput | null; readonly problem: string | null } {
  const input = { ...draft, title: draft.title.trim(), category: draft.category.trim() };
  const problem =
    input.title.length > SAVED_PROMPT_TITLE_MAX_LENGTH
      ? resolve(
          msg`Use ${{ max: SAVED_PROMPT_TITLE_MAX_LENGTH }} characters or fewer for the title.`,
        )
      : input.category.length > SAVED_PROMPT_CATEGORY_MAX_LENGTH
        ? resolve(
            msg`Use ${{ max: SAVED_PROMPT_CATEGORY_MAX_LENGTH }} characters or fewer for the category.`,
          )
        : input.body.length > SAVED_PROMPT_BODY_MAX_LENGTH
          ? resolve(
              msg`Use ${{ max: SAVED_PROMPT_BODY_MAX_LENGTH }} characters or fewer for the prompt.`,
            )
          : savedPromptsOverLimit(updateSavedPrompts(prompts, { upsert: [input] })) !== null
            ? resolve(msg("Your library is full. Delete or shorten a prompt first."))
            : null;
  const filled = input.title !== "" && input.category !== "" && input.body.trim() !== "";
  return { input: filled && problem === null ? input : null, problem };
}
