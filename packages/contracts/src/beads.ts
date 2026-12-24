import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  GitRefName,
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

const JudgeDoneThreshold = Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 0.95 }));
const JudgeConfidence = Schema.Number.check(Schema.isBetween({ minimum: 0.3, maximum: 0.95 }));

/** What happens to a thread's open beads: they close, they stay open for the owner to decide, or nothing. */
export const BeadsThreadEnd = Schema.Literals(["close", "wait", "nothing"]);
export type BeadsThreadEnd = typeof BeadsThreadEnd.Type;

/** A Beads label is one word, and `bd` splits a list of them at commas. */
const OwnerLabel = Schema.String.check(
  Schema.isPattern(/^[^\s,]+$/),
  Schema.isMaxLength(50),
).annotate({ description: "One word, without spaces or commas." });

/** `count`: a merge only decides when a closed bead counts as done. */
const BeadsBranchMerged = Schema.Literals(["count", "close"]);

export const BeadsSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Empty finds `bd` on PATH. */
  binaryPath: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Settling, archiving or deleting a thread moves the beads it made along with it. */
  syncWithThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** What each end of a thread does. Null follows `syncWithThreads`; see `beadsThreadEnds`. */
  onThreadSettled: Schema.NullOr(BeadsThreadEnd).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  onThreadArchived: Schema.NullOr(BeadsThreadEnd).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  onThreadDeleted: Schema.NullOr(BeadsThreadEnd).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** A bead that a thread claims is also tied to the thread's branch. */
  linkClaimsToBranch: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  onBranchMerged: BeadsBranchMerged.pipe(
    Schema.withDecodingDefault(Effect.succeed("count" as const)),
  ),
  /** Agents may close beads with their tools. */
  agentsMayClose: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Another label that means what `owner-closes` always means. */
  ownerLabel: OwnerLabel.pipe(Schema.withDecodingDefault(Effect.succeed("owner-closes"))),
  /** After a turn that did work, the Decision Engine closes the thread's beads that are finished. */
  judgeEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** How sure it has to be that a bead is finished, and how much it has to trust that answer. */
  judgeDoneThreshold: JudgeDoneThreshold.pipe(Schema.withDecodingDefault(Effect.succeed(0.8))),
  judgeConfidence: JudgeConfidence.pipe(Schema.withDecodingDefault(Effect.succeed(0.6))),
});
export type BeadsSettings = typeof BeadsSettings.Type;

export const DEFAULT_BEADS_SETTINGS: BeadsSettings = {
  enabled: false,
  binaryPath: "",
  syncWithThreads: true,
  onThreadSettled: null,
  onThreadArchived: null,
  onThreadDeleted: null,
  linkClaimsToBranch: true,
  onBranchMerged: "count",
  agentsMayClose: true,
  ownerLabel: "owner-closes",
  judgeEnabled: true,
  judgeDoneThreshold: 0.8,
  judgeConfidence: 0.6,
};

export const BeadsSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  syncWithThreads: Schema.optionalKey(Schema.Boolean),
  onThreadSettled: Schema.optionalKey(Schema.NullOr(BeadsThreadEnd)),
  onThreadArchived: Schema.optionalKey(Schema.NullOr(BeadsThreadEnd)),
  onThreadDeleted: Schema.optionalKey(Schema.NullOr(BeadsThreadEnd)),
  linkClaimsToBranch: Schema.optionalKey(Schema.Boolean),
  onBranchMerged: Schema.optionalKey(BeadsBranchMerged),
  agentsMayClose: Schema.optionalKey(Schema.Boolean),
  ownerLabel: Schema.optionalKey(OwnerLabel),
  judgeEnabled: Schema.optionalKey(Schema.Boolean),
  judgeDoneThreshold: Schema.optionalKey(JudgeDoneThreshold),
  judgeConfidence: Schema.optionalKey(JudgeConfidence),
});
export type BeadsSettingsPatch = typeof BeadsSettingsPatch.Type;

/** What each end of a thread does to its open beads, with `syncWithThreads` deciding what nobody chose. */
export const beadsThreadEnds = (
  settings: Pick<
    BeadsSettings,
    "syncWithThreads" | "onThreadSettled" | "onThreadArchived" | "onThreadDeleted"
  >,
): { readonly [End in "settled" | "archived" | "deleted"]: BeadsThreadEnd } => {
  const usual = (end: BeadsThreadEnd) => (settings.syncWithThreads ? end : "nothing");
  return {
    settled: settings.onThreadSettled ?? usual("close"),
    archived: settings.onThreadArchived ?? usual("wait"),
    deleted: settings.onThreadDeleted ?? usual("wait"),
  };
};

/** One switch for every end, for a page that offers no choice of its own. */
export const beadsFollowThreadsPatch = (syncWithThreads: boolean) =>
  ({
    syncWithThreads,
    onThreadSettled: null,
    onThreadArchived: null,
    onThreadDeleted: null,
  }) satisfies BeadsSettingsPatch;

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
  /** Labeled `waiting-owner`: its thread settled or went away, and the owner decides. */
  waitingOwner: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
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
  counts: Schema.NullOr(
    Schema.Struct({
      ready: Schema.Number,
      inProgress: Schema.Number,
      /** Left out by an older server or an older `bd`. */
      open: Schema.optionalKey(Schema.Number),
      closed: Schema.optionalKey(Schema.Number),
    }),
  ),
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
  /** `keep`: the owner keeps a task waiting for them open, which drops `waiting-owner`. */
  action: Schema.Literals(["close", "reopen", "release", "keep"]),
});
export type BeadsOwnerActionInput = typeof BeadsOwnerActionInput.Type;

