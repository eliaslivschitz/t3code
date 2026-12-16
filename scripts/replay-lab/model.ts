import {
  beadSettledState,
  MagicComposerAssessResult,
  type BeadsBranchState,
  type MagicComposerRouteTask,
} from "@t3tools/contracts";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const Iso = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  ),
  Schema.makeFilter(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      DateTime.formatIsoDateUtc(DateTime.makeUnsafe(value.slice(0, 10))) === value.slice(0, 10),
  ),
);
const ordered = (from?: string, to?: string | null) =>
  from === undefined || to == null || Date.parse(from) <= Date.parse(to) || "End precedes start.";
const lifetime = Schema.makeFilter(
  (span: { readonly createdAt: string; readonly settledAt: string | null }) =>
    ordered(span.createdAt, span.settledAt),
);

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{4,40}$/i));

const BranchHint = Schema.Struct({
  name: Schema.NonEmptyString,
  /** `worker`: the recorded branch of a delegated worker thread. `thread`: made by the thread's own agent. */
  origin: Schema.Literals(["worker", "thread"]),
  workerTitle: Schema.optionalKey(Schema.String),
  workerCreatedAt: Schema.optionalKey(Iso),
  workerSettledAt: Schema.optionalKey(Iso),
  /** For a deleted branch that no merge names: its last commit. */
  tipHint: Schema.optionalKey(Sha),
  evidence: Schema.optionalKey(Schema.String),
}).check(Schema.makeFilter((hint) => ordered(hint.workerCreatedAt, hint.workerSettledAt)));
export type BranchHint = typeof BranchHint.Type;

const Span = Schema.Struct({ title: Schema.String, createdAt: Iso, settledAt: Iso });

const ThreadFacts = Schema.Struct({
  key: Schema.NonEmptyString,
  threadId: Schema.String,
  title: Schema.String,
  why: Schema.String,
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
  createdAt: Iso,
  settledAt: Schema.NullOr(Iso),
  recordedBranch: Schema.String,
  prompt: Schema.String,
  laterAsks: Schema.optionalKey(Schema.Array(Schema.Struct({ at: Iso, label: Schema.String }))),
  runs: Schema.Array(
    Schema.Struct({
      ordinal: Schema.Number,
      requestedAt: Iso,
      completedAt: Iso,
      status: Schema.optionalKey(Schema.String),
    }).check(Schema.makeFilter((run) => ordered(run.requestedAt, run.completedAt))),
  ),
  forks: Schema.Array(
    Schema.Struct({ title: Schema.String, createdAt: Iso, settledAt: Schema.NullOr(Iso) }).check(
      lifetime,
    ),
  ),
  helpers: Schema.Array(
    Schema.Struct({ ...Span.fields, note: Schema.optionalKey(Schema.String) }).check(lifetime),
  ),
  branches: Schema.Array(BranchHint),
  /** Commits the thread made straight on the default branch, tied to it by evidence. */
  mainCommits: Schema.Array(Schema.Struct({ sha: Sha, evidence: Schema.String })),
  /** The `t3_magic_route` dry-run result for `prompt`, as the tool returned it. */
  route: MagicComposerAssessResult,
}).check(lifetime);
export type ThreadFacts = typeof ThreadFacts.Type;

export const ReplayFacts = Schema.Struct({
  project: Schema.Struct({ id: Schema.String, title: Schema.String }),
  routeRecordedAt: Iso,
  decisionEngineCalls: Schema.Number,
  /** When threads named as destinations were created, to tell a destination that did not exist yet. */
  threadCreatedAt: Schema.Record(Schema.String, Iso),
  threads: Schema.Array(ThreadFacts),
});
export type ReplayFacts = typeof ReplayFacts.Type;

export interface CommitFact {
  readonly sha: string;
  readonly at: string;
  readonly subject: string;
  readonly parents: ReadonlyArray<string>;
}

