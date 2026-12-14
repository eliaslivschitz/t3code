import { magicRotationCacheKey } from "@t3tools/client-runtime/state/magic-composer";
import {
  MAGIC_COMPOSER_MODEL_RANKING_LIMIT,
  type EnvironmentId,
  type MagicComposerAssessInput,
  type MagicComposerModelRecommendation,
  type MagicComposerSettings,
  type ProjectId,
  type ServerConfig,
  type ThreadId,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";

import { findModelOption, type ModelOption } from "./modelOptions.ts";

type MagicTarget =
  | { readonly kind: "existing"; readonly threadId: ThreadId }
  | { readonly kind: "new"; readonly projectId: ProjectId | null };

/** A Magic Composer assess call, with the key its answer is kept under. */
export interface MagicAssessRequest {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly input: MagicComposerAssessInput;
}

/** Whether Magic Composer runs on this kind of composer: new-thread drafts have their own switch. */
export function magicComposerRuns(
  settings: MagicComposerSettings | undefined,
  kind: MagicTarget["kind"],
): boolean {
  return kind === "new" ? settings?.newThreadEnabled === true : settings?.enabled === true;
}

/** The assess call that ranks models for a composer's text, or null when Magic Composer would skip it. */
export function magicAssessRequest(input: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly target: MagicTarget;
  readonly settings: MagicComposerSettings | undefined;
}): MagicAssessRequest | null {
  const { environmentId, text, target } = input;
  const assessTarget: MagicComposerAssessInput["target"] | null =
    target.kind === "existing"
      ? { kind: "existing", threadId: target.threadId }
      : // The server ranks nothing for a draft without a project.
        target.projectId === null
        ? null
        : { kind: "new", projectId: target.projectId };
  if (
    assessTarget === null ||
    !magicComposerRuns(input.settings, target.kind) ||
    shouldSkipMagicAssess(text, target.kind)
  ) {
    return null;
  }
  return {
    // A changed rotation ranks differently, so it asks again.
    key: JSON.stringify([
      environmentId,
      target.kind,
      target.kind === "existing" ? target.threadId : target.projectId,
      magicRotationCacheKey({ magicComposer: input.settings }),
      text,
    ]),
    environmentId,
    input: { text, target: assessTarget },
  };
}

/**
 * The recommended models the picker offers, best first, carrying the options (effort) Magic
 * Composer scored best; models the picker does not list are left out.
 */
export function magicPickOptions(
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  recommendations: ReadonlyArray<MagicComposerModelRecommendation>,
): ReadonlyArray<ModelOption> {
  const picks: ModelOption[] = [];
  for (const recommendation of recommendations) {
    const option = findModelOption(config, options, recommendation.modelSelection);
    if (option === null || picks.some((pick) => pick.key === option.key)) continue;
    const recommended = recommendation.modelSelection.options;
    picks.push(
      recommended === undefined || recommended.length === 0
        ? option
        : { ...option, selection: { ...option.selection, options: recommended } },
    );
    if (picks.length === MAGIC_COMPOSER_MODEL_RANKING_LIMIT) break;
  }
  return picks;
}
