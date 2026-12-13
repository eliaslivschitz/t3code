import {
  BeadsError,
  type BeadsBranchActionInput,
  type BeadsBranchLink,
  type BeadsBranchState,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import { isCommitSha } from "@t3tools/source-control-core/server/pullRequestUtils";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as BeadBranches from "../persistence/BeadBranches.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

export class BeadBranchStatus extends Context.Service<
  BeadBranchStatus,
  {
    /** Every branch the project's beads were claimed from, and what became of it. Writes nothing. */
    readonly forProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<BeadsBranchLink>, BeadsError>;
    /**
     * Links a claimed bead to the branch it was claimed from; `cwd` is where that branch lives.
     * Links nothing for the default branch or a temporary worktree branch, and fails when the
     * branch has no history in common with the default branch.
     */
    readonly link: (input: {
      readonly projectId: ProjectId;
      readonly beadId: string;
      readonly branch: string;
      readonly threadId: ThreadId | null;
      readonly cwd: string | null;
    }) => Effect.Effect<void, BeadsError>;
    /** The owner abandons a linked branch, or takes that back. */
    readonly branchAction: (input: BeadsBranchActionInput) => Effect.Effect<void, BeadsError>;
  }
>()("t3/beads/BeadBranchStatus") {}

interface Tip {
  readonly ref: string;
  readonly sha: string;
}

const branchState = (
  link: Pick<BeadBranches.BeadBranchRow, "abandonedAt" | "forkPoint">,
  facts: {
    readonly defaultBranchKnown: boolean;
    /** The branch's tips: the local branch and the primary remote's, where each exists. */
    readonly tips: ReadonlyArray<Tip>;
    readonly inDefault: (tip: Tip) => boolean;
    /** Pull requests from this branch merged into the default branch since the link. */
    readonly mergedPullRequests: number;
    /** Whether the tip is the head of one of those pull requests, or behind it. */
    readonly inMergedHead: (tip: Tip) => boolean;
    /** Whether another remote holds the branch; null when the remotes could not be listed. */
    readonly onOtherRemote: boolean | null;
  },
): BeadsBranchState => {
  if (link.abandonedAt !== null) return "abandoned";
  if (!facts.defaultBranchKnown) return "open";
  if (facts.tips.length === 0) {
    if (facts.mergedPullRequests > 0) return "merged";
    return facts.onOtherRemote === false ? "gone" : "open";
  }
  // Every tip must be merged, since the local and remote branch can each hold commits the other
  // lacks, and some tip must have moved past the fork point. A pull request vouches only for the
  // commits it merged. Known limit: a branch with no work of its own, reset or fast-forwarded onto
  // a newer default branch, reads merged.
  const merged = (tip: Tip) => facts.inDefault(tip) || facts.inMergedHead(tip);
  return facts.tips.every(merged) && facts.tips.some((tip) => tip.sha !== link.forkPoint)
    ? "merged"
    : "open";
};

const outputLines = (stdout: string) =>
  stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const toBeadsError = (what: string) => (cause: { readonly message: string }) =>
  new BeadsError({ message: `${what}: ${cause.message}` });

const make = Effect.gen(function* () {
  const repository = yield* BeadBranches.BeadBranchesRepository;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;

  const projectRoot = (projectId: ProjectId) =>
    projects.get(projectId).pipe(
      Effect.map(Option.map((project) => project.workspaceRoot)),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  const requireProject = Effect.fn("BeadBranchStatus.requireProject")(function* (
    projectId: ProjectId,
  ) {
    const root = yield* projectRoot(projectId);
    if (Option.isNone(root)) {
      return yield* new BeadsError({ message: "This project is not on this server." });
    }
    return root.value;
  });

  // A handful of Git calls per project, plus one per merged pull request head.
  const readRefs = Effect.fn("BeadBranchStatus.readRefs")(function* (cwd: string) {
    const remote = yield* git.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
    const forEachRef = (
      args: ReadonlyArray<string>,
      patterns: ReadonlyArray<string>,
      allowNonZeroExit: boolean,
    ) =>
      git
        .execute({
          operation: "BeadBranchStatus.listRefs",
          cwd,
          args: ["for-each-ref", ...args, ...patterns],
          allowNonZeroExit,
        })
        .pipe(Effect.map((result) => (result.exitCode === 0 ? outputLines(result.stdout) : [])));
    const branchRefs = ["refs/heads", ...(remote === null ? [] : [`refs/remotes/${remote}`])];
    const tips = new Map(
      (yield* forEachRef(
        ["--format=%(objectname) %(refname)"],
        ["refs/heads", "refs/remotes"],
        false,
      )).map((line) => {
        const space = line.indexOf(" ");
        return [line.slice(space + 1), line.slice(0, space)] as const;
      }),
    );
    const remotes = yield* git
      .execute({ operation: "BeadBranchStatus.listRemotes", cwd, args: ["remote"] })
      .pipe(
        Effect.map((result) => outputLines(result.stdout)),
        Effect.orElseSucceed(() => null),
      );
    const remoteDefault =
      remote === null
        ? null
        : yield* git.resolveDefaultBranchName(cwd, remote).pipe(Effect.orElseSucceed(() => null));
    const defaultBranch =
      remoteDefault ??
      [
        "refs/heads/main",
        "refs/heads/master",
        ...(remote === null
          ? []
          : [`refs/remotes/${remote}/main`, `refs/remotes/${remote}/master`]),
      ]
        .find((ref) => tips.has(ref))
        ?.split("/")
        .at(-1) ??
      null;
    // Merged here or on the host: the local default branch may lag behind the remote's or lead it.
    const defaultRefs =
      defaultBranch === null
        ? []
        : [
            `refs/heads/${defaultBranch}`,
            ...(remote === null ? [] : [`refs/remotes/${remote}/${defaultBranch}`]),
          ].filter((ref) => tips.has(ref));
    const tipsOf = (branch: string): ReadonlyArray<Tip> =>
      [
        `refs/heads/${branch}`,
        ...(remote === null ? [] : [`refs/remotes/${remote}/${branch}`]),
      ].flatMap((ref) => {
        const sha = tips.get(ref);
        return sha === undefined ? [] : [{ ref, sha }];
      });
    const onOtherRemote = (branch: string) =>
      remotes === null
        ? null
        : remotes.some((name) => name !== remote && tips.has(`refs/remotes/${name}/${branch}`));
    /**
     * The branches, or only `refs`, whose tips the commit reaches. None when the commit is not in
     * this clone: a host-made head that was never fetched leaves a tip behind it open, and the
     * owner can abandon the link.
     */
    const reachedFrom = (commit: string, refs: ReadonlyArray<string> = branchRefs) =>
      forEachRef([`--merged=${commit}`, "--format=%(refname)"], refs, true).pipe(
        Effect.map((lines): ReadonlySet<string> => new Set(lines)),
      );
    return { tips, defaultBranch, defaultRefs, tipsOf, onOtherRemote, reachedFrom };
  });

  const forProject = Effect.fn("BeadBranchStatus.forProject")(function* (projectId: ProjectId) {
    const links = yield* repository
      .list(projectId)
      .pipe(Effect.mapError(toBeadsError("Could not read the beads' branches")));
    if (links.length === 0) return [];
    const root = yield* requireProject(projectId);
    const refs = yield* readRefs(root).pipe(
      Effect.mapError(toBeadsError("Could not read the project's branches")),
    );
    const live = links.filter((link) => link.abandonedAt === null);
    const tipsByBranch = new Map(live.map((link) => [link.branch, refs.tipsOf(link.branch)]));
    const pullRequests =
      refs.defaultBranch === null || live.length === 0
        ? []
        : (yield* repository
            .mergedPullRequests({ projectId, branches: [...tipsByBranch.keys()] })
            .pipe(Effect.mapError(toBeadsError("Could not read pull requests")))).filter(
            (pullRequest) => pullRequest.baseBranch === refs.defaultBranch,
          );
    // An earlier pull request from a branch of the same name is not this work.
    const headsOf = (link: BeadBranches.BeadBranchRow) =>
      pullRequests
        .filter(
          (pullRequest) =>
            pullRequest.headBranch === link.branch &&
            pullRequest.mergedAt !== null &&
            Date.parse(pullRequest.mergedAt) >= Date.parse(link.linkedAt),
        )
        .map(({ headSha }) => (headSha !== null && isCommitSha(headSha) ? headSha : null));
    const isHead = (tip: Tip, heads: ReadonlyArray<string | null>) =>
      heads.some((head) => head !== null && tip.sha.startsWith(head.toLowerCase()));
    const { inDefault, behindHead } = yield* Effect.gen(function* () {
      const inDefault = new Set<string>();
      for (const target of live.length === 0 ? [] : refs.defaultRefs) {
        for (const ref of yield* refs.reachedFrom(target)) inDefault.add(ref);
      }
      const behindHead = new Map<BeadBranches.BeadBranchRow, ReadonlySet<string>>();
      for (const link of live) {
        const heads = headsOf(link);
        // Git is asked only about tips not already merged or at a head.
        let pending = (tipsByBranch.get(link.branch) ?? [])
          .filter((tip) => !inDefault.has(tip.ref) && !isHead(tip, heads))
          .map((tip) => tip.ref);
        const behind = new Set<string>();
        for (const head of heads) {
          if (head === null || pending.length === 0) continue;
          const reached = yield* refs.reachedFrom(head, pending);
          for (const ref of reached) behind.add(ref);
          pending = pending.filter((ref) => !reached.has(ref));
        }
        behindHead.set(link, behind);
      }
      return { inDefault, behindHead };
    }).pipe(Effect.mapError(toBeadsError("Could not read the project's branches")));
    return links.map((link): BeadsBranchLink => ({
      issueId: link.beadId,
      branch: link.branch,
      state: branchState(link, {
        defaultBranchKnown: refs.defaultBranch !== null,
        tips: tipsByBranch.get(link.branch) ?? [],
        inDefault: (tip) => inDefault.has(tip.ref),
        mergedPullRequests: headsOf(link).length,
        inMergedHead: (tip) =>
          isHead(tip, headsOf(link)) || (behindHead.get(link)?.has(tip.ref) ?? false),
        onOtherRemote: refs.onOtherRemote(link.branch),
      }),
      abandonReason: link.abandonReason,
      linkedAt: link.linkedAt,
      linkedByThreadId: link.linkedByThreadId,
    }));
  });

  const link: BeadBranchStatus["Service"]["link"] = Effect.fn("BeadBranchStatus.link")(
    function* (input) {
      // A new worktree thread is renamed off its temporary branch before its first turn.
      if (isTemporaryWorktreeBranch(input.branch)) return;
      const cwd = input.cwd ?? (yield* requireProject(input.projectId));
      const refs = yield* readRefs(cwd).pipe(
        Effect.mapError(toBeadsError("Could not read the project's branches")),
      );
      if (input.branch === refs.defaultBranch) return;
      const branchRef = `refs/heads/${input.branch}`;
      const forkPoint =
        refs.defaultRefs.length === 0 || !refs.tips.has(branchRef)
          ? null
          : yield* git
              .execute({
                operation: "BeadBranchStatus.forkPoint",
                cwd,
                args: ["merge-base", branchRef, ...refs.defaultRefs],
                allowNonZeroExit: true,
              })
              .pipe(
                Effect.map((result) =>
                  result.exitCode === 0 ? (outputLines(result.stdout)[0] ?? null) : null,
                ),
                Effect.orElseSucceed(() => null),
              );
      if (forkPoint === null) {
        return yield* new BeadsError({
          message: `Could not find where ${input.branch} left the default branch.`,
        });
      }
      yield* repository
        .link({
          projectId: input.projectId,
          beadId: input.beadId,
          branch: input.branch,
          linkedAt: DateTime.formatIso(yield* DateTime.now),
          linkedByThreadId: input.threadId,
          forkPoint,
        })
        .pipe(Effect.mapError(toBeadsError("Could not link the bead to its branch")));
    },
  );

  const branchAction = Effect.fn("BeadBranchStatus.branchAction")(function* (
    input: BeadsBranchActionInput,
  ) {
    yield* requireProject(input.projectId);
    const key = { projectId: input.projectId, beadId: input.issueId, branch: input.branch };
    const found = yield* (
      input.action === "abandon"
        ? repository.abandon({
            ...key,
            reason: input.reason,
            at: DateTime.formatIso(yield* DateTime.now),
          })
        : repository.restore(key)
    ).pipe(Effect.mapError(toBeadsError("Could not change the branch")));
    if (!found) {
      return yield* new BeadsError({
        message: `Bead ${input.issueId} is not linked to branch ${input.branch}.`,
      });
    }
  });

  return BeadBranchStatus.of({ forProject, link, branchAction });
});

export const layer = Layer.effect(BeadBranchStatus, make);