export interface BranchGit {
  /** Whether `refs/heads/<name>` exists now. */
  readonly exists: boolean;
  /** The current tip, or the last known tip of a deleted branch. */
  readonly tip: string | null;
  readonly remoteTips: ReadonlyArray<{ readonly sha: string; readonly inDefault: boolean }>;
  readonly forkPoint: string | null;
  readonly createdAt: string | null;
  readonly renamedFrom: string | null;
  readonly renamedAt: string | null;
  /** `forkPoint..tip` along the first parent, oldest first. */
  readonly commits: ReadonlyArray<CommitFact>;
  /** When the default branch first held the tip, and the subject of the commit that brought it. */
  readonly landedAt: string | null;
  readonly landedWith: string | null;
  readonly landingKnown: boolean;
  readonly copies: ReadonlyArray<{
    readonly sha: string;
    readonly matchedSha: string;
    readonly by: "patch" | "title";
    readonly at: string;
    readonly timeKnown: boolean;
  }>;
}

export interface RepoGit {
  readonly defaultBranch: string | null;
  readonly remotesKnown: boolean;
  /** The commit the default branch is at, or HEAD in a repository without one. */
  readonly tip: string;
  readonly branches: Readonly<Record<string, BranchGit>>;
  readonly commits: Readonly<Record<string, CommitFact>>;
}

interface Tip {
  readonly sha: string;
  readonly inDefault: boolean;
}

/** Git-only approximation. The server can also vouch for tips via merged pull requests. */
export const branchState = (
  link: { readonly abandoned: boolean; readonly forkPoint: string | null },
  facts: {
    readonly defaultBranchKnown: boolean;
    readonly remotesKnown: boolean;
    readonly tips: ReadonlyArray<Tip>;
  },
): BeadsBranchState => {
  if (link.abandoned) return "abandoned";
  if (!facts.defaultBranchKnown || !facts.remotesKnown) return "open";
  if (facts.tips.length === 0) return "gone";
  return facts.tips.every((tip) => tip.inDefault) &&
    facts.tips.some((tip) => tip.sha !== link.forkPoint)
    ? "merged"
    : "open";
};

/** Estimated from the branch on the claiming thread, without a historical claim record. */
export type LinkBlocker = "temporary-name" | "default-branch" | "root-thread";

export const linkBlocker = (
  branch: Pick<BranchHint, "name" | "origin">,
  defaultBranch: string | null,
  recordedBranch: string,
): LinkBlocker | null => {
  if (isTemporaryWorktreeBranch(branch.name)) return "temporary-name";
  if (branch.name === defaultBranch) return "default-branch";
  return branch.origin === "thread" && branch.name !== recordedBranch ? "root-thread" : null;
};

export interface StateChange {
  readonly at: string;
  readonly state: BeadsBranchState;
  /** A deletion or remote-only observation is known only at snapshot time. */
  readonly timeKnown: boolean;
}

const sortedUnique = (times: ReadonlyArray<string>) =>
  [...new Set(times)].toSorted((a, b) => Date.parse(a) - Date.parse(b));

/** What the branch rule would have answered at each moment from `from` to `now`. */
export const branchStateOverTime = (
  branch: BranchGit,
  options: {
    readonly from: string;
    readonly now: string;
    readonly defaultBranchKnown: boolean;
    readonly remotesKnown: boolean;
  },
): ReadonlyArray<StateChange> => {
  const start = Date.parse(options.from);
  const end = Date.parse(options.now);
  const landed = branch.landedAt === null ? Number.POSITIVE_INFINITY : Date.parse(branch.landedAt);
  const instants = sortedUnique([
    options.from,
    ...branch.commits.map((commit) => commit.at),
    ...(branch.landedAt === null ? [] : [branch.landedAt]),
    options.now,
  ]).filter((at) => Date.parse(at) >= start && Date.parse(at) <= end);
  const changes: Array<StateChange> = [];
  const stateOf = (tips: ReadonlyArray<Tip>) =>
    branchState({ abandoned: false, forkPoint: branch.forkPoint }, { ...options, tips });
  for (const at of instants) {
    const time = Date.parse(at);
    const isNow = time === end;
    const local = branch.commits.findLast((commit) => Date.parse(commit.at) <= time);
    const sha = local?.sha ?? branch.forkPoint ?? "";
    const tip = { sha, inDefault: sha === branch.forkPoint || time >= landed };
    const localOnlyState = stateOf([tip]);
    const state = isNow
      ? stateOf(branch.exists ? [tip, ...branch.remoteTips] : branch.remoteTips)
      : localOnlyState;
    if (changes.at(-1)?.state !== state) {
      changes.push({ at, state, timeKnown: !(isNow && state !== localOnlyState) });
    }
  }
  return changes;
};

