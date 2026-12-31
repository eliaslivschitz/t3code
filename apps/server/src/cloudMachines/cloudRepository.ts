/**
 * What a vendor's cloud machine may know about a thread's folder, and how its changes come back.
 * Only a public address and a commit ID leave this computer, never a file.
 */
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";

export class CloudRepositoryError extends Schema.TaggedError<CloudRepositoryError>()(
  "CloudRepositoryError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface CloudRepository {
  /** Without credentials, as anyone would clone it. */
  readonly url: string;
  readonly commit: string;
  /** The thread's folder inside the repository, or undefined at its root. */
  readonly folder: string | undefined;
  readonly hasUncommittedChanges: boolean;
}

const runGit = Effect.fn("cloudRepository.runGit")(function* (input: {
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly stdin?: string;
}) {
  const resolved = yield* resolveSpawnCommand("git", input.args, { env: input.environment });
  return yield* spawnAndCollect(
    "git",
    ChildProcess.make(resolved.command, resolved.args, {
      cwd: input.cwd,
      env: input.environment,
      shell: resolved.shell,
      stdin:
        input.stdin === undefined
          ? "ignore"
          : { stream: Stream.encodeText(Stream.make(input.stdin)) },
    }),
  ).pipe(
    Effect.timeout("60 seconds"),
    Effect.mapError(
      (cause) => new CloudRepositoryError({ detail: "Git did not answer in this folder.", cause }),
    ),
  );
});

/**
 * The public GitHub repository and pushed commit a cloud machine can start from, or undefined for a
 * folder without Git. Fails when the machine could not read the code without this computer's login.
 */
export const resolveCloudRepository = Effect.fn("cloudRepository.resolve")(function* (input: {
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly machine: string;
  /** The machine has its commit already, so commits made here since then need no push. */
  readonly started: boolean;
}) {
  const git = (...args: ReadonlyArray<string>) =>
    runGit({ cwd: input.cwd, args, environment: input.environment }).pipe(
      Effect.map((result) => (result.code === 0 ? result.stdout.trim() : undefined)),
    );
  const folder = yield* git("rev-parse", "--show-prefix");
  if (folder === undefined) return undefined;
  const commit = yield* git("rev-parse", "--verify", "HEAD");
  if (!commit) {
    return yield* new CloudRepositoryError({
      detail: `This project has no commits yet. Push one to GitHub, because ${input.machine} starts from there.`,
    });
  }
  const branch = yield* git("symbolic-ref", "--short", "-q", "HEAD");
  const pushedTo = yield* git(
    "for-each-ref",
    `--contains=${commit}`,
    "--format=%(refname)",
    "refs/remotes",
  );
  const names = (yield* git("remote"))?.split("\n").map((name) => name.trim()) ?? [];
  const upstream = branch ? yield* git("config", `branch.${branch}.remote`) : undefined;
  const holders = names.filter((name) =>
    pushedTo?.split("\n").some((ref) => ref.trim().startsWith(`refs/remotes/${name}/`)),
  );
  const usable = input.started ? names : holders;
  const remote = [upstream, "origin", ...usable].find(
    (name) => name !== undefined && usable.includes(name),
  );
  if (remote === undefined) {
    return yield* new CloudRepositoryError({
      detail: `Push this branch to GitHub first. ${input.machine} starts from GitHub, and commit ${commit.slice(0, 10)} is only on this computer.`,
    });
  }
  const repository = parseGitRemoteRepository((yield* git("remote", "get-url", remote)) ?? "");
  if (repository?.host !== "github.com") {
    return yield* new CloudRepositoryError({
      detail: `${input.machine} can only work on projects from GitHub for now.`,
    });
  }
  const url = `https://github.com/${repository.path}`;
  // Plain HTTP on purpose: Git would answer for a private repository with this computer's login.
  const http = yield* HttpClient.HttpClient;
  const status = yield* http.get(`${url}.git/info/refs?service=git-upload-pack`).pipe(
    Effect.map((response) => response.status),
    Effect.timeout("20 seconds"),
    Effect.mapError(
      (cause) => new CloudRepositoryError({ detail: "GitHub could not be reached.", cause }),
    ),
    Effect.scoped,
  );
  if (status !== 200) {
    return yield* new CloudRepositoryError({
      detail: `Nothing was sent: ${repository.path} is not public on GitHub, and ${input.machine} works on public repositories only.`,
    });
  }
  const changes = yield* git("status", "--porcelain", "--untracked-files=normal");
  return {
    url,
    commit,
    folder: folder.replace(/\/$/u, "") || undefined,
    hasUncommittedChanges: changes !== "",
  } satisfies CloudRepository;
});

