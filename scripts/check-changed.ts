// oxlint-disable effecttsgo/node-builtin-import -- hashes inputs with node:crypto and sizes the budget with node:os.
// Runs CI's fast checks for this branch's changes: format of the
// changed files, knip, generated GraphQL operations, GT messages, lint and type check of the
// affected packages and their dependents, the test files beside the changed files, and
// the cross-file checks those miss (agent context budget, React Compiler
// coverage of the changed client files).
// A dependency change also gets the unused-patch install check below. CI still
// runs the full test suites and the jobs listed in the summary.
//
//   vp run check:changed                  compare against the closest merge base with any remote main
//   vp run check:changed <ref>            compare against the merge base with <ref>
//   vp run check:changed --compact        only print failing/timed-out step output plus summary
//   vp run check:changed --format         format changed files before running checks (opt-in)
//   vp run check:changed --concurrency 1  run the steps one at a time
//
// Uncommitted and untracked files count. Affected packages come from
// .github/scripts/ci-changes.cjs, the same mapping CI uses to gate its jobs.
// The steps run side by side within a budget derived from the machine's cores
// and available memory, and each prints its output when it finishes. A step
// running past the timeout is killed with its process group and reported as
// TIMEOUT. A rerun on exactly the files of the last passing run prints that
// run's summary.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import { directoryCandidateNames } from "@t3tools/shared/directoryEntries";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";
import { vitePlusCommand } from "./check-changed-command.ts";
import { HEAVY_TURN_ENV, withHeavyTurn } from "./lib/heavy-queue.ts";
import { routeSteps } from "./lib/update-route.ts";

const GiB = 1024 ** 3;

// A typecheck or test step can take several cores and gigabytes of memory, so
// allow one step per two cores and per 6 GiB of available memory.
export const defaultConcurrency = (cores: number, availableBytes: number) =>
  Math.max(1, Math.min(Math.floor(cores / 2), Math.floor(availableBytes / (6 * GiB))));

export type Outcome = "pass" | "FAIL" | "TIMEOUT";

// Matches ANSI CSI sequences so diagnostic detection works when FORCE_COLOR=1.
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;
const PRIMARY_DIAGNOSTIC_LINE = /(?:^|\s)(?:FAIL\b|×\s|✕\s|✗\s|error\s+TS\d+:)/;
const FALLBACK_DIAGNOSTIC_LINE =
  /(?:^|\s)(?:Error:|AssertionError|SyntaxError|TypeError|ReferenceError|ERR_[A-Z0-9_]+|error:)/;

export const compactStepOutput = (output: string, maxLines = 40): string => {
  const raw = output.trimEnd().split(/\r?\n/);
  let first = 0;
  while (first < raw.length && raw[first]!.trim() === "") first += 1;
  const lines = raw.slice(first);
  if (lines.length <= maxLines) return lines.join("\n");
  let firstDiag = -1;
  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index]!;
    const line = rawLine.includes("\u001b[") ? rawLine.replace(ANSI_ESCAPE, "") : rawLine;
    if (PRIMARY_DIAGNOSTIC_LINE.test(line)) {
      firstDiag = index;
      break;
    }
    if (firstDiag < 0 && FALLBACK_DIAGNOSTIC_LINE.test(line)) firstDiag = index;
  }
  if (firstDiag >= 0) {
    const start = Math.min(Math.max(0, firstDiag - 2), Math.max(0, lines.length - maxLines));
    const end = Math.min(lines.length, start + maxLines);
    const out: Array<string> = [];
    if (start > 0) out.push(`... (${start} earlier lines omitted)`);
    out.push(...lines.slice(start, end));
    if (end < lines.length) {
      out.push(
        `... (${lines.length - end} more lines omitted; rerun without --compact for full output)`,
      );
    }
    return out.join("\n");
  }
  const head = Math.floor(maxLines / 2);
  const tail = maxLines - head;
  return [
    ...lines.slice(0, head),
    `... (${lines.length - maxLines} lines omitted; rerun without --compact for full output)`,
    ...lines.slice(lines.length - tail),
  ].join("\n");
};

export interface Step<R> {
  readonly name: string;
  readonly run: Effect.Effect<{ readonly ok: boolean; readonly output: string }, never, R>;
  // Budget slots the step holds: one per worker it runs in parallel.
  readonly weight?: number;
  // Vitest runs started together race to rebuild node_modules/.vitest-cache (ENOTEMPTY).
  readonly serial?: boolean;
}