export interface BeadChange {
  readonly at: string;
  readonly closed: boolean;
  readonly settled: boolean;
  readonly done: boolean;
  /** The linked branches still open at this moment. */
  readonly waitingOn: ReadonlyArray<string>;
}

interface LinkTimeline {
  readonly name: string;
  readonly linkedAt: string;
  readonly changes: ReadonlyArray<StateChange>;
}

const stateAt = (changes: ReadonlyArray<StateChange>, time: number) =>
  changes.findLast((change) => Date.parse(change.at) <= time)?.state;

/** `beadSettledState` at each moment a linked branch changes or the bead closes. */
export const beadOverTime = (input: {
  readonly openedAt: string;
  readonly closedAt: string | null;
  readonly links: ReadonlyArray<LinkTimeline>;
}): ReadonlyArray<BeadChange> => {
  const start = Date.parse(input.openedAt);
  const instants = sortedUnique([
    input.openedAt,
    ...(input.closedAt === null ? [] : [input.closedAt]),
    ...input.links.flatMap((link) => [link.linkedAt, ...link.changes.map((change) => change.at)]),
  ]).filter((at) => Date.parse(at) >= start);
  const changes: Array<BeadChange> = [];
  for (const at of instants) {
    const time = Date.parse(at);
    const linked = input.links.flatMap((link) => {
      const state = Date.parse(link.linkedAt) <= time ? stateAt(link.changes, time) : undefined;
      return state === undefined ? [] : [{ name: link.name, state }];
    });
    const closed = input.closedAt !== null && Date.parse(input.closedAt) <= time;
    const next: BeadChange = {
      at,
      closed,
      ...beadSettledState(closed ? "closed" : "open", linked),
      waitingOn: linked.filter((link) => link.state === "open").map((link) => link.name),
    };
    const last = changes.at(-1);
    if (
      last === undefined ||
      last.closed !== next.closed ||
      last.settled !== next.settled ||
      last.waitingOn.join("\n") !== next.waitingOn.join("\n")
    ) {
      changes.push(next);
    }
  }
  return changes;
};

export interface LabDestination {
  readonly kind: MagicComposerRouteTask["destination"]["_tag"];
  readonly projectId: string | null;
  readonly title: string | null;
  /** The destination is the very thread the prompt started. */
  readonly self: boolean;
  /** The destination thread was created only after the prompt was written. */
  readonly later: boolean;
  readonly createdAt: string | null;
}

export interface LabBead {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly destination: LabDestination;
  readonly confidence: number;
  readonly model: string | null;
  readonly effort: string | null;
  readonly links: ReadonlyArray<string>;
  readonly openedAt: string;
  readonly closedAt: string | null;
  readonly changes: ReadonlyArray<BeadChange>;
}

export interface LabBranch {
  readonly name: string;
  readonly origin: BranchHint["origin"];
  readonly workerTitle: string | null;
  readonly workerSettledAt: string | null;
  readonly evidence: string | null;
  readonly blocker: LinkBlocker | null;
  /** When the virtual link starts: the worker's first moment on the branch's final name. */
  readonly startAt: string;
  readonly startSource: "git" | "worker" | "commit" | "thread";
  readonly exists: boolean;
  readonly tipKnown: boolean;
  readonly renamedFrom: string | null;
  readonly renamedAt: string | null;
  readonly commits: ReadonlyArray<CommitFact>;
  /** Commits the branch started with, made on another branch before it existed. */
  readonly inherited: number;
  readonly landedAt: string | null;
  readonly landedWith: string | null;
  readonly landingKnown: boolean;
  readonly copies: BranchGit["copies"];
  readonly changes: ReadonlyArray<StateChange>;
  readonly state: BeadsBranchState;
}

export interface LabFlow {
  readonly from: string;
  readonly to: string;
  readonly how: "merged" | "continued";
  readonly at: string;
}

