import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beadSettledState } from "@t3tools/contracts/beads";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as BeadBranches from "../persistence/BeadBranches.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadBranchStatus from "./BeadBranchStatus.ts";
import * as BeadsBranchMerge from "./BeadsBranchMerge.ts";
import * as BeadsService from "./BeadsService.ts";

const projectId = ProjectId.make("project:bead-branches");
const threadId = ThreadId.make("thread:bead-branches");

const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bead-branches-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerOver = <E, R>(git: Layer.Layer<GitVcsDriver.GitVcsDriver | R, E>) =>
  BeadBranchStatus.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(BeadBranches.layer, ProjectStore.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(git),
  );

const layer = layerOver(gitLayer);

// `git remote` fails, as it does on a broken remote configuration.
const layerRemotesUnlisted = layerOver(
  Layer.effect(
    GitVcsDriver.GitVcsDriver,
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      return GitVcsDriver.GitVcsDriver.of({
        ...driver,
        execute: (input) =>
          driver.execute(
            input.args.length === 1 && input.args[0] === "remote"
              ? { ...input, args: ["remote", "--no-such-option"] }
              : input,
          ),
      });
    }),
  ).pipe(Layer.provideMerge(gitLayer)),
);

/** A repository on `main` whose project record points at it, and the service over both. */
const repository = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bead-branches-" });
  const git = (...args: ReadonlyArray<string>) =>
    driver.execute({ operation: "BeadBranchStatus.test", cwd: root, args });
  yield* git("init", "-q", "-b", "main");
  yield* git("config", "user.email", "test@test.com");
  yield* git("config", "user.name", "Test");
  yield* git("commit", "-q", "--allow-empty", "-m", "start");
  const commitOn = (branch: string, file: string) =>
    Effect.gen(function* () {
      yield* git("checkout", "-q", branch);
      yield* fileSystem.writeFileString(path.join(root, file), `${file}\n`);
      yield* git("add", file);
      yield* git("commit", "-q", "-m", file);
      yield* git("checkout", "-q", "main");
    });
  const at = "2026-12-13T00:00:00.000Z";
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: at,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    sequence: 1,
    eventId: EventId.make("event:bead-branches-project"),
    type: "project.created",
    payload: {
      projectId,
      title: "Bead branches",
      workspaceRoot: root,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
  const tipOf = (branch: string) =>
    git("rev-parse", branch).pipe(Effect.map((result) => result.stdout.trim()));
  const status = yield* BeadBranchStatus.BeadBranchStatus;
  const link = (beadId: string, branch: string) =>
    status.link({ projectId, beadId, branch, threadId, cwd: null });
  const states = status
    .forProject(projectId)
    .pipe(
      Effect.map((links) => Object.fromEntries(links.map((link) => [link.branch, link.state]))),
    );
  return { git, commitOn, tipOf, status, link, states };
});

// Links are made at this time; pull requests are merged before or after it.
const linkTime = Date.parse("2026-12-14T12:00:00.000Z");