// Interrupting a step at its timeout closes the scopes of the processes it
// spawned, which kills each one's process group.
export const runSteps = Effect.fn("checkChanged.runSteps")(function* <R>(
  steps: ReadonlyArray<Step<R>>,
  options: {
    readonly concurrency: number;
    readonly timeoutSeconds: number;
    readonly compact?: boolean;
  },
) {
  const budget = yield* Semaphore.make(options.concurrency);
  // Steps claim budget one at a time, in order: Semaphore lets a light request
  // take free slots ahead of a waiting heavier one, which would delay typecheck.
  const admission = yield* Semaphore.make(1);
  const serial = yield* Semaphore.make(1);
  return yield* Effect.forEach(
    steps,
    (step) => {
      const timed = Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const result = yield* Effect.timeoutOption(step.run, `${options.timeoutSeconds} seconds`);
        const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
        const outcome: Outcome = Option.match(result, {
          onNone: () => "TIMEOUT",
          onSome: ({ ok }) => (ok ? "pass" : "FAIL"),
        });
        const time =
          outcome === "TIMEOUT"
            ? `killed after ${options.timeoutSeconds}s`
            : `${seconds.toFixed(1)}s`;
        if (!options.compact || outcome !== "pass") {
          yield* Console.log(`\n> vp ${step.name}  ${outcome}  ${time}`);
          const output = Option.getOrUndefined(result)?.output.trimEnd();
          if (output) {
            yield* Console.log(options.compact ? compactStepOutput(output) : output);
          }
        }
        return { name: step.name, outcome, time };
      });
      const slots = Math.min(step.weight ?? 1, options.concurrency);
      const limited = Effect.acquireUseRelease(
        admission.withPermit(budget.take(slots)),
        () => timed,
        () => budget.release(slots),
      );
      return step.serial ? serial.withPermit(limited) : limited;
    },
    { concurrency: "unbounded" },
  );
});

const CacheEntry = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, summary: Schema.Array(Schema.String) }),
);
const decodeCacheEntry = Schema.decodeEffect(CacheEntry);
const encodeCacheEntry = Schema.encodeEffect(CacheEntry);

const collectBytes = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  Stream.runCollect(stream).pipe(Effect.map((chunks) => Buffer.concat(chunks)));

// Fails on a nonzero exit: an empty file list from a broken index would
// otherwise pass as "no changes". quotePath=false keeps non-ASCII paths as real
// paths instead of quoted escapes.
export const git = Effect.fn("checkChanged.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", ["-c", "core.quotePath=false", ...args], { cwd }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collectBytes(handle.stdout), collectBytes(handle.stderr), handle.exitCode],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        return yield* Effect.fail(
          `check:changed: git ${args.join(" ")} exited with ${exitCode}: ${stderr.toString().trim()}`,
        );
      }
      return stdout;
    }),
  );
});
export const gitLines = (cwd: string, args: ReadonlyArray<string>) =>
  git(cwd, args).pipe(Effect.map((stdout) => stdout.toString().split("\n").filter(Boolean)));

const gitPaths = (cwd: string, command: "diff" | "ls-files", args: ReadonlyArray<string>) =>
  git(cwd, [command, "-z", ...args]).pipe(
    Effect.map((stdout) => stdout.toString().split("\0").filter(Boolean)),
  );

// Ignored files that checks read: generated sources, declarations, and env files.
const generatedInput = /(^|\/)\.(generated|astro)\//;
const declarationInput = /\.d\.ts$/;
const envInput = /(^|\/)\.env[^/]*$/;
const checkInput = new RegExp(
  `${generatedInput.source}|${declarationInput.source}|${envInput.source}`,
);
const inNodeModules = /(^|\/)node_modules\//;
// Astro regenerates these declarations before checking them. Counting its own
// outputs as inputs prevents a fresh worktree's first pass from being cached.
const astroOutputs = new Set([
  "apps/marketing/.astro/content.d.ts",
  "apps/marketing/.astro/types.d.ts",
]);

const INPUT_CATEGORY_LABELS = {
  tracked: "tracked files",
  untracked: "untracked files",
  generated: "generated files",
  declarations: "declarations",
  env: "env files",
  install: "install metadata",
} as const;

type InputCategory = keyof typeof INPUT_CATEGORY_LABELS;
export type InputCategoryDigests = Readonly<Record<InputCategory, string>>;

const classifyIgnoredInput = (file: string) => {
  if (file.endsWith("/")) return "untracked" as const;
  if (generatedInput.test(file)) return "generated" as const;
  if (declarationInput.test(file)) return "declarations" as const;
  return "env" as const;
};

export const changedInputCategories = (
  before: InputCategoryDigests,
  after: InputCategoryDigests,
): ReadonlyArray<string> =>
  (Object.keys(INPUT_CATEGORY_LABELS) as ReadonlyArray<InputCategory>)
    .filter((category) => before[category] !== after[category])
    .map((category) => INPUT_CATEGORY_LABELS[category]);

const IO_CONCURRENCY = 16;

// A path whose parent became a file fails with ENOTDIR, which Effect does not map to NotFound.
const isMissingPath = ({ reason }: PlatformError.PlatformError) =>
  reason._tag === "NotFound" ||
  (reason._tag === "BadResource" &&
    (reason.cause as NodeJS.ErrnoException | undefined)?.code === "ENOTDIR");

