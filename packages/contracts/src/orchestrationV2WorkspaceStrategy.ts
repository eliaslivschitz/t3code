import * as Schema from "effect/Schema";

import { GitRefName, NonBlankString, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PROJECT_TRACKED_FOLDERS_MAX } from "./project.ts";

// Lives outside orchestrationV2.ts because magicComposer.ts needs it and orchestrationV2.ts imports
// magicComposer.ts: as a circle, any file that loaded orchestrationV2.ts first failed to load.

export const WorktreeLaunchStrategy = Schema.Struct({
  type: Schema.Literal("worktree"),
  baseRef: GitRefName,
  branch: Schema.optional(GitRefName),
  startFromOrigin: Schema.optional(Schema.Boolean),
  repositories: Schema.optional(
    Schema.Array(Schema.Struct({ path: NonBlankString }))
      .check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX))
      .annotate({
        description: "Tracked Git folders to give a worktree. Default: all, or none above 8.",
      }),
  ),
  /** `repositories` were picked for an agent that could not name them: a discovered one that fails is skipped. */
  discoveredOptional: Schema.optional(Schema.Boolean),
});

export const ExistingWorkspaceLaunchStrategies = [
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.optional(GitRefName),
  }),
] as const;
export const OrchestrationV2ThreadLaunchWorkspaceStrategy = Schema.Union([
  ...ExistingWorkspaceLaunchStrategies,
  WorktreeLaunchStrategy,
]);
export type OrchestrationV2ThreadLaunchWorkspaceStrategy =
  typeof OrchestrationV2ThreadLaunchWorkspaceStrategy.Type;