const seedMergedPullRequests = (
  pullRequests: ReadonlyArray<{
    readonly headBranch: string;
    readonly baseBranch?: string;
    readonly headSha?: string;
    readonly mergedAt: string;
  }>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      pullRequests: pullRequests.map(({ baseBranch = "main", ...snapshot }) => ({
        snapshot: { state: "merged", baseBranch, ...snapshot },
      })),
    });
    // A deleted thread still records its merges.
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, deleted_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, 'Merged', 'codex', 'full-access', 'default',
        '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z', '2026-12-14T00:00:00.000Z',
        ${payload}
      )
    `;
  });

// Each test gets its own database and repository.
it.effect("tells merged, open, gone and abandoned branches apart from Git", () =>
  Effect.gen(function* () {
    const { git, commitOn, status, link, states } = yield* repository;
    const fileSystem = yield* FileSystem.FileSystem;
    const origin = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bead-origin-" });
    yield* git("init", "-q", "--bare", origin);
    yield* git("remote", "add", "origin", origin);
    for (const branch of ["merged", "tidied", "fresh", "deleted", "dropped", "pushed"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
    }
    // Claimed after its work was done, then merged with no further commit.
    yield* git("branch", "late");
    yield* commitOn("late", "late.txt");
    yield* link("app-late", "late");
    yield* commitOn("merged", "merged.txt");
    yield* git("merge", "-q", "--no-ff", "-m", "merge", "merged");
    yield* git("merge", "-q", "--no-ff", "-m", "merge late", "late");
    // Merged and deleted before anyone looked.
    yield* commitOn("tidied", "tidied.txt");
    yield* git("merge", "-q", "--no-ff", "-m", "merge tidied", "tidied");
    yield* git("branch", "-D", "deleted", "tidied");
    yield* commitOn("pushed", "pushed.txt");
    yield* git("push", "-q", "origin", "main", "pushed");
    yield* git("branch", "-D", "pushed");
    // Deleted here and from the primary remote, but still on another one.
    const upstream = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bead-upstream-" });
    yield* git("init", "-q", "--bare", upstream);
    yield* git("remote", "add", "upstream", upstream);
    yield* git("branch", "mirrored");
    yield* link("app-mirrored", "mirrored");
    yield* commitOn("mirrored", "mirrored.txt");
    yield* git("push", "-q", "upstream", "mirrored");
    yield* git("branch", "-D", "mirrored");
    yield* commitOn("dropped", "dropped.txt");
    yield* status.branchAction({
      projectId,
      issueId: "app-dropped",
      branch: "dropped",
      action: "abandon",
      reason: "Superseded",
    });

    // "fresh" has no commit of its own, so the default branch reaching it means nothing; "pushed"
    // lives on only at the remote, unmerged.
    assert.deepStrictEqual(yield* states, {
      merged: "merged",
      tidied: "merged",
      fresh: "open",
      deleted: "gone",
      dropped: "abandoned",
      pushed: "open",
      late: "merged",
      mirrored: "open",
    });

    yield* status.branchAction({
      projectId,
      issueId: "app-dropped",
      branch: "dropped",
      action: "restore",
    });
    assert.strictEqual((yield* states).dropped, "open");
  }).pipe(Effect.provide(layer)),
);

it.effect("a merge closes a bead once, only for work of its own and only once chosen", () => {
  const closed: Array<string> = [];
  let status = "blocked";
  const beads = {
    canServe: () => Effect.succeed(true),
    request: (_project: ProjectId, request: BeadsService.BeadsHttpRequest) => {
      if (request.method === "POST") closed.push(request.path);
      const id = /id="([^"]+)"/.exec(String(request.query?.q))?.[1] ?? "";
      return Effect.succeed({ items: [{ id, title: id, status, priority: 2 }] });
    },
  } as unknown as BeadsService.BeadsService["Service"];
  return Effect.gen(function* () {
    const { git, commitOn, link, states } = yield* repository;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { sweep } = yield* BeadsBranchMerge.BeadsBranchMerge;
    const merge = (branch: string) =>
      Effect.gen(function* () {
        yield* commitOn(branch, `${branch}.txt`);
        yield* git("merge", "-q", "--no-ff", "-m", `merge ${branch}`, branch);
      });
    const claim = (branch: string) =>
      git("branch", branch).pipe(Effect.andThen(link(`app-${branch}`, branch)));
    yield* claim("before");
    yield* TestClock.adjust("1 minute");
    yield* settings.updateSettings({ beads: { onBranchMerged: "close" } });
    yield* merge("before");
    yield* claim("after");
    yield* claim("moved");
    yield* merge("after");
    // No commit of its own: it was only brought up to date, so its work has not begun.
    yield* git("branch", "-f", "moved", "main");
    yield* sweep();
    assert.deepStrictEqual(closed, []);
    status = "open";
    yield* sweep();
    yield* sweep();
    assert.deepStrictEqual(yield* states, { before: "merged", after: "merged", moved: "merged" });
    assert.deepStrictEqual(closed, ["/issues/app-after:close"]);
  }).pipe(
    Effect.provide(
      BeadsBranchMerge.layer.pipe(
        Layer.provide(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))),
        Layer.provide(Layer.succeed(BeadsService.BeadsService, beads)),
        Layer.provideMerge(ServerSettings.layerTest({ beads: { enabled: true } })),
        Layer.provideMerge(layer),
      ),
    ),
  );
});

it.effect("counts a merged pull request only for the commit it merged, since the link", () =>
  Effect.gen(function* () {
    const { git, commitOn, tipOf, link, states } = yield* repository;
    const squash = (branch: string) =>
      Effect.gen(function* () {
        yield* git("merge", "-q", "--squash", branch);
        yield* git("commit", "-q", "-m", `squash ${branch}`);
      });
    // Merged under this name before anyone claimed it here.
    yield* git("branch", "reused");
    yield* commitOn("reused", "reused.txt");
    yield* squash("reused");
    yield* TestClock.setTime(linkTime);
    for (const branch of ["squashed", "moved", "gone"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
      yield* commitOn(branch, `${branch}.txt`);
      yield* squash(branch);
    }
    yield* link("app-reused", "reused");
    const after = "2026-12-14T13:00:00Z";
    yield* seedMergedPullRequests([
      { headBranch: "squashed", headSha: yield* tipOf("squashed"), mergedAt: after },
      { headBranch: "moved", headSha: yield* tipOf("moved"), mergedAt: after },
      // A snapshot without a head counts only once the branch is gone.
      { headBranch: "gone", mergedAt: after },
      { headBranch: "reused", headSha: yield* tipOf("reused"), mergedAt: "2026-12-01T00:00:00Z" },
    ]);
    yield* commitOn("moved", "after.txt");
    assert.deepStrictEqual(yield* states, {
      squashed: "merged",
      moved: "open",
      gone: "open",
      reused: "open",
    });

    yield* git("branch", "-D", "gone");
    assert.strictEqual((yield* states).gone, "merged");
  }).pipe(Effect.provide(layer)),
);

it.effect("counts a branch merged only when its local and remote tips both are", () =>
  Effect.gen(function* () {
    const { git, commitOn, tipOf, link, states } = yield* repository;
    const fileSystem = yield* FileSystem.FileSystem;
    const origin = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bead-origin-" });
    yield* git("init", "-q", "--bare", origin);
    yield* git("remote", "add", "origin", origin);
    const upstream = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bead-upstream-" });
    yield* git("init", "-q", "--bare", upstream);
    yield* git("remote", "add", "upstream", upstream);
    yield* TestClock.setTime(linkTime);
    // Pushed before any work: the remote tip stays at the fork point.
    for (const branch of ["stale", "idle"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
      yield* git("push", "-q", "origin", branch);
    }
    yield* commitOn("stale", "stale.txt");
    yield* git("merge", "-q", "--no-ff", "-m", "merge stale", "stale");
    for (const branch of ["shipped", "ahead", "updated", "elsewhere", "forked", "survivor"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
      yield* commitOn(branch, `${branch}.txt`);
    }
    // Merged on the host, then deleted here.
    yield* git("push", "-q", "origin", "shipped");
    yield* git("merge", "-q", "--no-ff", "-m", "merge shipped", "shipped");
    yield* git("branch", "-D", "shipped");
    // Merged here, while the remote branch has moved on.
    const merged = yield* tipOf("ahead");
    yield* git("merge", "-q", "--no-ff", "-m", "merge ahead", "ahead");
    yield* commitOn("ahead", "ahead-more.txt");
    yield* git("push", "-q", "origin", "ahead");
    yield* git("branch", "-f", "ahead", merged);
    // Merged here, while another remote holds a later commit.
    const forked = yield* tipOf("forked");
    yield* git("merge", "-q", "--no-ff", "-m", "merge forked", "forked");
    yield* commitOn("forked", "forked-more.txt");
    yield* git("push", "-q", "upstream", "forked");
    yield* git("branch", "-f", "forked", forked);
    // Its pull request merged; deleted here and from origin, but another remote holds a later
    // commit.
    const survivor = yield* tipOf("survivor");
    yield* git("merge", "-q", "--squash", "survivor");
    yield* git("commit", "-q", "-m", "squash survivor");
    yield* commitOn("survivor", "survivor-more.txt");
    yield* git("push", "-q", "upstream", "survivor");
    yield* git("branch", "-D", "survivor");
    // Claimed here, but the work was pushed from another clone, merged, and deleted on the host.
    yield* git("branch", "carried");
    yield* link("app-carried", "carried");
    yield* git("branch", "carried-elsewhere");
    yield* commitOn("carried-elsewhere", "carried.txt");
    const carried = yield* tipOf("carried-elsewhere");
    yield* git("push", "-q", "origin", "carried-elsewhere:carried");
    yield* git("merge", "-q", "--squash", "carried-elsewhere");
    yield* git("commit", "-q", "-m", "squash carried");
    yield* git("push", "-q", "origin", "--delete", "carried");
    yield* git("branch", "-D", "carried-elsewhere");
    // The host's "Update branch" merged main into the remote branch, and the pull request
    // squashed that head.
    const local = yield* tipOf("updated");
    yield* git("push", "-q", "origin", "updated");
    yield* commitOn("main", "main-more.txt");
    yield* git("checkout", "-q", "updated");
    yield* git("merge", "-q", "--no-ff", "-m", "update branch", "main");
    yield* git("push", "-q", "origin", "updated");
    const updated = yield* tipOf("updated");
    yield* git("checkout", "-q", "main");
    yield* git("branch", "-f", "updated", local);
    for (const branch of ["updated", "elsewhere"]) {
      yield* git("merge", "-q", "--squash", branch);
      yield* git("commit", "-q", "-m", `squash ${branch}`);
    }
    const after = "2026-12-14T13:00:00Z";
    yield* seedMergedPullRequests([
      { headBranch: "updated", headSha: updated, mergedAt: after },
      { headBranch: "survivor", headSha: survivor, mergedAt: after },
      { headBranch: "carried", headSha: carried, mergedAt: after },
      // Merged, but not into the default branch.
      {
        headBranch: "elsewhere",
        baseBranch: "release",
        headSha: yield* tipOf("elsewhere"),
        mergedAt: after,
      },
    ]);
    // A thread whose stored payload is not JSON does not fail the read.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, deleted_at, payload_json
      ) VALUES (
        'thread:malformed', ${projectId}, 'Malformed', 'codex', 'full-access', 'default',
        '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z', NULL, '{"pullRequests":['
      )
    `;

    assert.deepStrictEqual(yield* states, {
      stale: "merged",
      idle: "open",
      shipped: "merged",
      ahead: "open",
      updated: "merged",
      elsewhere: "open",
      forked: "open",
      survivor: "open",
      carried: "merged",
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("reads every branch open when the remotes cannot be listed", () =>
  Effect.gen(function* () {
    const { git, commitOn, link, states } = yield* repository;
    for (const branch of ["merged", "deleted"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
    }
    yield* commitOn("merged", "merged.txt");
    yield* git("merge", "-q", "--no-ff", "-m", "merge", "merged");
    yield* git("branch", "-D", "deleted");
    assert.deepStrictEqual(yield* states, { merged: "open", deleted: "open" });
  }).pipe(Effect.provide(layerRemotesUnlisted)),
);

it.effect("links no default, placeholder or unrelated branch, and keeps an abandon", () =>
  Effect.gen(function* () {
    const { git, status, link } = yield* repository;
    const repo = yield* BeadBranches.BeadBranchesRepository;
    yield* link("app-main", "main");
    yield* git("branch", "t3/0a1b2c3d");
    yield* link("app-placeholder", "t3/0a1b2c3d");
    // An orphan branch shares no history with main, so it has no fork point.
    yield* git("checkout", "-q", "--orphan", "orphan");
    yield* git("commit", "-q", "--allow-empty", "-m", "orphan");
    yield* git("checkout", "-q", "main");
    const unrelated = yield* Effect.flip(link("app-orphan", "orphan"));
    assert.include(unrelated.message, "orphan");
    assert.deepStrictEqual(yield* repo.list(projectId), []);

    yield* git("branch", "work");
    yield* link("app-a1", "work");
    yield* status.branchAction({
      projectId,
      issueId: "app-a1",
      branch: "work",
      action: "abandon",
      reason: "Not needed",
    });
    yield* link("app-a1", "work");
    const [row] = yield* repo.list(projectId);
    assert.strictEqual(row?.abandonReason, "Not needed");

    const missing = yield* Effect.flip(
      status.branchAction({ projectId, issueId: "app-zz", branch: "work", action: "restore" }),
    );
    assert.include(missing.message, "not linked");
    const elsewhere = yield* Effect.flip(
      status.branchAction({
        projectId: ProjectId.make("project:gone"),
        issueId: "app-a1",
        branch: "work",
        action: "restore",
      }),
    );
    assert.include(elsewhere.message, "not on this server");
  }).pipe(Effect.provide(layer)),
);

it("settles a bead once no branch is open, and is done only when also closed", () => {
  const open = { state: "open" } as const;
  const merged = { state: "merged" } as const;
  const gone = { state: "gone" } as const;
  const abandoned = { state: "abandoned" } as const;
  assert.deepStrictEqual(beadSettledState("closed", []), { settled: true, done: true });
  assert.deepStrictEqual(beadSettledState("closed", [merged, gone, abandoned]), {
    settled: true,
    done: true,
  });
  assert.deepStrictEqual(beadSettledState("closed", [merged, open]), {
    settled: false,
    done: false,
  });
  assert.deepStrictEqual(beadSettledState("in_progress", [merged]), {
    settled: true,
    done: false,
  });
});