// One status walks the tree once for the untracked files, the ignored entries and the tracked
// paths that a directory may have replaced. `matching` lists an ignored directory without
// entering it: on Windows git follows pnpm's junctions in node_modules until MAX_PATH.
const scanWorktree = Effect.fn("checkChanged.scanWorktree")(function* (root: string) {
  const [status, index] = yield* Effect.all(
    [
      git(root, [
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--ignore-submodules=all",
        "--untracked-files=all",
        "--ignored=matching",
      ]),
      gitPaths(root, "ls-files", ["-v"]),
    ],
    { concurrency: 2 },
  );
  const records = status
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((record) => ({ state: record.slice(0, 2), file: record.slice(3) }));
  const withState = (state: string) =>
    records.filter((record) => record.state === state).map(({ file }) => file);
  return {
    untracked: withState("??"),
    ignored: withState("!!"),
    modified: records.filter(({ state }) => /^[^?!][^ ]$/.test(state)).map(({ file }) => file),
    // Skip-worktree and assume-unchanged files: git never reports an edit to one.
    flagged: index.filter((line) => !line.startsWith("H ")).map((line) => line.slice(2)),
  };
});

export const ignoredCheckInputs = Effect.fn("checkChanged.ignoredCheckInputs")(function* (
  root: string,
  worktree?: Effect.Success<ReturnType<typeof scanWorktree>>,
) {
  const scan = worktree ?? (yield* scanWorktree(root));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found = scan.ignored.filter((entry) => !entry.endsWith("/"));
  // Only git decides what a nested repository, a link or an unreadable directory contributes.
  const askGit: Array<string> = [];
  // Shared by the whole walk. Only the read holds a permit: a parent waits for its children.
  const reads = yield* Semaphore.make(32);
  const walk = (dir: string): Effect.Effect<void> =>
    reads.withPermit(fs.readDirectoryEntries(path.join(root, dir))).pipe(
      Effect.flatMap((entries) => {
        if (entries.some(({ name }) => name === ".git")) {
          askGit.push(dir);
          return Effect.void;
        }
        const directories: Array<string> = [];
        for (const { name, type } of entries) {
          if (name === "node_modules") continue;
          if (type === "Directory") directories.push(`${dir}${name}/`);
          else if (type === "File") found.push(dir + name);
          else askGit.push(dir + name);
        }
        return Effect.forEach(directories, walk, { concurrency: "unbounded", discard: true });
      }),
      Effect.catch(() => Effect.sync(() => void askGit.push(dir))),
    );
  yield* Effect.forEach(
    scan.ignored.filter((entry) => entry.endsWith("/") && !inNodeModules.test(entry)),
    walk,
    { concurrency: "unbounded", discard: true },
  );
  // Status hides an ignored directory that replaced a tracked file.
  yield* Effect.forEach(
    new Set([...scan.modified, ...scan.flagged]),
    (file) =>
      fs.stat(path.join(root, file)).pipe(
        Effect.map((info) => {
          if (info.type === "Directory") askGit.push(`${file}/`);
        }),
        Effect.ignore,
      ),
    { concurrency: IO_CONCURRENCY, discard: true },
  );
  // Calls fit Windows' 32,767-character command line: 16 covers `:(literal)`, quotes, a space.
  // `.git/` matches nothing; it stops git starting its walk inside a nested repository.
  const longest = askGit.reduce((max, entry) => Math.max(max, entry.length), 0);
  const size = Math.max(1, Math.floor(30_000 / (longest + 16)));
  for (let start = 0; start < askGit.length; start += size) {
    const batch = askGit.slice(start, start + size).map((entry) => `:(literal)${entry}`);
    found.push(
      ...(yield* gitPaths(root, "ls-files", [
        "--others",
        "--ignored",
        "--exclude-standard",
        "--",
        ":(literal).git/",
        ...batch,
      ])),
    );
  }
  // A nested repository is listed by its directory.
  return [...new Set(found)]
    .filter((file) => !astroOutputs.has(file))
    .filter((file) => !inNodeModules.test(file) && (file.endsWith("/") || checkInput.test(file)))
    .sort();
});

export const comparisonBase = Effect.fn("checkChanged.comparisonBase")(function* (
  root: string,
  explicitRef: Option.Option<string>,
) {
  const candidates = Option.isSome(explicitRef)
    ? [{ ref: explicitRef.value, rev: explicitRef.value }]
    : (yield* gitLines(root, ["remote"])).map((name) => ({
        ref: name + "/main",
        rev: "refs/remotes/" + name + "/main",
      }));
  let closest: { ref: string; base: string; ahead: number } | undefined;
  for (const { ref, rev } of candidates) {
    const base = yield* git(root, ["merge-base", "HEAD", rev]).pipe(
      Effect.map((stdout) => stdout.toString().trim()),
      Effect.orElseSucceed(() => undefined),
    );
    if (!base) continue;
    const ahead = Number((yield* git(root, ["rev-list", "--count", base + "..HEAD"])).toString());
    if (!closest || ahead < closest.ahead) closest = { ref, base, ahead };
    // A zero distance is optimal; later ties never replace the first candidate.
    if (ahead === 0) break;
  }
  if (!closest) {
    const tried = candidates.map(({ ref }) => ref).join(", ") || "a remote main";
    return yield* Effect.fail(
      "check:changed: no merge base with " + tried + ". Run git fetch or pass a ref.",
    );
  }
  return closest;
});