/**
 * Merged into the default branch, abandoned, or deleted here and on every remote ("gone") is
 * settled; new unmerged commits reopen a merged branch. A merged pull request with no known head
 * (Azure DevOps) counts once the branch is gone; a tip behind a head never fetched stays open.
 */
export const BeadsBranchState = Schema.Literals(["open", "merged", "gone", "abandoned"]);
export type BeadsBranchState = typeof BeadsBranchState.Type;

export const BeadsBranchLink = Schema.Struct({
  issueId: Schema.String,
  branch: Schema.String,
  state: BeadsBranchState,
  abandonReason: Schema.NullOr(Schema.String),
  linkedAt: IsoDateTime,
  linkedByThreadId: Schema.NullOr(ThreadId),
});
export type BeadsBranchLink = typeof BeadsBranchLink.Type;

export const BeadsBranchesInput = Schema.Struct({ projectId: ProjectId });
export type BeadsBranchesInput = typeof BeadsBranchesInput.Type;

const BeadsBranchTarget = {
  projectId: ProjectId,
  issueId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  branch: GitRefName.check(Schema.isMaxLength(255)),
};

/** The longest reason the owner may give for abandoning a branch. */
export const BEADS_ABANDON_REASON_MAX_LENGTH = 200;

/** The owner abandons a linked branch, which then counts as settled, or takes that back. */
export const BeadsBranchActionInput = Schema.Union([
  Schema.Struct({
    ...BeadsBranchTarget,
    action: Schema.Literal("abandon"),
    reason: TrimmedNonEmptyString.check(
      Schema.isMaxLength(BEADS_ABANDON_REASON_MAX_LENGTH),
      Schema.isPattern(/^[^\p{Cc}]+$/u),
    ),
  }),
  Schema.Struct({ ...BeadsBranchTarget, action: Schema.Literal("restore") }),
]);
export type BeadsBranchActionInput = typeof BeadsBranchActionInput.Type;

export const BeadsTask = Schema.Struct({
  ...BeadsIssueBrief.fields,
  /** Labeled `owner-closes`: only the owner closes it, from a client. */
  ownerCloses: Schema.Boolean,
  /** Labeled `waiting-owner`: its thread settled or went away, and the owner decides. */
  waitingOwner: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type BeadsTask = typeof BeadsTask.Type;

export const BeadsTasksInput = Schema.Struct({ projectId: ProjectId });
export type BeadsTasksInput = typeof BeadsTasksInput.Type;

/**
 * A project's open beads by priority, then the closed ones a branch holds or abandoned and the most
 * recently closed few, with their branch links. Reading it asks Git about every linked branch, so
 * a client reads it when the tasks view opens or the owner refreshes, never on a timer.
 */
export const BeadsProjectTasks = Schema.Struct({
  projectId: ProjectId,
  state: BeadsState,
  error: Schema.NullOr(Schema.String),
  /** Empty unless running. */
  tasks: Schema.Array(BeadsTask),
  /** More beads are open than were listed; the lowest priority ones are left out. */
  truncated: Schema.Boolean,
  /**
   * The listed beads' branch links, and every other link to those branches, except links of beads
   * Beads no longer has.
   */
  branches: Schema.Array(BeadsBranchLink),
  /** Why the branches could not be read; the beads still show. */
  branchesError: Schema.NullOr(Schema.String),
  /** Why some closed beads could not be read; the others still show. */
  closedError: Schema.NullOr(Schema.String),
});
export type BeadsProjectTasks = typeof BeadsProjectTasks.Type;

/**
 * Settled once every branch the bead was claimed from is merged, abandoned or gone (a bead with
 * no branch is settled). Done is closed in Beads and settled.
 */
export const beadSettledState = (
  beadStatus: string,
  branches: ReadonlyArray<{ readonly state: BeadsBranchState }>,
): { readonly settled: boolean; readonly done: boolean } => {
  const settled = branches.every((branch) => branch.state !== "open");
  return { settled, done: settled && beadStatus === "closed" };
};

/** A bead with this label is closed only by the owner; agents and the turn judge cannot. */
export const BEADS_OWNER_CLOSES_LABEL = "owner-closes";

/** Its thread settled, was archived or deleted while it stayed open; the owner decides. */
export const BEADS_WAITING_OWNER_LABEL = "waiting-owner";

/** Issue metadata key that records the thread that created a bead. */
export const BEADS_THREAD_KEY = "t3_thread";

/** Issue metadata key that records the user message whose run created a bead. */
export const BEADS_MESSAGE_KEY = "t3_message";

export class BeadsError extends Schema.TaggedError<BeadsError>()("BeadsError", {
  message: Schema.String,
}) {}