export interface LabThread {
  readonly key: string;
  readonly threadId: string;
  readonly title: string;
  readonly why: string;
  readonly notes: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly settledAt: string | null;
  readonly endAt: string;
  readonly recordedBranch: string;
  readonly prompt: string;
  readonly compose: {
    readonly outcome: "send" | "propose";
    readonly reason: string | null;
    readonly engine: string | null;
    readonly latencyMs: number;
    readonly confidence: number | null;
    readonly autoApply: boolean;
    /** Parts the splitter in this checkout finds in the prompt now; 0 means one task. */
    readonly splitNow: number;
    readonly fillModel: string | null;
  };
  readonly beads: ReadonlyArray<LabBead>;
  readonly branches: ReadonlyArray<LabBranch>;
  readonly flows: ReadonlyArray<LabFlow>;
  readonly mainCommits: ReadonlyArray<CommitFact & { readonly evidence: string }>;
  readonly turns: ReadonlyArray<{
    readonly ordinal: number;
    readonly at: string;
    readonly end: string;
    readonly cancelled: boolean;
  }>;
  readonly asks: ReadonlyArray<{ readonly at: string; readonly label: string }>;
  readonly helpers: ReadonlyArray<{
    readonly title: string;
    readonly at: string;
    readonly end: string;
    readonly note: string | null;
  }>;
  readonly forks: ReadonlyArray<{
    readonly title: string;
    readonly at: string;
    readonly settledAt: string | null;
  }>;
}

export interface LabSnapshot {
  readonly generatedAt: string;
  readonly routeRecordedAt: string;
  readonly decisionEngineCalls: number;
  readonly project: ReplayFacts["project"];
  readonly repo: { readonly defaultBranch: string | null; readonly tip: string };
  readonly threads: ReadonlyArray<LabThread>;
}

const modelOf = (selection: MagicComposerRouteTask["modelSelection"]) => ({
  model: selection === undefined ? null : selection.model,
  effort: selection?.options?.find((option) => option.id === "effort")?.value?.toString() ?? null,
});

const missingBranch: BranchGit = {
  exists: false,
  tip: null,
  remoteTips: [],
  forkPoint: null,
  createdAt: null,
  renamedFrom: null,
  renamedAt: null,
  commits: [],
  landedAt: null,
  landedWith: null,
  landingKnown: false,
  copies: [],
};

const byTime = (times: ReadonlyArray<string | null | undefined>) =>
  times
    .filter((time): time is string => typeof time === "string")
    .toSorted((a, b) => Date.parse(a) - Date.parse(b));
const earliest = (times: ReadonlyArray<string | null | undefined>) => byTime(times)[0];
const latest = (times: ReadonlyArray<string | null | undefined>) => byTime(times).at(-1);

const buildBranches = (thread: ThreadFacts, git: RepoGit, now: string) =>
  thread.branches.map((hint): LabBranch => {
    const facts = git.branches[hint.name] ?? missingBranch;
    // A worker can claim only once it exists and its branch has its final name. A branch the
    // thread made itself starts when Git first shows it, which a branch made at a commit can
    // record a moment after that commit.
    const known =
      hint.origin === "worker"
        ? latest([hint.workerCreatedAt, facts.renamedAt ?? facts.createdAt])
        : facts.createdAt === null
          ? undefined
          : earliest([facts.createdAt, facts.commits[0]?.at]);
    const startAt = known ?? facts.commits[0]?.at ?? thread.createdAt;
    const changes = branchStateOverTime(facts, {
      from: startAt,
      now,
      defaultBranchKnown: git.defaultBranch !== null,
      remotesKnown: git.remotesKnown,
    });
    return {
      name: hint.name,
      origin: hint.origin,
      workerTitle: hint.workerTitle ?? null,
      workerSettledAt: hint.workerSettledAt ?? null,
      evidence: hint.evidence ?? null,
      blocker: linkBlocker(hint, git.defaultBranch, thread.recordedBranch),
      startAt,
      startSource:
        startAt === facts.renamedAt || startAt === facts.createdAt
          ? "git"
          : startAt === hint.workerCreatedAt
            ? "worker"
            : startAt === facts.commits[0]?.at
              ? "commit"
              : "thread",
      exists: facts.exists,
      tipKnown: facts.tip !== null,
      renamedFrom: facts.renamedFrom,
      renamedAt: facts.renamedAt,
      commits: facts.commits.filter((commit) => Date.parse(commit.at) >= Date.parse(startAt)),
      inherited: facts.commits.filter((commit) => Date.parse(commit.at) < Date.parse(startAt))
        .length,
      landedAt: facts.landedAt,
      landedWith: facts.landedWith,
      landingKnown: facts.landingKnown,
      copies: facts.copies,
      changes,
      state: changes.at(-1)?.state ?? "open",
    };
  });