// CI's lint and knip also read Astro components' frontmatter.
const CODE = /\.(?:[cm]?[jt]sx?|astro)$/;
const TEST = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
// CI runs the .github/scripts tests with `node --test`; vitest passes a failing node:test file.
const NODE_TEST = /^\.github\/scripts\//;
export const splitTests = (tests: Iterable<string>, platform: NodeJS.Platform) => {
  const paths =
    platform === "win32" ? Array.from(tests, (file) => file.replaceAll("\\", "/")) : tests;
  const all = [...new Set(paths)];
  return {
    vitestTests: all.filter((file) => !NODE_TEST.test(file)),
    nodeTests: all.filter((file) => NODE_TEST.test(file)),
  };
};
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A flag wins over its environment variable; either must be a positive integer.
const override = Effect.fn("checkChanged.override")(function* (
  flagName: string,
  flag: Option.Option<number>,
  envName: string,
) {
  const [name, value] = Option.isSome(flag)
    ? [`--${flagName}`, flag]
    : [envName, yield* Config.option(Config.Int(envName))];
  if (Option.isSome(value) && value.value < 1) {
    return yield* Effect.fail(`check:changed: ${name} must be a positive integer.`);
  }
  return value;
});

// The Nitro client stays installed but the fork does not check it, so files under it are dropped
// here; the package itself is filtered out of the checked workspace below.
export const withoutUncheckedApps = (files: ReadonlyArray<string>) =>
  files.filter((file) => !file.startsWith("apps/mobile-nitro/"));

// Tests that read a doc; a changed doc has no test beside it to select them.
export const docReaderTests = (files: ReadonlyArray<string>) =>
  files.includes("docs/user/t3-connect-troubleshooting.md")
    ? ["apps/server/src/cloud/ConnectReachability.test.ts"]
    : [];

// The changed files and their snapshot share one scan, so a file added between the two can
// never be cached as passing without having been checked.
const scanChanges = Effect.fn("checkChanged.scanChanges")(function* (root: string, base: string) {
  // --no-renames lists a rename as its old and new path, as CI does.
  const flags = ["--no-renames", "--no-ext-diff", "--no-textconv", base, "--"];
  const [raw, scan] = yield* Effect.all(
    [git(root, ["diff", "--raw", "-z", "--no-abbrev", ...flags]), scanWorktree(root)],
    { concurrency: 2 },
  );
  // `-z` output is "<meta>\0<path>\0" per file, so splitting leaves one trailing "".
  const records = raw.toString().split("\0");
  const trailing = records.pop();
  // Staging replaces Git's zero destination ID with a blob ID. Hash the modes
  // and worktree bytes so staging an unchanged edit keeps the passing result.
  const regular =
    /^:((?:100644|100755|000000) (?:100644|100755|000000)) [a-f0-9]+ [a-f0-9]+ [AMD]$/;
  const paths = records.filter((_, i) => i % 2);
  const modes = records.filter((_, i) => i % 2 === 0).map((meta) => regular.exec(meta)?.[1]);
  // Links, submodules, unmerged records and non-UTF8 paths still need the full patch.
  const needsPatch =
    trailing !== "" ||
    records.length % 2 !== 0 ||
    modes.includes(undefined) ||
    paths.some((file) => file.includes("\uFFFD"));
  const tracked = needsPatch
    ? {
        files: yield* gitPaths(root, "diff", ["--name-only", "--no-renames", base, "--"]),
        fingerprint: yield* git(root, ["diff", "--binary", ...flags]),
      }
    : { files: paths, fingerprint: Buffer.from(modes.join("\0")) };
  return {
    base,
    scan,
    tracked,
    files: withoutUncheckedApps([...new Set([...tracked.files, ...scan.untracked])]).sort(),
  };
});

const hashFiles = Effect.fn("checkChanged.hashFiles")(function* (
  root: string,
  files: ReadonlyArray<string>,
  prefix?: Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // One digest per file, so concurrent reads never hold every file in memory.
  const digests = yield* Effect.forEach(
    files,
    Effect.fnUntraced(function* (file) {
      // Untracked nested repositories are listed as directories.
      const info = yield* Effect.option(fs.stat(path.join(root, file)));
      if (Option.isNone(info) || info.value.type !== "File") return "";
      const bytes = yield* fs.readFile(path.join(root, file));
      return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    }),
    { concurrency: IO_CONCURRENCY },
  );
  const hash = NodeCrypto.createHash("sha256");
  if (prefix) hash.update(prefix);
  files.forEach((file, index) => hash.update(`\0${file}\0${digests[index]}`));
  return hash.digest("hex");
});

