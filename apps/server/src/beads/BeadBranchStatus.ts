import {
  BeadsError,
  type BeadsBranchActionInput,
  type BeadsBranchLink,
  type BeadsBranchState,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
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
     * Links nothing for the default branch or a placeholder branch, and fails when the branch has
     * no history in common with the default branch.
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

// A new worktree thread starts on `t3/<8 hex>`, or `<prefix>/<8 hex>` with a custom prefix, and
// is renamed once its name is generated. A claim before that links nothing; a later one links.
const isPlaceholderBranch = (branch: string) =>
  isTemporaryWorktreeBranch(branch) || /(?:^|\/)[0-9a-f]{8}$/.test(branch);

const branchState = (
  link: Pick<BeadBranches.BeadBranchRow, "abandonedAt" | "forkPoint">,
  facts: {
    /** The local branch's tip, else the primary remote's; undefined when neither exists. */
    readonly tip: string | undefined;
    readonly reachableFromDefault: boolean;
    /** Heads of the pull requests from this branch merged into the default branch since the link. */
    readonly mergedPullRequestHeads: ReadonlyArray<string | null>;
  },
): BeadsBranchState => {
  if (link.abandonedAt !== null) return "abandoned";
  const { tip } = facts;
  if (tip === undefined) return facts.mergedPullRequestHeads.length > 0 ? "merged" : "gone";
  // Known limit: a branch with no work of its own, reset or fast-forwarded onto a newer default
  // branch, reads merged.
  const mergedInGit = tip !== link.forkPoint && facts.reachableFromDefault;
  // A pull request vouches only for the commit it merged; commits after it are new work.
  return mergedInGit || facts.mergedPullRequestHeads.includes(tip) ? "merged" : "open";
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

  // A fixed handful of Git calls per project, however many branches are linked.
  const readRefs = Effect.fn("BeadBranchStatus.readRefs")(function* (cwd: string) {
    const remote = yield* git.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));
    const patterns = ["refs/heads", ...(remote === null ? [] : [`refs/remotes/${remote}`])];
    const forEachRef = (args: ReadonlyArray<string>, allowNonZeroExit: boolean) =>
      git
        .execute({
          operation: "BeadBranchStatus.listRefs",
          cwd,
          args: ["for-each-ref", ...args, ...patterns],
          allowNonZeroExit,
        })
        .pipe(Effect.map((result) => (result.exitCode === 0 ? outputLines(result.stdout) : [])));
    const tips = new Map(
      (yield* forEachRef(["--format=%(objectname) %(refname)"], false)).map((line) => {
        const space = line.indexOf(" ");
        return [line.slice(space + 1), line.slice(0, space)] as const;
      }),
    );
    const remoteDefault =
      remote === null
        ? null
        : yield* git.resolveDefaultBranchName(cwd, remote).pipe(Effect.orElseSucceed(() => null));
    const defaultBranch =
      remoteDefault ?? ["main", "master"].find((name) => tips.has(`refs/heads/${name}`)) ?? null;
    // Merged here or on the host: the local default branch may lag behind the remote's or lead it.
    const defaultRefs =
      defaultBranch === null
        ? []
        : [
            `refs/heads/${defaultBranch}`,
            ...(remote === null ? [] : [`refs/remotes/${remote}/${defaultBranch}`]),
          ].filter((ref) => tips.has(ref));
    const refOf = (branch: string) =>
      [
        `refs/heads/${branch}`,
        ...(remote === null ? [] : [`refs/remotes/${remote}/${branch}`]),
      ].find((ref) => tips.has(ref));
    return { tips, defaultBranch, defaultRefs, refOf, forEachRef };
  });

  const forProject = Effect.fn("BeadBranchStatus.forProject")(function* (projectId: ProjectId) {
    const links = yield* repository
      .list(projectId)
      .pipe(Effect.mapError(toBeadsError("Could not read the beads' branches")));
    if (links.length === 0) return [];
    const root = yield* requireProject(projectId);
    const { reachable, refs } = yield* Effect.gen(function* () {
      const refs = yield* readRefs(root);
      const reachable = new Set<string>();
      for (const target of refs.defaultRefs) {
        for (const ref of yield* refs.forEachRef(
          [`--merged=${target}`, "--format=%(refname)"],
          true,
        )) {
          reachable.add(ref);
        }
      }
      return { reachable, refs };
    }).pipe(Effect.mapError(toBeadsError("Could not read the project's branches")));
    const mergedPullRequests =
      refs.defaultBranch === null
        ? []
        : (yield* repository
            .mergedPullRequests({
              projectId,
              branches: [...new Set(links.map((link) => link.branch))],
            })
            .pipe(Effect.mapError(toBeadsError("Could not read pull requests")))).filter(
            (pullRequest) => pullRequest.baseBranch === refs.defaultBranch,
          );
    return links.map((link): BeadsBranchLink => {
      const ref = refs.refOf(link.branch);
      const linkedAt = Date.parse(link.linkedAt);
      return {
        issueId: link.beadId,
        branch: link.branch,
        state: branchState(link, {
          tip: ref === undefined ? undefined : refs.tips.get(ref),
          reachableFromDefault: ref !== undefined && reachable.has(ref),
          // An earlier pull request from a branch of the same name is not this work.
          mergedPullRequestHeads: mergedPullRequests
            .filter(
              (pullRequest) =>
                pullRequest.headBranch === link.branch &&
                pullRequest.mergedAt !== null &&
                Date.parse(pullRequest.mergedAt) >= linkedAt,
            )
            .map((pullRequest) => pullRequest.headSha),
        }),
        abandonReason: link.abandonReason,
        linkedAt: link.linkedAt,
        linkedByThreadId: link.linkedByThreadId,
      };
    });
  });

  const link: BeadBranchStatus["Service"]["link"] = Effect.fn("BeadBranchStatus.link")(
    function* (input) {
      if (isPlaceholderBranch(input.branch)) return;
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
