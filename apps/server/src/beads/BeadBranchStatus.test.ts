import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { beadSettledState, EventId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as BeadBranches from "../persistence/BeadBranches.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as BeadBranchStatus from "./BeadBranchStatus.ts";

const projectId = ProjectId.make("project:bead-branches");
const threadId = ThreadId.make("thread:bead-branches");

const layer = BeadBranchStatus.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(BeadBranches.layer, ProjectStore.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(
    GitVcsDriver.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bead-branches-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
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
  const status = yield* BeadBranchStatus.BeadBranchStatus;
  const link = (beadId: string, branch: string) =>
    status.link({ projectId, beadId, branch, threadId, cwd: null });
  const states = status
    .forProject(projectId)
    .pipe(
      Effect.map((links) => Object.fromEntries(links.map((link) => [link.branch, link.state]))),
    );
  return { git, commitOn, status, link, states };
});

const seedMergedPullRequest = (headBranch: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      pullRequests: [{ snapshot: { state: "merged", headBranch, baseBranch: "main" } }],
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, 'Squash', 'codex', 'full-access', 'default',
        '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z', ${payload}
      )
    `;
  });

// Each test gets its own database and repository.
it.effect("tells merged, open, gone and abandoned branches apart from Git", () =>
  Effect.gen(function* () {
    const { git, commitOn, status, link, states } = yield* repository;
    for (const branch of ["merged", "fresh", "deleted", "dropped"]) {
      yield* git("branch", branch);
      yield* link(`app-${branch}`, branch);
    }
    yield* commitOn("merged", "merged.txt");
    yield* git("merge", "-q", "--no-ff", "-m", "merge", "merged");
    yield* git("branch", "-D", "deleted");
    yield* commitOn("dropped", "dropped.txt");
    yield* status.branchAction({
      projectId,
      issueId: "app-dropped",
      branch: "dropped",
      action: "abandon",
      reason: "Superseded",
    });

    // "fresh" has no commit of its own, so the default branch reaching it means nothing.
    assert.deepStrictEqual(yield* states, {
      merged: "merged",
      fresh: "open",
      deleted: "gone",
      dropped: "abandoned",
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

it.effect("counts a squash-merged pull request until the branch moves on", () =>
  Effect.gen(function* () {
    const { git, commitOn, link, states } = yield* repository;
    yield* git("branch", "squashed");
    yield* link("app-squash", "squashed");
    yield* commitOn("squashed", "squashed.txt");
    yield* git("merge", "-q", "--squash", "squashed");
    yield* git("commit", "-q", "-m", "squash");
    assert.strictEqual((yield* states).squashed, "open");

    yield* seedMergedPullRequest("squashed");
    assert.strictEqual((yield* states).squashed, "merged");

    yield* commitOn("squashed", "after.txt");
    assert.strictEqual((yield* states).squashed, "open");
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps an abandon across a second claim, and refuses an unknown link", () =>
  Effect.gen(function* () {
    const { git, status, link } = yield* repository;
    const repo = yield* BeadBranches.BeadBranchesRepository;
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