// Ignored generated sources, declarations, env files, and install state affect check results.
// Hash each category separately so a post-run mismatch names which kind of input changed.
const inputSnapshot = Effect.fn("checkChanged.inputSnapshot")(function* (
  root: string,
  { base, scan, tracked }: Effect.Success<ReturnType<typeof scanChanges>>,
) {
  const ci = Option.getOrElse(yield* Config.option(Config.String("CI")), () => "");
  const byCategory = {
    untracked: [...scan.untracked],
    generated: [] as Array<string>,
    declarations: [] as Array<string>,
    env: [] as Array<string>,
  };
  for (const file of yield* ignoredCheckInputs(root, scan)) {
    byCategory[classifyIgnoredInput(file)].push(file);
  }
  const categories: InputCategoryDigests = {
    tracked: yield* hashFiles(root, [...tracked.files, ...scan.flagged], tracked.fingerprint),
    untracked: yield* hashFiles(root, byCategory.untracked),
    generated: yield* hashFiles(root, byCategory.generated),
    declarations: yield* hashFiles(root, byCategory.declarations),
    env: yield* hashFiles(root, byCategory.env),
    install: yield* hashFiles(root, ["node_modules/.modules.yaml", "node_modules/.pnpm/lock.yaml"]),
  };
  const keyHash = NodeCrypto.createHash("sha256");
  // CI changes test behavior (vite.config.ts rejects .only under CI).
  keyHash.update(`${process.version}\0${base}\0${ci}\0`);
  for (const category of Object.keys(INPUT_CATEGORY_LABELS) as ReadonlyArray<InputCategory>) {
    keyHash.update(`${category}:${categories[category]}\0`);
  }
  return { key: keyHash.digest("hex"), categories };
});