const PATCH_BLOCK =
  /\n*===T3 PATCH base=([0-9a-f]{40}) tree=([0-9a-f]{40})===\r?\n([\s\S]*?)\n?===END T3 PATCH===[ \t]*\n*/u;

/** Tells the machine how to hand its work back. `git write-tree` lets this computer check the copy. */
export const cloudPatchInstructions = (commit: string) =>
  [
    "When you changed files the user should get, end your final answer with this block, outside any code fence:",
    `===T3 PATCH base=${commit} tree=<tree>===`,
    "<patch>",
    "===END T3 PATCH===",
    `Run \`git add -A\` first. <tree> is the output of \`git write-tree\`. <patch> is the exact, complete output of \`git -c core.quotepath=true diff --cached --binary --full-index --no-color ${commit}\`: every change since that commit, copied character for character.`,
    "T3 Code turns the block into a local branch and hides it, so say in words what you changed before it. Leave the block out when no file changed.",
  ].join("\n");

export interface CloudPatch {
  readonly base: string;
  readonly tree: string;
  readonly patch: string;
}

/** Splits an answer into the words for the user and the change it carries. */
export function takeCloudPatch(text: string): {
  readonly text: string;
  readonly patch: CloudPatch | undefined;
} {
  const match = PATCH_BLOCK.exec(text);
  if (match === null) return { text, patch: undefined };
  return {
    text: `${text.slice(0, match.index)}\n\n${text.slice(match.index + match[0].length)}`.trim(),
    patch: { base: match[1]!, tree: match[2]!, patch: `${match[3]!}\n` },
  };
}

/**
 * Commits a returned change on a new local branch through a private index, so the open checkout
 * stays as it is. The tree must equal the machine's: a model copies the patch by hand.
 */
export const commitCloudPatch = Effect.fn("cloudRepository.commitPatch")(function* (input: {
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly change: CloudPatch;
  readonly branch: string;
  readonly subject: string;
  readonly author: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem
    .makeTempDirectoryScoped({ prefix: "t3-cloud-patch-" })
    .pipe(
      Effect.mapError(
        (cause) =>
          new CloudRepositoryError({ detail: "Could not create a temporary folder.", cause }),
      ),
    );
  const environment = {
    ...input.environment,
    GIT_INDEX_FILE: path.join(directory, "index"),
    GIT_AUTHOR_NAME: input.author,
    GIT_AUTHOR_EMAIL: "cloud@t3.invalid",
    GIT_COMMITTER_NAME: input.author,
    GIT_COMMITTER_EMAIL: "cloud@t3.invalid",
  };
  const git = Effect.fnUntraced(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    failure: string,
    stdin?: string,
  ) {
    const result = yield* runGit({
      cwd,
      args,
      environment,
      ...(stdin === undefined ? {} : { stdin }),
    });
    if (result.code === 0) return result.stdout.trim();
    return yield* new CloudRepositoryError({ detail: failure, cause: result.stderr.trim() });
  });
  // `git apply` skips paths outside the folder it runs in.
  const root = yield* git(
    input.cwd,
    ["rev-parse", "--show-toplevel"],
    "This folder is no longer a Git repository.",
  );
  yield* git(
    root,
    ["read-tree", input.change.base],
    "The commit the change starts from is not on this computer.",
  );
  yield* git(
    root,
    ["-c", "core.autocrlf=false", "apply", "--cached", "--binary", "--whitespace=nowarn", "-"],
    "The change does not apply to the commit it started from.",
    input.change.patch,
  );
  const tree = yield* git(root, ["write-tree"], "Git could not store the change.");
  if (tree !== input.change.tree) {
    return yield* new CloudRepositoryError({
      detail: "The change arrived damaged: it does not match the files on the cloud machine.",
    });
  }
  const files = yield* git(
    root,
    ["diff", "--cached", "--name-only", input.change.base],
    "Git could not list the changed files.",
  );
  const commit = yield* git(
    root,
    ["commit-tree", tree, "-p", input.change.base, "-m", input.subject],
    "Git could not store the change.",
  );
  yield* git(
    root,
    // The empty old value refuses to move a branch that already exists.
    ["update-ref", `refs/heads/${input.branch}`, commit, ""],
    `The branch ${input.branch} already exists.`,
  );
  return { branch: input.branch, commit, fileCount: files === "" ? 0 : files.split("\n").length };
}, Effect.scoped);
