// oxlint-disable effecttsgo/node-builtin-import -- test exercises Top Git temp repos and spawn mock.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const { spawnCalls } = vi.hoisted(() => ({
  spawnCalls: [] as Array<ReadonlyArray<unknown>>,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      spawnCalls.push(args);
      return actual.spawn(...args);
    },
  };
});
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";
import { git } from "./git.ts";
import { TOP_GIT_HOST } from "./records.ts";
import { topGitPullRequestProvider } from "./topGitProvider.ts";
import { topGitRepoId } from "./topGitRepository.ts";
import {
  evidenceFor,
  makeTopGitGateFixture,
  updateRecord,
  type TopGitGateFixture,
} from "./topGitFixture.ts";
import { writeTopGitRecords } from "./topGitRepository.ts";
import {
  listUserBranches,
  presentTopGitByThread,
  presentTopGitByUpdateId,
  userDiffSource,
} from "./topGitSurface.ts";

function project(workspaceRoot: string): OrchestrationProjectShell {
  return {
    id: "p1" as ProjectId,
    title: "web",
    workspaceRoot,
    repositoryIdentity: {
      canonicalKey: "github.com/acme/web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/web.git",
      },
      provider: SourceControlProviderKind.make("github"),
      displayName: "acme/web",
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

function makeService(input: {
  readonly settings: ServerSettings;
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  readonly providers: ReadonlyArray<PullRequestProviderApi>;
  readonly onProjectRead?: () => void;
}) {
  return Effect.flatMap(
    Layer.build(
      Layer.mergeAll(
        ServerSettingsService.layerTest(input.settings),
        Layer.succeed(
          PullRequestProviderRegistry.PullRequestProviderRegistry,
          PullRequestProviderRegistry.fromProviders(input.providers),
        ),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => Effect.undefined,
          resolveHandle: () => Effect.die("Unexpected provider refinement"),
          get: () => Effect.succeed({} as never),
        }),
        Layer.mock(ProjectService.ProjectService)({
          topologyRevision: Effect.succeed(0),
          listShells: () =>
            Effect.sync(() => {
              input.onProjectRead?.();
              return input.projects;
            }),
          getShell: () =>
            Effect.sync(() => {
              input.onProjectRead?.();
              return Option.none();
            }),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
          resolve: () => Effect.succeed(null),
        }),
        SourceControlRateLimit.layer,
        NodeCrypto.layer,
        PullRequestFilesViewed.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        Layer.effect(PullRequestReadCache.PullRequestReadCache, PullRequestReadCache.make).pipe(
          Layer.provide(KeyValueStore.layerMemory),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
    (context) => Effect.provideContext(PullRequestService.make, context),
  );
}

function settings(path: string, personalView: boolean): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    topGit: { ...DEFAULT_SERVER_SETTINGS.topGit, path, personalView },
  };
}

function publish(fixture: TopGitGateFixture, update: ReturnType<typeof updateRecord>) {
  writeTopGitRecords({ root: fixture.top, requests: fixture.requests, update });
  return topGitRepoId(fixture.top);
}

it.effect("lists one open Top Git entry and no GitHub rows", () =>
  Effect.gen(function* () {
    const registry = PullRequestProviderRegistry.fromProviders([topGitPullRequestProvider]);
    const kind = SourceControlProviderKind.make("top-git");
    const provider = yield* registry.get(kind);
    assert.strictEqual(provider?.kind, "top-git");
    assert.isUndefined(provider?.getRoutingIdentity);

    const fixture = makeTopGitGateFixture();
    let projectReads = 0;
    let githubLists = 0;
    try {
      const repoId = publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          requiredRequestIds: ["REQ-1"],
          evidence: [evidenceFor(fixture, "REQ-1", fixture.c2)],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        onProjectRead: () => {
          projectReads += 1;
        },
        providers: [
          fakePullRequestProvider("github", {
            listChangeRequests: () =>
              Effect.sync(() => {
                githubLists += 1;
                return { items: [], truncated: false, continues: false };
              }),
          }),
        ],
      });
      const listed = yield* service.list({ state: "open", host: TOP_GIT_HOST });
      assert.strictEqual(listed.entries.length, 1);
      assert.strictEqual(listed.entries[0]?.host, TOP_GIT_HOST);
      assert.strictEqual(listed.entries[0]?.repository, "bottom");
      assert.strictEqual(listed.entries[0]?.local?.repoId, repoId);
      assert.strictEqual(listed.entries[0]?.checksState, "pending");
      assert.strictEqual(listed.entries[0]?.url, undefined);
      assert.strictEqual(githubLists, 0);
      assert.strictEqual(projectReads, 0);

      // Detail lookup works both with `local` and when route navigation drops `local`.
      const detailWithoutLocal = yield* service.detail({
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: "bottom",
        number: 7,
      });
      assert.strictEqual(detailWithoutLocal.number, 7);
      assert.strictEqual(detailWithoutLocal.repository, "bottom");

      const ref = {
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: repoId,
        number: 999,
        local: { kind: "top-git" as const, repoId, updateId: "update-1" },
      };
      const detail = yield* service.detail(ref);
      assert.strictEqual(detail.number, 7);
      assert.strictEqual(detail.isDraft, false);
      assert.strictEqual(detail.capabilities.mergeRequiresPassingChecks, true);
      assert.equal(detail.capabilities.actions.includes("merge"), true);
      assert.equal(detail.viewerPermissions.actions.includes("merge"), true);
      assert.notStrictEqual(detail.headSha, fixture.c2);
      const refused = yield* service
        .runAction({ ...ref, action: "merge", expectedHeadSha: detail.headSha })
        .pipe(Effect.flip);
      assert.strictEqual(refused._tag, "PullRequestOperationError");

      const cases = [
        {
          update: updateRecord(fixture, {
            testedSha: fixture.c2,
            evidence: [
              evidenceFor(fixture, "REQ-1", fixture.c1),
              evidenceFor(fixture, "REQ-2", fixture.c2),
            ],
          }),
          checksState: "pending" as const,
        },
        {
          update: updateRecord(fixture, {
            testedSha: fixture.c3,
            evidence: [
              evidenceFor(fixture, "REQ-1", fixture.c3),
              evidenceFor(fixture, "REQ-2", fixture.c3),
            ],
          }),
          checksState: "failing" as const,
        },
        {
          update: updateRecord(fixture, {
            testedSha: fixture.c2,
            evidence: [
              evidenceFor(fixture, "REQ-1", fixture.c2),
              evidenceFor(fixture, "REQ-2", fixture.c2),
            ],
          }),
          checksState: "passing" as const,
        },
      ];
      for (const next of cases) {
        publish(fixture, next.update);
        const again = yield* service.list({ state: "open", host: TOP_GIT_HOST });
        assert.strictEqual(again.entries.length, 1);
        assert.strictEqual(again.entries[0]?.checksState, next.checksState);
      }
      assert.strictEqual(githubLists, 0);
      assert.strictEqual(projectReads, 0);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect("setting off leaves the GitHub list unchanged", () =>
  Effect.gen(function* () {
    const fixture = makeTopGitGateFixture();
    let githubLists = 0;
    try {
      publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [evidenceFor(fixture, "REQ-1", fixture.c2)],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, false),
        projects: [project(fixture.project)],
        providers: [
          fakePullRequestProvider("github", {
            listChangeRequests: () =>
              Effect.sync(() => {
                githubLists += 1;
                return {
                  items: [
                    {
                      number: 4,
                      title: "GitHub",
                      url: "https://github.com/acme/web/pull/4",
                      author: { login: "octocat", name: null, avatarUrl: null },
                      headBranch: "feat",
                      baseBranch: "main",
                      state: "open" as const,
                      isDraft: false,
                      mergeability: "mergeable" as const,
                      additions: 1,
                      deletions: 0,
                      createdAt: "2026-07-01T00:00:00Z",
                      updatedAt: "2026-07-02T00:00:00Z",
                      reviewRequestLogins: [],
                      labels: [],
                    },
                  ],
                  truncated: false,
                  continues: false,
                };
              }),
          }),
        ],
      });
      const listed = yield* service.list({ state: "open" });
      assert.equal(
        listed.entries.some((entry) => entry.host === TOP_GIT_HOST),
        false,
      );
      assert.equal(
        listed.entries.some((entry) => entry.url === "https://github.com/acme/web/pull/4"),
        true,
      );
      const missing = yield* service.list({ state: "open", host: TOP_GIT_HOST }).pipe(Effect.flip);
      assert.strictEqual(missing._tag, "PullRequestUnavailableError");
      assert.strictEqual(githubLists, 1);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect("setting on lists Top Git when origin is GitHub", () =>
  Effect.gen(function* () {
    const fixture = makeTopGitGateFixture();
    let githubLists = 0;
    try {
      publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          requiredRequestIds: ["REQ-1", "REQ-2"],
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        providers: [
          fakePullRequestProvider("github", {
            listChangeRequests: () =>
              Effect.sync(() => {
                githubLists += 1;
                return { items: [], truncated: false, continues: false };
              }),
          }),
        ],
      });
      const listed = yield* service.list({ state: "open", host: TOP_GIT_HOST });
      assert.strictEqual(listed.entries.length, 1);
      assert.strictEqual(listed.entries[0]?.provider, "top-git");
      assert.strictEqual(listed.entries[0]?.checksState, "passing");
      assert.strictEqual(githubLists, 0);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect("reads the Top Git record diff and commits", () =>
  Effect.gen(function* () {
    const fixture = makeTopGitGateFixture();
    try {
      const repoId = publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        providers: [],
      });
      const ref = {
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: repoId,
        number: 7,
        local: { kind: "top-git" as const, repoId, updateId: "update-1" },
      };
      const detail = yield* service.detail(ref);
      const diff = yield* service.diff(ref);
      const activity = yield* service.activity(ref);
      const stack = yield* service.stack(ref);
      const filesViewed = yield* service.filesViewed(ref);
      yield* service.setFilesViewed({
        ...ref,
        files: [{ path: "updates/update-1.json", viewed: true }],
      });
      const breakdown = yield* service.changeBreakdown(ref);
      const comments = yield* service.threadComments({
        ...ref,
        threadId: "thread-1",
        cursor: "0",
      });
      const fingerprint = yield* service.watchFingerprint(ref);
      const fileContents = yield* service.diffFileContents({
        ...ref,
        oldPath: "updates/update-1.json",
        newPath: "updates/update-1.json",
        changeType: "change",
      });
      assert.strictEqual(stack, null);
      assert.deepStrictEqual(filesViewed, { files: [], truncated: false });
      assert.strictEqual(breakdown, null);
      assert.deepStrictEqual(comments, { comments: [], nextCursor: null });
      assert.strictEqual(fingerprint, null);
      assert.equal(fileContents.newContents.includes('"id": "update-1"'), true);
      assert.equal(detail.additions > 0, true);
      assert.equal(detail.changedFiles > 0, true);
      assert.equal(diff.patch.includes("diff --git a/fix-1.txt"), false);
      assert.equal(diff.patch.includes("diff --git a/fix-2.txt"), false);
      assert.equal(diff.patch.includes("updates/update-1.json"), true);
      assert.strictEqual(detail.workspaceRoot, NodePath.resolve(fixture.top));
      assert.equal(
        activity.commits.some((commit) => commit.oid === detail.headSha),
        true,
      );
      const source = userDiffSource({
        personalView: true,
        topGitPath: fixture.top,
        projectCwd: fixture.project,
      });
      assert.strictEqual(source.provider, "top-git");
      assert.strictEqual(source.cwd, NodePath.resolve(fixture.top));
    } finally {
      fixture.dispose();
    }
  }),
);

it("loads the same record by thread id and update id", () => {
  const fixture = makeTopGitGateFixture();
  try {
    publish(
      fixture,
      updateRecord(fixture, {
        testedSha: fixture.c2,
        requiredRequestIds: ["REQ-1"],
        evidence: [evidenceFor(fixture, "REQ-1", fixture.c2)],
      }),
    );
    const stored = settings(fixture.top, true).topGit;
    const byThread = presentTopGitByThread(stored, "thread-req-1");
    const byOtherThread = presentTopGitByThread(stored, "thread-req-2");
    const byUpdate = presentTopGitByUpdateId(stored, "update-1");
    assert.strictEqual(byThread.entry.number, byUpdate.entry.number);
    assert.strictEqual(byOtherThread.entry.number, byUpdate.entry.number);
    assert.strictEqual(byThread.entry.state, byUpdate.entry.state);
    assert.strictEqual(byThread.entry.checksState, "pending");
    assert.strictEqual(byUpdate.entry.checksState, "pending");
    assert.equal(
      byUpdate.detail.checks.some(
        (check) => check.name === "Request: REQ-2" && check.status === "pending",
      ),
      true,
    );

    // Mixed pending (stale SHA) + real failure (content-mismatch) must roll up to failing.
    publish(
      fixture,
      updateRecord(fixture, {
        testedSha: fixture.c3,
        requiredRequestIds: ["REQ-1", "REQ-2"],
        evidence: [
          evidenceFor(fixture, "REQ-1", fixture.c1),
          evidenceFor(fixture, "REQ-2", fixture.c3),
        ],
      }),
    );
    const mixedStatus = presentTopGitByUpdateId(stored, "update-1");
    assert.strictEqual(mixedStatus.entry.checksState, "failing");
    assert.deepStrictEqual(
      mixedStatus.detail.checks.map((check) => [check.name, check.status]),
      [
        ["Request: REQ-1", "pending"],
        ["Request: REQ-2", "failure"],
      ],
    );
  } finally {
    fixture.dispose();
  }
});

it.effect("refuses a blocked merge and writes one approval when checks pass", () =>
  Effect.gen(function* () {
    spawnCalls.length = 0;
    const fixture = makeTopGitGateFixture();
    try {
      const blockedId = publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c3,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c3),
            evidenceFor(fixture, "REQ-2", fixture.c3),
          ],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        providers: [],
      });
      const ref = {
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: blockedId,
        number: 7,
        local: { kind: "top-git" as const, repoId: blockedId, updateId: "update-1" },
      };
      const blocked = yield* service.detail(ref);
      assert.equal(blocked.capabilities.actions.includes("merge"), true);
      const refused = yield* service
        .runAction({ ...ref, action: "merge", expectedHeadSha: blocked.headSha })
        .pipe(Effect.flip);
      assert.strictEqual(refused._tag, "PullRequestOperationError");
      assert.strictEqual(
        (yield* service.list({ state: "open", host: TOP_GIT_HOST })).entries[0]?.checksState,
        "failing",
      );

      publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
      );
      const ready = yield* service.detail(ref);
      // Missing caller identity must fail closed (default isOwner: false).
      const missingActor = yield* service
        .runAction({ ...ref, action: "merge", expectedHeadSha: ready.headSha })
        .pipe(Effect.flip);
      assert.strictEqual(missingActor._tag, "PullRequestOperationError");
      // Executing thread cannot merge its own update.
      const selfMerge = yield* service
        .runAction({
          ...ref,
          action: "merge",
          expectedHeadSha: ready.headSha,
          topGitActor: {
            callerThreadId: "thread-req-1",
            approver: "agent:thread-req-1",
            isOwner: false,
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(selfMerge._tag, "PullRequestOperationError");

      yield* service.runAction({
        ...ref,
        action: "merge",
        expectedHeadSha: ready.headSha,
        topGitActor: { callerThreadId: null, approver: "elias", isOwner: true },
      });
      const merged = yield* service.detail(ref);
      assert.strictEqual(merged.state, "merged");
      assert.equal(
        spawnCalls.some((call: ReadonlyArray<unknown>) =>
          String(call[0]).includes("personal-android-release"),
        ),
        false,
      );
      assert.strictEqual(spawnCalls.length, 0);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect("stores the Bottom Git SHA and marks the update ready for the release planner", () =>
  Effect.gen(function* () {
    spawnCalls.length = 0;
    const fixture = makeTopGitGateFixture();
    try {
      const repoId = publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
      );
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        providers: [],
      });
      const ref = {
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: repoId,
        number: 7,
        local: { kind: "top-git" as const, repoId, updateId: "update-1" },
      };
      const ready = yield* service.detail(ref);
      yield* service.runAction({
        ...ref,
        action: "merge",
        expectedHeadSha: ready.headSha,
        topGitActor: { callerThreadId: null, approver: "elias", isOwner: true },
      });
      const stored = presentTopGitByUpdateId(settings(fixture.top, true).topGit, "update-1");
      assert.strictEqual(stored.update.approval?.readyForReleasePlanner, true);
      assert.strictEqual(stored.update.approval?.testedSha, fixture.c2);
      assert.notStrictEqual(stored.update.approval?.testedSha, stored.detail.headSha);
      const source = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "topGitSurface.ts"),
        "utf8",
      );
      assert.match(
        source,
        /scripts\/personal-android-release\.ts is the next step and is not called here/,
      );
      assert.equal(source.includes("--approval"), false);
      assert.equal(source.includes("--ledger"), false);
      assert.strictEqual(spawnCalls.length, 0);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect("personal view returns only Top Git while the agent resolver stays on GitHub", () =>
  Effect.gen(function* () {
    const fixture = makeTopGitGateFixture();
    let projectReads = 0;
    let githubLists = 0;
    try {
      NodeFS.writeFileSync(NodePath.join(fixture.project, "only.txt"), "only\n");
      git(fixture.project, ["checkout", "-b", "only-in-project"]);
      git(fixture.project, ["add", "-A"]);
      git(fixture.project, [
        "-c",
        "user.name=Top Git",
        "-c",
        "user.email=top-git@localhost",
        "commit",
        "-qm",
        "only",
      ]);
      git(fixture.project, ["remote", "add", "origin", "https://github.com/acme/web.git"]);
      git(fixture.project, ["remote", "add", "upstream", "https://github.com/acme/fork.git"]);
      const repoId = publish(
        fixture,
        updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
      );
      git(fixture.top, ["checkout", "-b", "records"]);
      const service = yield* makeService({
        settings: settings(fixture.top, true),
        projects: [project(fixture.project)],
        onProjectRead: () => {
          projectReads += 1;
        },
        providers: [
          fakePullRequestProvider("github", {
            listChangeRequests: () =>
              Effect.sync(() => {
                githubLists += 1;
                return { items: [], truncated: false, continues: false };
              }),
          }),
        ],
      });
      const listed = yield* service.list({ state: "open", host: TOP_GIT_HOST });
      assert.equal(
        listed.entries.every((entry) => entry.provider === "top-git"),
        true,
      );
      assert.strictEqual(listed.entries.length, 1);
      const ref = {
        projectId: ProjectId.make("top-git"),
        host: TOP_GIT_HOST,
        repository: repoId,
        number: 7,
        local: { kind: "top-git" as const, repoId, updateId: "update-1" },
      };
      yield* service.listStats({ refs: [ref] });
      yield* service.filterOptions({ kind: "labels", host: TOP_GIT_HOST });
      const routing = yield* service.routingIdentity({ host: TOP_GIT_HOST }).pipe(Effect.flip);
      assert.strictEqual(routing._tag, "PullRequestUnavailableError");
      const diff = yield* service.diff(ref);
      assert.equal(diff.patch.includes("diff --git a/fix-1.txt"), false);
      const branches = listUserBranches({
        personalView: true,
        topGitPath: fixture.top,
        projectCwd: fixture.project,
      });
      assert.equal(
        branches.every((branch) => branch.provider === "top-git"),
        true,
      );
      assert.equal(
        branches.some((branch) => branch.name === "only-in-project"),
        false,
      );
      assert.equal(
        branches.some((branch) => branch.name === "records"),
        true,
      );
      const source = userDiffSource({
        personalView: true,
        topGitPath: fixture.top,
        projectCwd: fixture.project,
      });
      assert.strictEqual(source.provider, "top-git");
      assert.strictEqual(source.cwd, NodePath.resolve(fixture.top));
      const resolved = SourceControlProviderRegistry.selectProviderContext([
        { name: "origin", url: "https://github.com/acme/web.git" },
        { name: "upstream", url: "https://github.com/acme/fork.git" },
      ]);
      assert.strictEqual(resolved?.provider.kind, "github");
      assert.equal(git(fixture.project, ["remote", "-v"]).includes("top-git"), false);
      assert.strictEqual(githubLists, 0);
      assert.strictEqual(projectReads, 0);
    } finally {
      fixture.dispose();
    }
  }),
);

it.effect(
  "scopes diff stats, patches, and commits per PR and supports close/reopen without expectedHeadSha",
  () =>
    Effect.gen(function* () {
      const fixture = makeTopGitGateFixture();
      try {
        const repoId = topGitRepoId(fixture.top);
        writeTopGitRecords({
          root: fixture.top,
          requests: [fixture.requests[0]!],
          update: updateRecord(fixture, {
            id: "update-1",
            number: 1,
            title: "First PR",
            projectLabel: "t3code",
            approvalKind: "product-decision",
            testedSha: fixture.c2,
            linkedRequestIds: ["REQ-1"],
            requiredRequestIds: ["REQ-1"],
            evidence: [],
          }),
          message: "Add update-1",
        });
        writeTopGitRecords({
          root: fixture.top,
          requests: [fixture.requests[1]!],
          update: updateRecord(fixture, {
            id: "update-2",
            number: 2,
            title: "Second PR",
            projectLabel: "mobile-nav",
            approvalKind: "technical",
            testedSha: fixture.c2,
            linkedRequestIds: ["REQ-2"],
            requiredRequestIds: ["REQ-2"],
            evidence: [{ requestId: "REQ-2", sha: fixture.c2, result: "fail" }],
          }),
          message: "Add update-2",
        });
        const service = yield* makeService({
          settings: settings(fixture.top, true),
          projects: [project(fixture.project)],
          providers: [],
        });
        const listed = yield* service.list({ state: "open", host: TOP_GIT_HOST });
        assert.strictEqual(listed.entries.length, 2);
        const first = listed.entries.find((e) => e.number === 1)!;
        const second = listed.entries.find((e) => e.number === 2)!;
        assert.strictEqual(first.repository, "t3code");
        assert.strictEqual(second.repository, "mobile-nav");
        assert.strictEqual(first.checksState, "pending");
        assert.strictEqual(second.checksState, "failing");
        assert.strictEqual(first.labels[0]?.name, "Product decision");
        assert.strictEqual(second.labels[0]?.name, "Technical");
        assert.notStrictEqual(first.additions, second.additions);

        const firstRef = {
          projectId: ProjectId.make("top-git"),
          host: TOP_GIT_HOST,
          repository: "t3code",
          number: 1,
        };
        const firstDiff = yield* service.diff(firstRef);
        assert.equal(firstDiff.patch.includes("updates/update-1.json"), true);
        assert.equal(firstDiff.patch.includes("updates/update-2.json"), false);

        const firstActivity = yield* service.activity(firstRef);
        assert.equal(
          firstActivity.commits.some((c) => c.messageHeadline === "Add update-1"),
          true,
        );
        assert.equal(
          firstActivity.commits.some((c) => c.messageHeadline === "Add update-2"),
          false,
        );

        yield* service.runAction({ ...firstRef, action: "close" });
        assert.strictEqual((yield* service.detail(firstRef)).state, "closed");
        yield* service.runAction({ ...firstRef, action: "reopen" });
        assert.strictEqual((yield* service.detail(firstRef)).state, "open");
        assert.strictEqual(first.local?.repoId, repoId);
      } finally {
        fixture.dispose();
      }
    }),
);