const checkChanged = Effect.fn("checkChanged")(function* (input: {
  readonly ref: Option.Option<string>;
  readonly concurrency: Option.Option<number>;
  readonly timeout: Option.Option<number>;
  readonly compact: boolean;
  readonly format: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const inRoot = (file: string) => path.join(root, file);
  const isPresent = (file: string) =>
    fs.exists(inRoot(file)).pipe(Effect.catchIf(isMissingPath, () => Effect.succeed(false)));

  // macOS counts its file cache as used, so available memory there would
  // starve a large Mac. Elsewhere availableMemory() honors a cgroup limit.
  const platform = yield* HostProcess.Platform;
  const concurrency = Option.getOrElse(
    yield* override("concurrency", input.concurrency, "CHECK_CHANGED_CONCURRENCY"),
    () =>
      defaultConcurrency(
        NodeOS.availableParallelism(),
        platform === "darwin" ? NodeOS.totalmem() : process.availableMemory(),
      ),
  );
  const timeoutSeconds = Option.getOrElse(
    yield* override("timeout", input.timeout, "CHECK_CHANGED_TIMEOUT"),
    () => 900,
  );

  const { ref, base } = yield* comparisonBase(root, input.ref);
  let changes = yield* scanChanges(root, base);
  let files = changes.files;

  if (files.length === 0) {
    yield* Console.log(`check:changed: no changes since ${base.slice(0, 12)} (${ref}).`);
    return true;
  }
  yield* Console.log(`check:changed: ${files.length} files since ${base.slice(0, 12)} (${ref})`);

  let snapshot = yield* inputSnapshot(root, changes);
  const cachePath = inRoot("node_modules/.cache/check-changed.json");
  // A missing or unreadable cache is a miss, never a failure.
  const cached = yield* fs
    .readFileString(cachePath)
    .pipe(Effect.flatMap(decodeCacheEntry), Effect.option);
  if (Option.isSome(cached) && cached.value.key === snapshot.key) {
    yield* Console.log("Nothing changed since the last passing run.\n");
    for (const line of cached.value.summary) yield* Console.log(line);
    yield* Console.log("  cache: hit");
    return true;
  }

  // Output is piped, so keep the colors a terminal would get.
  const env = { ...HEAVY_TURN_ENV, ...(process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}) };
  const vp = (args: ReadonlyArray<string>, cwd = root) =>
    Effect.scoped(
      Effect.gen(function* () {
        const [command, commandArgs] = vitePlusCommand(args, platform);
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, commandArgs, {
            cwd,
            env,
            extendEnv: true,
            forceKillAfter: "5 seconds",
          }),
        );
        const [output, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
          { concurrency: 2 },
        );
        return { ok: exitCode === 0, output };
      }),
    ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: error.message })));
  const command = (name: string, args: ReadonlyArray<string>) => ({ name, run: vp(args) });

  // Format changed files before taking the cache baseline and building the check plan so any
  // concurrent edit during formatting is still checked by every step before caching.
  let preResults: Array<{
    readonly name: string;
    readonly outcome: Outcome;
    readonly time: string;
  }> = [];
  if (input.format) {
    const initialPresent = yield* Effect.filter(files, isPresent, {
      concurrency: IO_CONCURRENCY,
    });
    if (initialPresent.length > 0) {
      const formatted = yield* runSteps(
        [command("format", ["fmt", "--no-error-on-unmatched-pattern", ...initialPresent])],
        { concurrency: 1, timeoutSeconds, compact: input.compact },
      );
      if (formatted.every((result) => result.outcome === "pass")) {
        changes = yield* scanChanges(root, base);
        snapshot = yield* inputSnapshot(root, changes);
        files = changes.files;
        if (files.length === 0) {
          yield* Console.log(`check:changed: no changes since ${base.slice(0, 12)} (${ref}).`);
          return true;
        }
      } else {
        preResults = [...formatted];
      }
    }
  }

  const present = yield* Effect.filter(files, isPresent, {
    concurrency: IO_CONCURRENCY,
  });
  const code = present.filter((file) => CODE.test(file));
  const packages = readWorkspace().filter((pkg) => !pkg.dir.startsWith("apps/mobile-nitro"));
  const { affected, outputs } = decide(files, packages, false);

  // Changed test files, and the test files beside a changed source file
  // (foo.ts -> foo.test.ts, foo.browser.test.tsx). Vitest's import-graph
  // `related` reaches most of a package: one leaf server file pulled in 252 of
  // 406 server test files and took 7 minutes. CI runs the rest.
  const tests = new Set(code.filter((file) => TEST.test(file)));
  const presentCode = new Set(code);
  const sourcesByDir = Map.groupBy(
    files.filter((file) => presentCode.has(file) || (CODE.test(file) && !TEST.test(file))),
    (file) => path.dirname(file),
  );
  const adjacentTests = yield* Effect.forEach(
    sourcesByDir,
    Effect.fnUntraced(function* ([dir, sources]) {
      // A removed source can have a surviving sibling test, but the parent
      // may have been deleted or replaced by a non-directory in the same diff.
      if (!sources.some((file) => presentCode.has(file))) {
        const type = yield* fs.stat(inRoot(dir)).pipe(
          Effect.map((info) => info.type),
          Effect.catchIf(isMissingPath, () => Effect.undefined),
        );
        if (type !== "Directory") return [];
      }
      const siblings = (yield* fs.readDirectory(inRoot(dir))).filter((entry) => TEST.test(entry));
      return sources.flatMap((file) => {
        const prefix = `${path.basename(file).replace(CODE, "")}.`;
        return siblings
          .filter((entry) => entry.startsWith(prefix))
          .map((entry) => path.join(dir, entry));
      });
    }),
    { concurrency: IO_CONCURRENCY },
  );
  for (const test of adjacentTests.flat()) tests.add(test);
  for (const test of docReaderTests(files)) tests.add(test);
  // It reads files other than the ones beside it, so no changed file selects it.
  if (affected.includes("t3")) tests.add("apps/server/src/provider/AgentContextBudget.test.ts");
  const { vitestTests, nodeTests } = splitTests(tests, platform);

  // React Compiler coverage compiles every client source file, so run only the
  // changed files' cases, in one extra step: a -t filter in the main test step
  // would drop every other test. An app is skipped when the main step already
  // runs its coverage file unfiltered. File filters mirror each coverage test.
  const compilerApps = [
    {
      test: "apps/web/src/reactCompilerCoverage.test.ts",
      root: "apps/web/src/",
      // Test names keep the repo-relative path.
      name: (file: string) => file,
      compiled: (file: string) =>
        /\.tsx?$/.test(file) && !/\.(test|browser)\.tsx?$/.test(file) && !file.endsWith(".gen.ts"),
      // Web has only per-file cases.
      always: [],
    },
    {
      test: "apps/mobile/src/reactCompilerCoverage.test.ts",
      root: "apps/mobile/src/",
      name: (file: string) => file.slice("apps/mobile/".length),
      compiled: (file: string) => /\.tsx?$/.test(file) && !/\.(test\.tsx?|d\.ts)$/.test(file),
      // The Metro, cache, and stale-allowlist cases check more than one file, deletions included.
      always: ["^(?!.*compiles )"],
    },
  ].flatMap(({ test, root: appRoot, name, compiled, always }) => {
    const changed = files.filter((file) => file.startsWith(appRoot) && compiled(file));
    if (changed.length === 0 || tests.has(test)) return [];
    const names = changed
      .filter((file) => present.includes(file))
      .map((file) => `compiles ${escapeRegExp(name(file))}$`);
    const pattern = [...names, ...always];
    return pattern.length > 0 ? [{ test, names, pattern }] : [];
  });

  // knip:check cannot be scoped to a package. Any code change can leave a file,
  // export, or dependency unused (removing the last import of a helper does), so
  // it runs whenever code or a manifest changes. It reparses only what changed
  // since its last run in this checkout.
  const runKnip = files.some(
    (file) => CODE.test(file) || path.basename(file) === "package.json" || file === "knip.jsonc",
  );

  // A version bump can leave a patch unused, causing pnpm to reject the install
  // with ERR_PNPM_UNUSED_PATCH. Check it here as Release Smoke does in CI.
  const runPatchCheck = files.some(
    (file) =>
      file === "pnpm-workspace.yaml" ||
      file === "pnpm-lock.yaml" ||
      file === ".pnpmfile.cjs" ||
      file.startsWith("patches/") ||
      file.startsWith("apps/mobile/deps/") ||
      file.startsWith("apps/web/deps/") ||
      path.basename(file) === "package.json",
  );

  // Resolve without the lockfile in a temp copy to preserve the working tree and lockfile.
  // Copy mobile modules too: they are file: dependencies, not workspace packages.
  // Cached registry metadata limits this to patches stranded by local changes, not registry drift.
  const checkPatches = Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-patch-check-" });
      const copy = Effect.fnUntraced(function* (relative: string) {
        const dest = path.join(temp, relative);
        yield* fs.makeDirectory(path.dirname(dest), { recursive: true });
        yield* fs.copy(inRoot(relative), dest);
      });
      const copies = ["package.json", "pnpm-workspace.yaml"];
      // Every workspace package, Nitro included: patches for the packages it pulls in must find a user.
      for (const pkg of readWorkspace()) copies.push(`${pkg.dir}/package.json`);
      const modulesDir = "apps/mobile/modules";
      if (yield* fs.exists(inRoot(modulesDir))) {
        for (const entry of directoryCandidateNames(
          yield* fs.readDirectoryEntries(inRoot(modulesDir)),
        )) {
          const manifest = `${modulesDir}/${entry}/package.json`;
          if (yield* fs.exists(inRoot(manifest))) copies.push(manifest);
        }
      }
      for (const extra of ["apps/mobile/deps", "apps/web/deps", "patches", ".pnpmfile.cjs"]) {
        if (yield* fs.exists(inRoot(extra))) copies.push(extra);
      }
      yield* Effect.forEach(copies, copy, { concurrency: IO_CONCURRENCY, discard: true });
      const result = yield* vp(["install", "--lockfile-only", "--ignore-scripts"], temp);
      if (result.ok || !result.output.includes("ERR_PNPM_UNUSED_PATCH")) return result;
      return {
        ok: false,
        output:
          `${result.output}\nUnused dependency patches: remove each patch named above from ` +
          "patchedDependencies in pnpm-workspace.yaml and from patches/, " +
          "update it to the version the install resolves, " +
          "or pin the dependency that pulls it in to the patched version.",
      };
    }),
  ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: error.message })));

  // CI's Lint job checks that generated GraphQL operations match their sources.
  const graphql = [
    "apps/server",
    "packages/issue-tracker-linear",
    "packages/source-control-github",
  ].filter((dir) => files.some((file) => file.startsWith(`${dir}/`)));
  // GT validates the messages in the changed files of these apps and of the packages they scan.
  // CI's Lint job validates every message, which takes minutes. No names also means every
  // message, for a change whose names could overrun the 32K characters Windows allows a command.
  const checksMessages = ["@t3tools/web", "@t3tools/mobile", "@t3tools/desktop"].some((pkg) =>
    affected.includes(pkg),
  );
  const messageFiles = code.join(" ").length > 8_000 ? [] : code;
  // The affected packages include dependents, so a change is checked against its callers too.
  // A change that affects every package checks the whole workspace, root files included.
  const affectedDirs = packages.filter((pkg) => affected.includes(pkg.name)).map((pkg) => pkg.dir);
  const checkPaths =
    affectedDirs.length === packages.length
      ? []
      : [
          ...affectedDirs,
          ...code.filter((file) => !affectedDirs.some((dir) => file.startsWith(`${dir}/`))),
        ];
  const compilerFiles = compilerApps.reduce((count, app) => count + app.names.length, 0);

  const steps: Array<Step<never>> = [
    ...(runPatchCheck ? [{ name: "unused patches", run: checkPatches }] : []),
    ...(preResults.length === 0 && present.length > 0
      ? [command("format", ["fmt", "--check", "--no-error-on-unmatched-pattern", ...present])]
      : []),
    ...(code.length > 0 || affected.length > 0
      ? [
          {
            // Lint rules, type errors and the Effect rules, which only this build of Oxlint has.
            ...command("check", [
              "exec",
              "effect-tsgo",
              "vp",
              "check",
              "--no-fmt",
              "--no-error-on-unmatched-pattern",
              ...checkPaths,
            ]),
            weight: concurrency,
          },
        ]
      : []),
    command("client parity", ["exec", "node", "scripts/check-client-parity.ts", "--base", base]),
    ...(runKnip ? [command("knip", ["run", "knip:check"])] : []),
    ...graphql.map((dir) =>
      command(`graphql (${dir})`, ["run", "--filter", `./${dir}`, "generate", "--check"]),
    ),
    ...(affected.includes("@t3tools/shared") || files.includes("scripts/generate-html-render.ts")
      ? [command("HTML preview assets", ["run", "html-render:generate", "--check"])]
      : []),
    // Every app ships the committed page, so a change of the code in it, also of shared code,
    // reaches no device without a build.
    ...(affected.includes("@t3tools/sound-studio")
      ? [
          command("sound studio page", [
            "exec",
            "node",
            "packages/sound-studio/build.mjs",
            "--check",
          ]),
        ]
      : []),
    ...(checksMessages && code.length > 0
      ? [command("i18n", ["exec", "node", "scripts/i18n-check.ts", ...messageFiles])]
      : []),
    ...(affected.includes("@t3tools/marketing")
      ? [command("astro check", ["run", "--filter", "@t3tools/marketing", "typecheck"])]
      : []),
    // From the repo root, the root vite.config.ts hands each file to its package's config.
    ...(vitestTests.length > 0
      ? [
          {
            ...command(`test (${vitestTests.length} files)`, [
              "test",
              "run",
              "--passWithNoTests",
              ...vitestTests,
            ]),
            serial: true,
          },
        ]
      : []),
    ...(nodeTests.length > 0
      ? [
          command(`node --test (${nodeTests.length} files)`, [
            "exec",
            "node",
            "--test",
            ...nodeTests,
          ]),
        ]
      : []),
    ...(compilerApps.length > 0
      ? [
          {
            ...command(`react compiler (${compilerFiles} files)`, [
              "test",
              "run",
              ...compilerApps.map((app) => app.test),
              "-t",
              compilerApps.flatMap((app) => app.pattern).join("|"),
            ]),
            serial: true,
          },
        ]
      : []),
  ];

  const results = [
    ...preResults,
    ...(yield* runSteps(steps, { concurrency, timeoutSeconds, compact: input.compact }).pipe(
      withHeavyTurn("check", "check:changed"),
    )),
  ];

  const summary = ["check:changed summary"];
  for (const result of results) {
    summary.push(`  ${result.outcome}  ${result.name}  ${result.time}`);
  }
  if (results.some((result) => result.outcome === "TIMEOUT")) {
    summary.push(
      `  TIMEOUT: ran past ${timeoutSeconds}s and was killed; this is not a check failure. ` +
        "Raise --timeout or lower --concurrency.",
    );
  }
  const ciOnly = Object.entries({
    "full test suites": outputs.test || outputs.test_web || outputs.test_server,
    build: outputs.build,
    rust: outputs.rust,
    "mobile native lint": outputs.mobile_native,
    "release smoke": outputs.release_smoke,
  }).flatMap(([job, runs]) => (runs ? [job] : []));
  if (ciOnly.length > 0) summary.push(`  CI also runs: ${ciOnly.join(", ")}`);
  const routes = routeSteps(files).map((step) => `${step.title} (${step.files.length})`);
  summary.push(
    `  reaches: ${routes.join("; ") || "no device"}. More: vp run update-route --since <ref>`,
  );
  if (!runPatchCheck) summary.push("  unused patch check skipped: no dependency files changed");
  if (!runKnip) summary.push("  knip skipped: no code or manifest changed");
  yield* Console.log(`\n${summary.join("\n")}`);

  if (results.some((result) => result.outcome !== "pass")) return false;
  // Recompute after a passing run so edits made during it are never cached as passing.
  const after = yield* inputSnapshot(root, yield* scanChanges(root, base));
  if (after.key !== snapshot.key) {
    const changed = changedInputCategories(snapshot.categories, after.categories);
    yield* Console.log(`  pass not cached: ${changed.join(", ")} changed during the run`);
    return true;
  }
  // Write then rename, so a concurrent run never reads half a file.
  const temp = `${cachePath}.${process.pid}`;
  const cachedOk = yield* Effect.gen(function* () {
    yield* fs.makeDirectory(path.dirname(cachePath), { recursive: true });
    yield* fs.writeFileString(temp, yield* encodeCacheEntry({ key: snapshot.key, summary }));
    yield* fs.rename(temp, cachePath);
    return true;
  }).pipe(
    Effect.catch((error) =>
      Console.warn(`  pass not cached: ${error.message}`).pipe(Effect.as(false)),
    ),
  );
  if (cachedOk) yield* Console.log("  cache: updated");
  return true;
});

