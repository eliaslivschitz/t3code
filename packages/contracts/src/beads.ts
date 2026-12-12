import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { MessageId, ProjectId, ThreadId } from "./baseSchemas.ts";

export const BeadsSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Empty finds `bd` on PATH. */
  binaryPath: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type BeadsSettings = typeof BeadsSettings.Type;

export const DEFAULT_BEADS_SETTINGS: BeadsSettings = { enabled: false, binaryPath: "" };

export const BeadsSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
});
export type BeadsSettingsPatch = typeof BeadsSettingsPatch.Type;

/**
 * One project's Beads, worst first: off, no `bd`, no `.beads` in the project, a `.beads` that
 * `bd serve` cannot open (embedded Dolt), then the state of the project's `bd serve`.
 */
export const BeadsState = Schema.Literals([
  "off",
  "no-binary",
  "not-initialized",
  "embedded",
  "stopped",
  "starting",
  "running",
  "failed",
]);
export type BeadsState = typeof BeadsState.Type;

/** True once the project has a database, so Beads takes the thread's main control even while it is down. */
export const beadsIsSetUp = (state: BeadsState): boolean =>
  state !== "off" && state !== "no-binary" && state !== "not-initialized";

export const BeadsIssueBrief = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.Number,
  issueType: Schema.NullOr(Schema.String),
  assignee: Schema.NullOr(Schema.String),
});
export type BeadsIssueBrief = typeof BeadsIssueBrief.Type;

/** A bead this thread made, with the user message whose run created it when that is known. */
export const BeadsThreadIssue = Schema.Struct({
  ...BeadsIssueBrief.fields,
  sourceMessageId: Schema.NullOr(MessageId),
  /** Labeled `owner-closes`: only the owner closes it, from a client. */
  ownerCloses: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type BeadsThreadIssue = typeof BeadsThreadIssue.Type;

/** A project's Beads without starting anything, for Settings. */
export const BeadsProjectSummary = Schema.Struct({
  projectId: ProjectId,
  name: Schema.String,
  state: BeadsState,
  error: Schema.NullOr(Schema.String),
  /** The project's `.beads` folder, where `bd init` puts it. */
  beadsDir: Schema.String,
});
export type BeadsProjectSummary = typeof BeadsProjectSummary.Type;

export const BeadsStatus = Schema.Struct({
  enabled: Schema.Boolean,
  binary: Schema.Struct({
    path: Schema.NullOr(Schema.String),
    version: Schema.NullOr(Schema.String),
    /** `bd serve` needs Dolt server mode, which needs `dolt`. */
    doltFound: Schema.Boolean,
  }),
  projects: Schema.Array(BeadsProjectSummary),
});
export type BeadsStatus = typeof BeadsStatus.Type;

/** One project's database: its state and, while running, its counts and ready beads. */
export const BeadsProjectStatus = Schema.Struct({
  projectId: ProjectId,
  state: BeadsState,
  error: Schema.NullOr(Schema.String),
  /** Null when the project is unknown on this server. */
  beadsDir: Schema.NullOr(Schema.String),
  /** Set while running. */
  counts: Schema.NullOr(Schema.Struct({ ready: Schema.Number, inProgress: Schema.Number })),
  /**
   * The project's first ready beads, highest priority first. Empty unless running, and empty
   * when the request named a thread.
   */
  ready: Schema.Array(BeadsIssueBrief),
  /** The requested thread's beads in display order; empty without a thread or unless running. */
  thread: Schema.Array(BeadsThreadIssue).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type BeadsProjectStatus = typeof BeadsProjectStatus.Type;

export const BeadsProjectInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
});
export type BeadsProjectInput = typeof BeadsProjectInput.Type;

/**
 * The owner closes or reopens a bead, or releases it so agents may close it again: the only
 * way past `owner-closes`.
 */
export const BeadsOwnerActionInput = Schema.Struct({
  projectId: ProjectId,
  issueId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  action: Schema.Literals(["close", "reopen", "release"]),
});
export type BeadsOwnerActionInput = typeof BeadsOwnerActionInput.Type;

/** A bead with this label is closed only by the owner; agents and the turn judge cannot. */
export const BEADS_OWNER_CLOSES_LABEL = "owner-closes";

/** Issue metadata key that records the thread that created a bead. */
export const BEADS_THREAD_KEY = "t3_thread";

/** Issue metadata key that records the user message whose run created a bead. */
export const BEADS_MESSAGE_KEY = "t3_message";

export class BeadsError extends Schema.TaggedError<BeadsError>()("BeadsError", {
  message: Schema.String,
}) {}
