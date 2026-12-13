import {
  BeadsError,
  type BeadsBranchActionInput,
  type BeadsBranchLink,
  type BeadsBranchState,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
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
    /** Every branch the project's beads were claimed from, and what became of it, read from Git now. */
    readonly forProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<BeadsBranchLink>, BeadsError>;
    /** Links a claimed bead to the branch it was claimed from; `cwd` is where that branch lives. */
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

/** What Git says about one linked branch now. */
interface BranchFacts {
  /** Undefined when no local branch has the name. */
  readonly tip: string | undefined;
  readonly reachableFromDefault: boolean;
  /** A pull request from this branch into the default branch was merged. */
  readonly pullRequestMerged: boolean;
}

/**
 * `merged` says the branch is merged at this tip, which the caller records. A merge is recorded
 * because a squash merge or a deleted thread leaves no other trace of it.
 */
const branchState = (
  link: Pick<BeadBranches.BeadBranchRow, "abandonedAt" | "tipAtLink" | "mergedTipSha">,
  facts: BranchFacts,
): { readonly state: BeadsBranchState; readonly mergedTip: string | null } => {
  if (link.abandonedAt !== null) return { state: "abandoned", mergedTip: null };
  const { tip } = facts;
  if (tip === undefined) {
    const merged = link.mergedTipSha !== null || facts.pullRequestMerged;
    return { state: merged ? "merged" : "gone", mergedTip: null };
  }
  if (tip === link.mergedTipSha) return { state: "merged", mergedTip: null };
  // A fresh branch sits on the default branch's history, so only a commit since the link counts.
  // After a recorded merge, the old pull request says nothing about the commits that followed.
  const merged =
    (link.tipAtLink !== null && tip !== link.tipAtLink && facts.reachableFromDefault) ||
    (link.mergedTipSha === null && facts.pullRequestMerged);
  return merged ? { state: "merged", mergedTip: tip } : { state: "open", mergedTip: null };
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

  // A fixed handful of Git calls per project, however many branches are linked.
  const readRefs = Effect.fn("BeadBranchStatus.readRefs")(function* (cwd: string) {
    const heads = (args: ReadonlyArray<string>, allowNonZeroExit: boolean) =>
      git
        .execute({
          operation: "BeadBranchStatus.listBranches",
          cwd,
          args: ["for-each-ref", ...args, "refs/heads"],
          allowNonZeroExit,
        })
        .pipe(Effect.map((result) => (result.exitCode === 0 ? outputLines(result.stdout) : [])));
    const tips = new Map(
      (yield* heads(["--format=%(objectname) %(refname:lstrip=2)"], false)).map((line) => {
        const space = line.indexOf(" ");
        return [line.slice(space + 1), line.slice(0, space)] as const;
      }),
    );
    const remote = yield* git.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
    const remoteDefault =
      remote === null
        ? null
        : yield* git.resolveDefaultBranchName(cwd, remote).pipe(Effect.orElseSucceed(() => null));
    const defaultBranch =
      remoteDefault ?? ["main", "master"].find((name) => tips.has(name)) ?? null;
    const reachable = new Set<string>();
    if (defaultBranch !== null) {
      // Merged here or on the host: the local default branch may lag behind the remote's.
      const targets = [
        ...(tips.has(defaultBranch) ? [`refs/heads/${defaultBranch}`] : []),
        ...(remote === null ? [] : [`refs/remotes/${remote}/${defaultBranch}`]),
      ];
      for (const target of targets) {
        for (const name of yield* heads(
          [`--merged=${target}`, "--format=%(refname:lstrip=2)"],
          true,
        )) {
          reachable.add(name);
        }
      }
    }
    return { tips, reachable, defaultBranch };
  });

  const forProject = Effect.fn("BeadBranchStatus.forProject")(function* (projectId: ProjectId) {
    const links = yield* repository
      .list(projectId)
      .pipe(Effect.mapError(toBeadsError("Could not read the beads' branches")));
    if (links.length === 0) return [];
    const root = yield* projectRoot(projectId);
    if (Option.isNone(root)) {
      return yield* new BeadsError({ message: "This project is not on this server." });
    }
    const refs = yield* readRefs(root.value).pipe(
      Effect.mapError(toBeadsError("Could not read the project's branches")),
    );
    const mergedPullRequests =
      refs.defaultBranch === null
        ? new Set<string>()
        : new Set(
            (yield* repository
              .mergedPullRequests(projectId)
              .pipe(Effect.mapError(toBeadsError("Could not read pull requests"))))
              .filter((pullRequest) => pullRequest.baseBranch === refs.defaultBranch)
              .map((pullRequest) => pullRequest.headBranch),
          );
    return yield* Effect.forEach(links, (link) =>
      Effect.gen(function* () {
        const { state, mergedTip } = branchState(link, {
          tip: refs.tips.get(link.branch),
          reachableFromDefault: refs.reachable.has(link.branch),
          pullRequestMerged: mergedPullRequests.has(link.branch),
        });
        if (mergedTip !== null) {
          yield* repository
            .markMerged({ ...link, tipSha: mergedTip })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("recording a merged bead branch failed", { cause }),
              ),
            );
        }
        return {
          issueId: link.beadId,
          branch: link.branch,
          state,
          abandonReason: link.abandonReason,
          linkedAt: link.linkedAt,
          linkedByThreadId: link.linkedByThreadId,
        } satisfies BeadsBranchLink;
      }),
    );
  });

  const link: BeadBranchStatus["Service"]["link"] = Effect.fn("BeadBranchStatus.link")(
    function* (input) {
      const cwd = input.cwd ?? Option.getOrNull(yield* projectRoot(input.projectId));
      const tipAtLink =
        cwd === null
          ? null
          : yield* git.resolveCommit({ cwd, revision: `refs/heads/${input.branch}` }).pipe(
              Effect.map(({ commitSha }) => commitSha),
              Effect.orElseSucceed(() => null),
            );
      yield* repository
        .link({
          projectId: input.projectId,
          beadId: input.beadId,
          branch: input.branch,
          linkedAt: DateTime.formatIso(yield* DateTime.now),
          linkedByThreadId: input.threadId,
          tipAtLink,
        })
        .pipe(Effect.mapError(toBeadsError("Could not link the bead to its branch")));
    },
  );

  const branchAction = Effect.fn("BeadBranchStatus.branchAction")(function* (
    input: BeadsBranchActionInput,
  ) {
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