/** Work that went from one of the thread's branches into another: merged in, or built on top. */
const buildFlows = (thread: ThreadFacts, git: RepoGit): ReadonlyArray<LabFlow> =>
  thread.branches.flatMap((source) => {
    const tip = git.branches[source.name]?.tip;
    if (tip === null || tip === undefined) return [];
    return thread.branches.flatMap((target): ReadonlyArray<LabFlow> => {
      if (target.name === source.name) return [];
      const facts = git.branches[target.name];
      if (facts === undefined || facts.tip === tip) return [];
      const merge = facts.commits.find((commit) => commit.parents.slice(1).includes(tip));
      if (merge !== undefined) {
        return [{ from: source.name, to: target.name, how: "merged", at: merge.at }];
      }
      const carried = facts.commits.find((commit) => commit.sha === tip);
      return carried === undefined
        ? []
        : [
            {
              from: source.name,
              to: target.name,
              how: "continued",
              at: latest([carried.at, target.workerCreatedAt]) ?? carried.at,
            },
          ];
    });
  });

export const buildSnapshot = (input: {
  readonly facts: ReplayFacts;
  readonly git: RepoGit;
  readonly now: string;
  readonly splitNow: (text: string) => number;
}): LabSnapshot => ({
  generatedAt: input.now,
  routeRecordedAt: input.facts.routeRecordedAt,
  decisionEngineCalls: input.facts.decisionEngineCalls,
  project: input.facts.project,
  repo: { defaultBranch: input.git.defaultBranch, tip: input.git.tip },
  threads: input.facts.threads.map((thread): LabThread => {
    const branches = buildBranches(thread, input.git, input.now);
    const links = branches
      .filter((branch) => branch.blocker === null)
      .map((branch) => ({ name: branch.name, linkedAt: branch.startAt, changes: branch.changes }));
    const beads = (thread.route.tasks ?? []).map((task): LabBead => {
      const { destination } = task;
      const createdAt =
        destination._tag === "thread"
          ? (input.facts.threadCreatedAt[destination.threadId] ?? null)
          : null;
      return {
        id: task.id,
        title: task.title,
        text: task.text,
        destination: {
          kind: destination._tag,
          projectId: destination._tag === "here" ? null : destination.projectId,
          title: destination._tag === "thread" ? destination.title : null,
          self: destination._tag === "thread" && destination.threadId === thread.threadId,
          later: createdAt !== null && Date.parse(createdAt) > Date.parse(thread.createdAt),
          createdAt,
        },
        confidence: task.confidence,
        ...modelOf(task.modelSelection),
        links: links.map((link) => link.name),
        openedAt: thread.createdAt,
        closedAt: thread.settledAt,
        changes: beadOverTime({ openedAt: thread.createdAt, closedAt: thread.settledAt, links }),
      };
    });
    return {
      key: thread.key,
      threadId: thread.threadId,
      title: thread.title,
      why: thread.why,
      notes: thread.notes ?? [],
      createdAt: thread.createdAt,
      settledAt: thread.settledAt,
      endAt: thread.settledAt ?? input.now,
      recordedBranch: thread.recordedBranch,
      prompt: thread.prompt,
      compose: {
        outcome: thread.route.outcome,
        reason: thread.route.reason ?? null,
        engine: thread.route.engine ?? null,
        latencyMs: thread.route.latencyMs,
        confidence: thread.route.confidence ?? null,
        autoApply: thread.route.autoApply === true,
        splitNow: input.splitNow(thread.prompt),
        fillModel: modelOf(thread.route.fill?.modelSelection).model,
      },
      beads,
      branches,
      flows: buildFlows(thread, input.git),
      mainCommits: thread.mainCommits.flatMap((hint) => {
        const commit = input.git.commits[hint.sha];
        return commit === undefined ? [] : [{ ...commit, evidence: hint.evidence }];
      }),
      turns: thread.runs.map((run) => ({
        ordinal: run.ordinal,
        at: run.requestedAt,
        end: run.completedAt,
        cancelled: run.status === "cancelled",
      })),
      asks: thread.laterAsks ?? [],
      helpers: thread.helpers.map((helper) => ({
        title: helper.title,
        at: helper.createdAt,
        end: helper.settledAt,
        note: helper.note ?? null,
      })),
      forks: thread.forks.map((fork) => ({
        title: fork.title,
        at: fork.createdAt,
        settledAt: fork.settledAt,
      })),
    };
  }),
});
