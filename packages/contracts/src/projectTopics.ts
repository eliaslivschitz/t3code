import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ThreadTopic } from "./threadTags.ts";

export const ProjectTopicsOrganizeInput = Schema.Struct({ projectId: ProjectId });
export type ProjectTopicsOrganizeInput = typeof ProjectTopicsOrganizeInput.Type;

export const ProjectTopicsOrganizeResult = Schema.Struct({
  assigned: Schema.Array(Schema.Struct({ threadId: ThreadId, topic: ThreadTopic })),
  /** `keywords` when no text generation model could answer, so title words grouped them. */
  by: Schema.Literals(["model", "keywords"]),
  /** Threads deleted, moved, given a topic, or raised above the caller's modes while organize ran; each kept what it had. */
  skipped: NonNegativeInt,
  /** Unarchived threads the caller may change that still have no topic. */
  remaining: NonNegativeInt,
});
export type ProjectTopicsOrganizeResult = typeof ProjectTopicsOrganizeResult.Type;

export const ThreadTopicSetInput = Schema.Struct({
  threadId: ThreadId,
  /** Null leaves the thread without a topic, for the next organize to place. */
  topic: Schema.NullOr(ThreadTopic),
});
export type ThreadTopicSetInput = typeof ThreadTopicSetInput.Type;

export const ThreadTopicSetResult = Schema.Struct({ topic: Schema.NullOr(ThreadTopic) });
export type ThreadTopicSetResult = typeof ThreadTopicSetResult.Type;

export const ProjectTopicRenameInput = Schema.Struct({
  projectId: ProjectId,
  from: ThreadTopic,
  /** An existing topic's name merges the two. */
  to: ThreadTopic,
});
export type ProjectTopicRenameInput = typeof ProjectTopicRenameInput.Type;

export const ProjectTopicRenameResult = Schema.Struct({
  /** The name the threads carry now, spelled as the topic merged into spells it. */
  topic: ThreadTopic,
  moved: NonNegativeInt,
  /** Threads deleted, moved, given another topic, or raised above the caller's modes while the rename ran; each kept what it had. */
  skipped: NonNegativeInt,
});
export type ProjectTopicRenameResult = typeof ProjectTopicRenameResult.Type;

/** The topics of the project's unarchived threads, most threads first. */
export const ProjectTopicsListResult = Schema.Struct({
  topics: Schema.Array(Schema.Struct({ name: ThreadTopic, threads: NonNegativeInt })),
});
export type ProjectTopicsListResult = typeof ProjectTopicsListResult.Type;