export const checkChangedCommand = Command.make(
  "check-changed",
  {
    ref: Argument.String("ref").pipe(
      Argument.withDescription("Compare against the merge base with this ref."),
      Argument.optional,
    ),
    concurrency: Flag.Int("concurrency").pipe(
      Flag.withDescription(
        "Budget of parallel steps and typecheck workers; also CHECK_CHANGED_CONCURRENCY. Defaults to one per two cores and per 6 GiB of available memory.",
      ),
      Flag.optional,
    ),
    timeout: Flag.Int("timeout").pipe(
      Flag.withDescription(
        "Seconds before a step is killed; also CHECK_CHANGED_TIMEOUT. Defaults to 900.",
      ),
      Flag.optional,
    ),
    compact: Flag.Boolean("compact").pipe(
      Flag.withDescription(
        "Print step output only for failing or timed-out steps, plus the summary and cache status.",
      ),
      Flag.withDefault(false),
    ),
    format: Flag.Boolean("format").pipe(
      Flag.withDescription(
        "Format changed files before running checks (opt-in; default is read-only).",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    checkChanged(input).pipe(
      Effect.catch((message) => Console.error(message).pipe(Effect.as(false))),
      // exitCode, not a failed exit: runMain calls process.exit() on failure, and
      // piped stdout is asynchronous on macOS, so it would cut off step output.
      Effect.flatMap((ok) =>
        Effect.sync(() => {
          if (!ok) process.exitCode = 1;
        }),
      ),
    ),
).pipe(Command.withDescription("Run CI's fast checks for this branch's changes."));

if (import.meta.main) {
  Command.run(checkChangedCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
