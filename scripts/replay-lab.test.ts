// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink API cannot request a Windows directory junction.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@t3tools/shared/HostProcess";

import { readRepoGit, replayOutputDirectory } from "./replay-lab.ts";
import { LIVE_SHELL_DATA, LiveRouteError, makeLiveHandler } from "./replay-lab/live.ts";
import {
  branchStateOverTime,
  buildSnapshot,
  type BranchGit,
  type ReplayFacts,
} from "./replay-lab/model.ts";

it.live("keeps private output outside the repository and other Git worktrees", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const repo = path.join(root, "source");
    yield* fs.makeDirectory(repo);
    const refused = (out: string) => Effect.flip(replayOutputDirectory(repo, out));
    const nested = path.join(repo, "new", "nested");
    for (const out of [repo, nested, path.toNamespacedPath(nested), path.join(repo, "..foo")]) {
      assert.equal((yield* refused(out))._tag, "ReplayLabError");
    }
    const other = yield* path.fromFileUrl(new URL(".", import.meta.url));
    assert.equal((yield* refused(path.join(other, "private")))._tag, "ReplayLabError");
    const outside = path.join(root, "source-private", "new");
    try {
      vi.stubEnv("GIT_CEILING_DIRECTORIES", path.dirname(other));
      assert.equal((yield* refused(path.join(other, "private")))._tag, "ReplayLabError");
      vi.stubEnv("GIT_DIR", path.join(root, "missing"));
      assert.equal((yield* refused(outside))._tag, "ReplayLabError");
    } finally {
      vi.unstubAllEnvs();
    }
    const alias = path.join(root, "alias");
    const linked = yield* Effect.promise(() =>
      NodeFSP.symlink(repo, alias, "junction").then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "EPERM" || error.code === "EACCES" || error.code === "ENOSYS")
            return false;
          throw error;
        },
      ),
    );
    if (linked) assert.equal((yield* refused(path.join(alias, "new")))._tag, "ReplayLabError");
    assert.equal(yield* replayOutputDirectory(repo, outside), outside);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "distinguishes an untouched branch from a multi-commit fast-forward without the default reflog",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const from = "2026-01-01T00:00:00Z";
      const now = "2026-01-03T00:00:00Z";
      // Never let a hook's GIT_DIR or GIT_INDEX_FILE redirect the fixture's writes.
      const env = {
        PATH: (yield* HostProcess.Environment).PATH,
        GIT_CONFIG_GLOBAL: yield* fs.makeTempFileScoped(),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z",
      };
      for (const args of [
        ["init", "-b", "main"],
        ["commit", "--allow-empty", "-m", "Initial"],
        ["commit", "--allow-empty", "-m", "Base"],
        ["branch", "untouched"],
        ["branch", "no-log"],
        ["switch", "-c", "feature"],
        ["commit", "--allow-empty", "-m", "First"],
        ["commit", "--allow-empty", "-m", "Second"],
        ["switch", "main"],
        ["merge", "--ff-only", "feature"],
        ["switch", "-c", "side"],
        ["commit", "--allow-empty", "-m", "Side"],
        ["switch", "main"],
        ["merge", "--no-ff", "side", "-m", "Merge side"],
        ["reflog", "expire", "--expire=all", "main", "no-log", "side"],
      ]) {
        const command = ChildProcess.make(
          "git",
          ["-c", "user.name=Replay", "-c", "user.email=test@example.invalid", ...args],
          { cwd, env },
        );
        assert.equal(yield* spawner.exitCode(command), 0, args.join(" "));
      }
      const facts: ReplayFacts = {
        project: { id: "p", title: "Project" },
        decisionEngineCalls: 0,
        routeRecordedAt: now,
        threadCreatedAt: {},
        threads: ["untouched", "no-log", "feature", "side"].map((name) => ({
          key: name,
          threadId: name,
          title: name,
          why: "",
          prompt: "",
          createdAt: from,
          settledAt: now,
          recordedBranch: name,
          branches: [{ name, origin: "thread" }],
          mainCommits: [],
          runs: [],
          forks: [],
          helpers: [],
          route: {
            outcome: "send",
            segments: [],
            latencyMs: 0,
            tasks: [
              { id: name, title: name, text: name, confidence: 1, destination: { _tag: "here" } },
            ],
          },
        })),
      };
      const git = yield* readRepoGit(cwd, facts, now);
      const snapshot = buildSnapshot({ facts, git, now, splitNow: () => 0 });
      assert.deepEqual(
        snapshot.threads.map((thread) => {
          const branch = thread.branches[0];
          return [
            branch?.state,
            branch?.commits.map((commit) => commit.subject),
            branch?.landedAt,
            thread.beads[0]?.changes.at(-1)?.done,
          ];
        }),
        [
          ["open", [], null, false],
          ["open", [], null, false],
          ["merged", ["First", "Second"], "2026-01-02T00:00:00.000Z", true],
          ["merged", ["Side"], "2026-01-02T00:00:00.000Z", true],
        ],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("checks every surviving tip after a local merge or deletion", () => {
  const from = "2026-01-01T00:00:00Z";
  const landedAt = "2026-01-02T00:00:00Z";
  const now = "2026-01-03T00:00:00Z";
  const merged = { sha: "bbbb", inDefault: true };
  const ahead = { sha: "cccc", inDefault: false };
  const branch: BranchGit = {
    exists: false,
    tip: merged.sha,
    forkPoint: "aaaa",
    createdAt: from,
    renamedFrom: null,
    renamedAt: null,
    commits: [{ sha: merged.sha, at: from, parents: ["aaaa"], subject: "Change" }],
    landedAt,
    landedWith: "Merge",
    landingKnown: true,
    remoteTips: [],
    copies: [],
  };
  const changes = (remoteTips: BranchGit["remoteTips"], exists = false, remotesKnown = true) =>
    branchStateOverTime(
      { ...branch, remoteTips, exists },
      { from, now, defaultBranchKnown: true, remotesKnown },
    );
  const states = (...args: Parameters<typeof changes>) =>
    changes(...args).map((change) => change.state);
  assert.deepEqual(states([]), ["open", "merged", "gone"]);
  assert.deepEqual(states([merged]), ["open", "merged"]);
  assert.deepEqual(states([merged, ahead]), ["open", "merged", "open"]);
  assert.deepEqual(states([ahead], true), ["open", "merged", "open"]);
  assert.deepEqual(states([], false, false), ["open"]);
  assert.equal(changes([ahead], true).at(-1)?.timeKnown, false);
  assert.equal(changes([]).at(-1)?.timeKnown, false);
  assert.equal(changes([merged]).at(-1)?.timeKnown, true);
});

it.effect("live mode spends its budget only for its own page, key and threads", () =>
  Effect.gen(function* () {
    const key = "lab-key-0123456789abcdef";
    const token = "mcp-bearer-0123456789abcdef";
    const started = yield* Deferred.make<void>();
    const asked: Array<string> = [];
    const handler = makeLiveHandler({
      port: 4321,
      key: Redacted.make(key),
      token: Redacted.make(token),
      budget: 3,
      page: `<script>${LIVE_SHELL_DATA}</script>`,
      snapshot: { threads: ["private prompt"] },
      prompts: new Map([
        ["echo", "echo prompt"],
        ["held", "held prompt"],
        ["refused", "refused prompt"],
        ["blank", "  "],
      ]),
      route: (text) =>
        Effect.gen(function* () {
          asked.push(text);
          if (text === "echo prompt") {
            return {
              outcome: "send" as const,
              segments: [{ id: "a", title: "a", text: `engine said ${token}` }],
              latencyMs: 1,
            };
          }
          if (text === "refused prompt") {
            return yield* new LiveRouteError({ message: `bad bearer ${token}` });
          }
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }),
    });
    const origin = "http://127.0.0.1:4321";
    const call = (path: string, body: string, headers: Record<string, string> = {}) =>
      handler(
        HttpServerRequest.fromWeb(
          new Request(origin + path, {
            method: path === "/" ? "GET" : "POST",
            headers: {
              host: "127.0.0.1:4321",
              origin,
              authorization: `Bearer ${key}`,
              "content-type": "application/json",
              ...headers,
            },
            ...(path === "/" ? {} : { body }),
          }),
        ),
      ).pipe(
        Effect.flatMap((response) =>
          Effect.promise(async () => {
            const web = HttpServerResponse.toWeb(response);
            return { status: web.status, text: await web.text() };
          }),
        ),
        Effect.tap(({ text }) => Effect.sync(() => assert.notInclude(text, token))),
      );
    const status = (...args: Parameters<typeof call>) =>
      call(...args).pipe(Effect.map((response) => response.status));
    const held = '{"key":"held"}';
    const refusedKey = '{"key":"refused"}';

    // A copy of the shell served elsewhere knows it is not at this origin.
    assert.include((yield* call("/", "")).text, `"origin":"${origin}"`);
    assert.equal(yield* status("/live/route", held, { host: "rebound.example:4321" }), 421);
    assert.equal(yield* status("/live/route", held, { origin: "https://site.example" }), 403);
    assert.equal(yield* status("/live/route", held, { "sec-fetch-site": "cross-site" }), 403);
    const wrong = yield* call("/live/status", "{}", { authorization: "Bearer wrong" });
    assert.deepEqual([wrong.status, wrong.text], [401, '{"error":"token"}']);
    assert.equal(yield* status("/live/status", "{}", { authorization: `Bearer ${token}` }), 401);
    assert.include((yield* call("/live/status", "{}")).text, "private prompt");
    assert.equal(yield* status("/live/route", '{"key":"other"}'), 404);
    assert.equal(yield* status("/live/route", '{"key":"blank"}'), 422);
    assert.include((yield* call("/live/route", '{"key":"echo"}')).text, "engine said [token]");

    const first = yield* Effect.forkChild(call("/live/route", held));
    yield* Deferred.await(started);
    assert.equal(yield* status("/live/route", held), 409);
    const refused = yield* call("/live/route", refusedKey);
    assert.equal(refused.status, 502);
    assert.include(refused.text, "bad bearer [token]");
    assert.equal(yield* status("/live/route", refusedKey), 429);
    // A closed request interrupts its call; the thread is free again, and the budget stays spent.
    yield* Fiber.interrupt(first);
    assert.equal(yield* status("/live/route", held), 429);
    assert.deepEqual(asked, ["echo prompt", "held prompt", "refused prompt"]);
  }),
);
