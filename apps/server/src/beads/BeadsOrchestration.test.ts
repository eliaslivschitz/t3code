import { expect, it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BeadsError } from "@t3tools/contracts/beads";
import type {
  DecisionEngineDecideInput,
  DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import type { MagicComposerRotationEntry } from "@t3tools/contracts/magicComposer";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { isStrongMagicComposerModel, magicComposerModelTier } from "@t3tools/shared/magicComposer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { buildExecOptions, pickStrongVerifierSelection } from "../magicComposer/routing.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as BeadsOrchestration from "./BeadsOrchestration.ts";
import type * as BeadsService from "./BeadsService.ts";

const projectId = ProjectId.make("project:unify");
const codexInstance = ProviderInstanceId.make("codex");
const claudeInstance = ProviderInstanceId.make("claudeAgent");

const testProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: codexInstance,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [
      { slug: "gpt-5-mini", name: "GPT-5 Mini" },
      { slug: "gpt-5-pro", name: "GPT-5 Pro" },
    ],
  } as unknown as ServerProvider,
  {
    instanceId: claudeInstance,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6" }],
  } as unknown as ServerProvider,
];

const rotation: ReadonlyArray<MagicComposerRotationEntry> = [
  {
    instanceId: codexInstance,
    model: "gpt-5-mini",
    note: "Fast fixes",
    effort: null,
    tier: "light",
  },
  {
    instanceId: codexInstance,
    model: "gpt-5-pro",
    note: "Deep work",
    effort: null,
    tier: "strong",
  },
  {
    instanceId: claudeInstance,
    model: "claude-opus-4-6",
    note: "Complex architecture",
    effort: null,
    tier: "strong",
  },
];

const FIXED_NOW = 1_700_000_000_000;

it("classifies model tiers and picks an available strong verifier preferring a distinct model", () => {
  expect(magicComposerModelTier(rotation, { instanceId: codexInstance, model: "gpt-5-mini" })).toBe(
    "light",
  );
  expect(
    isStrongMagicComposerModel(rotation, { instanceId: codexInstance, model: "gpt-5-mini" }),
  ).toBe(false);
  expect(
    isStrongMagicComposerModel(rotation, { instanceId: codexInstance, model: "gpt-5-pro" }),
  ).toBe(true);
  expect(magicComposerModelTier(rotation, { instanceId: codexInstance, model: "unlisted" })).toBe(
    "standard",
  );

  const verifier = pickStrongVerifierSelection({
    rotation,
    providers: testProviders,
    allowedEfforts: ["medium", "high"],
    now: FIXED_NOW,
    sourceModel: { instanceId: codexInstance, model: "gpt-5-mini" },
  });
  expect(verifier).toEqual({ instanceId: codexInstance, model: "gpt-5-pro" });

  const distinct = pickStrongVerifierSelection({
    rotation,
    providers: testProviders,
    allowedEfforts: ["medium", "high"],
    now: FIXED_NOW,
    sourceModel: { instanceId: codexInstance, model: "gpt-5-pro" },
  });
  expect(distinct).toEqual({ instanceId: claudeInstance, model: "claude-opus-4-6" });
});

it.effect(
  "reconcileThreadBead matches an existing Bead, detects duplicate active work, and stays idempotent",
  () =>
    Effect.gen(function* () {
      const activeSiblingId = ThreadId.make("thread:sibling-active");
      const newThreadId = ThreadId.make("thread:new-entry");
      const thirdThreadId = ThreadId.make("thread:claim-existing");
      const requests: Array<BeadsService.BeadsHttpRequest> = [];
      const decides: Array<DecisionEngineDecideInput> = [];

      let issues: Array<Record<string, unknown>> = [
        {
          id: "bd-101",
          title: "Unify Magic Composer and Beads",
          status: "in_progress",
          priority: 1,
          issue_type: "task",
          assignee: `t3:${activeSiblingId}`,
          description: "Wire hooks and Beads",
          metadata: { t3_thread: activeSiblingId },
        },
        {
          id: "bd-102",
          title: "Refactor notifications badge",
          status: "open",
          priority: 2,
          issue_type: "task",
          assignee: null,
          description: "Clean up mobile badge",
          metadata: {},
        },
      ];

      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          requests.push(request);
          if (request.method === "GET" && request.path === "/issues") {
            const meta = request.query?.metadata_field;
            const assignee = request.query?.assignee;
            const filtered = issues.filter((issue) => {
              if (typeof assignee === "string") return issue.assignee === assignee;
              if (Array.isArray(meta) && meta.length > 0) {
                const record = (issue.metadata ?? {}) as Record<string, unknown>;
                return meta.every((pair) => {
                  const [k, v] = pair.split("=");
                  return k !== undefined && record[k] === v;
                });
              }
              return true;
            });
            return Effect.succeed({ has_more: false, items: filtered });
          }
          if (request.method === "POST" && request.path.endsWith(":claim")) {
            const id = request.path.slice("/issues/".length, -":claim".length);
            const actor = (request.body as { actor?: string } | undefined)?.actor ?? null;
            issues = issues.map((issue) =>
              issue.id === id ? { ...issue, assignee: actor, status: "in_progress" } : issue,
            );
            return Effect.succeed({ id });
          }
          return Effect.succeed({});
        },
        createMagicComposerTask: () =>
          Effect.succeed({ status: "created" as const, issueId: "bd-new" }),
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };

      const shells = new Map([
        [
          activeSiblingId,
          {
            ...liveThreadShell(activeSiblingId, { activeRunId: null }),
            title: "Active unification work",
          },
        ],
      ]);
      const threads = {
        getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      };

      // 1. Matching a Bead owned by another active thread reports "duplicate" without stealing claim.
      const dup = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: (input) => {
            decides.push(input);
            return Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                match: {
                  type: "choice",
                  choice: "b0",
                  confidence: 0.92,
                  probabilities: { b0: 0.92 },
                },
              },
            } satisfies DecisionEngineDecideResult);
          },
        },
        threads,
        settings,
        projectId,
        threadId: newThreadId,
        messageId: MessageId.make("msg:dup"),
        title: "Unify Magic Composer",
        text: "Let's unify Magic Composer and Beads",
      });
      expect(dup).toEqual({
        status: "duplicate",
        issueId: "bd-101",
        issueTitle: "Unify Magic Composer and Beads",
        activeThreadId: activeSiblingId,
        activeThreadTitle: "Active unification work",
      });
      expect(requests.some((r) => r.path.endsWith(":claim"))).toBe(false);

      // 2. Matching an unassigned Bead claims it instead of creating a duplicate.
      const linked = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: (input) => {
            decides.push(input);
            return Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                match: {
                  type: "choice",
                  choice: "b1",
                  confidence: 0.9,
                  probabilities: { b1: 0.9 },
                },
              },
            } satisfies DecisionEngineDecideResult);
          },
        },
        threads,
        settings,
        projectId,
        threadId: thirdThreadId,
        messageId: MessageId.make("msg:claim"),
        title: "Refactor notifications badge",
        text: "Clean up mobile badge",
      });
      expect(linked).toEqual({
        status: "linked",
        issueId: "bd-102",
        issueTitle: "Refactor notifications badge",
      });

      // 3. Re-running for the same thread (e.g. thread_opened after Magic Composer delivery) is a fast no-op.
      const decideCountBefore = decides.length;
      const again = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: (input) => {
            decides.push(input);
            return Effect.die("should not call decision engine twice");
          },
        },
        threads,
        settings,
        projectId,
        threadId: thirdThreadId,
        messageId: MessageId.make("msg:claim"),
        title: "Refactor notifications badge",
        text: "Clean up mobile badge",
      });
      expect(again).toEqual({ status: "already-linked", issueId: "bd-102" });
      expect(decides.length).toBe(decideCountBefore);
    }),
);

it.effect(
  "chainUnblockedBeadsAfterMerge launches what a merged Bead unblocked once and closes nothing itself",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sourceThreadId = ThreadId.make("thread:merged-pr");
      const sourceThread = {
        ...liveThreadShell(sourceThreadId, { activeRunId: null }),
        status: "completed" as const,
        projectId,
        title: "Ship step 1",
      };
      const launchedCalls: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const claimedIds: string[] = [];

      const closeCalls: string[] = [];
      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          if (request.path.endsWith(":close")) closeCalls.push(request.path);
          if (request.method === "GET" && request.path === "/issues/bd-step-1") {
            return Effect.succeed({
              id: "bd-step-1",
              dependents: [{ id: "bd-step-2", dependency_type: "blocks" }],
            });
          }
          if (request.method === "GET" && request.path === "/ready") {
            return Effect.succeed({
              has_more: false,
              items: [
                {
                  id: "bd-step-2",
                  title: "Step 2 follow-up",
                  description: "Runs automatically once Step 1 merges",
                  status: "open",
                  assignee: null,
                  labels: [],
                  metadata: {},
                },
              ],
            });
          }
          if (request.method === "POST" && request.path === "/issues/bd-step-2:claim") {
            claimedIds.push("bd-step-2");
            return Effect.succeed({ id: "bd-step-2" });
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        magicComposer: {
          ...DEFAULT_SERVER_SETTINGS.magicComposer,
          enabled: true,
          modelRotation: rotation,
        },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };

      const launches = {
        launch: (input: ThreadLaunch.ThreadLaunchInput) => {
          launchedCalls.push(input);
          return Effect.succeed({
            threadId: input.threadId ?? ThreadId.make("chain:fallback"),
            projection: null,
            resumed: false,
          });
        },
      } as unknown as ThreadLaunch.ThreadLaunchService["Service"];

      const projectStore = {
        get: () =>
          Effect.succeedSome({
            projectId,
            title: "App",
            workspaceRoot: "/repo",
            scripts: [],
            createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
            archivedAt: null,
            deletedAt: null,
          } as unknown as ProjectStore.ProjectRow),
      } as unknown as ProjectStore.ProjectStoreV2["Service"];

      const decisionEngine = {
        decide: () =>
          Effect.succeed({
            engine: "jev",
            model: "m",
            ms: 1,
            answers: {
              model: { type: "choice", choice: "m1", confidence: 0.9, probabilities: { m1: 0.9 } },
            },
          } satisfies DecisionEngineDecideResult),
      };

      const first = yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
        beads: mockBeads,
        sql,
        decisionEngine,
        launches,
        projectStore,
        providers: testProviders,
        settings,
        projectId,
        sourceThread,
        sourceRunId: "run:1",
        closedBeadIds: ["bd-step-1"],
        mergeDescription: "Branch merged",
      });
      expect(first.closedBeadIds).toEqual(["bd-step-1"]);
      expect(first.launched).toHaveLength(1);
      expect(first.launched[0]?.beadId).toBe("bd-step-2");
      expect(launchedCalls).toHaveLength(1);
      expect(launchedCalls[0]?.modelSelection).toEqual({
        instanceId: codexInstance,
        model: "gpt-5-pro",
      });
      expect(claimedIds).toEqual(["bd-step-2"]);

      // The same merge seen again must not launch a second thread.
      const second = yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
        beads: mockBeads,
        sql,
        decisionEngine,
        launches,
        projectStore,
        providers: testProviders,
        settings,
        projectId,
        sourceThread,
        sourceRunId: "run:1",
        closedBeadIds: ["bd-step-1"],
        mergeDescription: "Branch merged",
      });
      expect(second.launched).toEqual([]);
      expect(launchedCalls).toHaveLength(1);
      expect(closeCalls).toEqual([]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "reconcileThreadBead preserves non-T3 owners and never overwrites failed atomic claims with PATCH",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:no-steal");
      const requests: Array<BeadsService.BeadsHttpRequest> = [];
      const issues = [
        {
          id: "bd-human",
          title: "Owned by Elias",
          status: "in_progress",
          priority: 1,
          assignee: "elias",
          metadata: {},
        },
        {
          id: "bd-race",
          title: "Concurrent claim race",
          status: "open",
          priority: 2,
          assignee: null,
          metadata: {},
        },
      ];
      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          requests.push(request);
          if (request.method === "GET" && request.path === "/issues") {
            const hasFilter =
              Boolean(request.query?.assignee) ||
              (Array.isArray(request.query?.metadata_field) &&
                request.query.metadata_field.length > 0);
            return Effect.succeed({ has_more: false, items: hasFilter ? [] : issues });
          }
          if (request.method === "POST" && request.path === "/issues/bd-race:claim") {
            return Effect.fail(new BeadsError({ message: "409 conflict: already claimed" }));
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };
      const threads = { getThreadShell: () => Effect.succeed(null) };

      // 1. Human owner ("elias") is preserved; no claim or PATCH is issued.
      const humanOwned = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: () =>
            Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                match: {
                  type: "choice",
                  choice: "b0",
                  confidence: 0.95,
                  probabilities: { b0: 0.95 },
                },
              },
            } satisfies DecisionEngineDecideResult),
        },
        threads,
        settings,
        projectId,
        threadId,
        messageId: MessageId.make("msg:human"),
        title: "Owned by Elias",
        text: "Work on Elias task",
      });
      expect(humanOwned).toEqual({
        status: "owned-elsewhere",
        issueId: "bd-human",
        issueTitle: "Owned by Elias",
        owner: "elias",
      });
      expect(requests.some((r) => r.method === "POST" || r.method === "PATCH")).toBe(false);

      // 2. Concurrent :claim conflict on unassigned Bead returns "uncertain" and NEVER falls back to PATCH.
      const race = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: () =>
            Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                match: {
                  type: "choice",
                  choice: "b1",
                  confidence: 0.95,
                  probabilities: { b1: 0.95 },
                },
              },
            } satisfies DecisionEngineDecideResult),
        },
        threads,
        settings,
        projectId,
        threadId,
        messageId: MessageId.make("msg:race"),
        title: "Concurrent claim race",
        text: "Work on race task",
      });
      expect(race).toEqual({ status: "uncertain" });
      expect(requests.some((r) => r.method === "PATCH")).toBe(false);
    }),
);

it.effect(
  "chainUnblockedBeadsAfterMerge allows retry after transient model/launch failure, then dedupes once succeeded",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let shouldFailLaunch = true;
      let launchAttempts = 0;

      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          if (request.method === "GET" && request.path === "/issues/bd-p1") {
            return Effect.succeed({
              id: "bd-p1",
              dependents: [{ id: "bd-p2", dependency_type: "blocks" }],
            });
          }
          if (request.method === "GET" && request.path === "/ready") {
            return Effect.succeed({
              has_more: false,
              items: [
                {
                  id: "bd-p2",
                  title: "Retryable task",
                  description: "Should retry after transient failure",
                  status: "open",
                  assignee: null,
                  labels: [],
                  metadata: {},
                },
              ],
            });
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        magicComposer: {
          ...DEFAULT_SERVER_SETTINGS.magicComposer,
          enabled: true,
          modelRotation: rotation,
        },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };

      const launches = {
        launch: (input: ThreadLaunch.ThreadLaunchInput) => {
          launchAttempts += 1;
          if (shouldFailLaunch) {
            return Effect.fail(new BeadsError({ message: "transient worktree lock" }));
          }
          return Effect.succeed({
            threadId: input.threadId ?? ThreadId.make("chain:ok"),
            projection: null,
            resumed: false,
          });
        },
      } as unknown as ThreadLaunch.ThreadLaunchService["Service"];

      const projectStore = {
        get: () => Effect.succeedNone,
      } as unknown as ProjectStore.ProjectStoreV2["Service"];

      const decisionEngine = {
        decide: () =>
          Effect.succeed({
            engine: "jev",
            model: "m",
            ms: 1,
            answers: {
              model: { type: "choice", choice: "m1", confidence: 0.9, probabilities: { m1: 0.9 } },
            },
          } satisfies DecisionEngineDecideResult),
      };

      // 1. Transient launch failure records failed row, does NOT permanently block retry.
      const first = yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
        beads: mockBeads,
        sql,
        decisionEngine,
        launches,
        projectStore,
        providers: testProviders,
        settings,
        projectId,
        sourceThread: null,
        sourceRunId: "run:fail",
        closedBeadIds: ["bd-p1"],
        mergeDescription: "PR merged",
      });
      expect(first.launched).toEqual([]);
      expect(first.failedBeadIds).toEqual(["bd-p2"]);
      expect(launchAttempts).toBe(1);

      // 2. Once transient issue clears, retry succeeds and launches the Bead.
      shouldFailLaunch = false;
      const second = yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
        beads: mockBeads,
        sql,
        decisionEngine,
        launches,
        projectStore,
        providers: testProviders,
        settings,
        projectId,
        sourceThread: null,
        sourceRunId: "run:retry",
        closedBeadIds: ["bd-p1"],
        mergeDescription: "Branch merged",
      });
      expect(second.launched).toHaveLength(1);
      expect(second.launched[0]?.beadId).toBe("bd-p2");
      expect(launchAttempts).toBe(2);

      // 3. Subsequent attempt after completion is strictly deduped.
      const third = yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
        beads: mockBeads,
        sql,
        decisionEngine,
        launches,
        projectStore,
        providers: testProviders,
        settings,
        projectId,
        sourceThread: null,
        sourceRunId: "run:dedupe",
        closedBeadIds: ["bd-p1"],
        mergeDescription: "Sweep repeat",
      });
      expect(third.launched).toEqual([]);
      expect(launchAttempts).toBe(2);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "syncThreadBeadsForDecision judges each open Bead individually on done instead of closing all open Beads",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:judge-per-bead");
      const closed: string[] = [];
      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          if (request.method === "GET" && request.path === "/issues") {
            return Effect.succeed({
              has_more: false,
              items: [
                {
                  id: "bd-done",
                  title: "Fix login redirect",
                  status: "in_progress",
                  priority: 1,
                  assignee: `t3:${threadId}`,
                  metadata: { t3_thread: threadId },
                },
                {
                  id: "bd-future",
                  title: "Build billing export",
                  status: "open",
                  priority: 2,
                  assignee: `t3:${threadId}`,
                  metadata: { t3_thread: threadId },
                },
              ],
            });
          }
          if (request.method === "POST" && request.path.endsWith(":close")) {
            const match = /^\/issues\/([^:]+):close$/.exec(request.path);
            if (match?.[1]) closed.push(match[1]);
            return Effect.succeed({ status: "closed" });
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true, judgeEnabled: true },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };

      // 1. Omitting decisionEngine fails closed and closes nothing.
      const withoutEngine = yield* BeadsOrchestration.syncThreadBeadsForDecision({
        beads: mockBeads,
        projectId,
        threadId,
        ownerLabel: settings.beads.ownerLabel,
        route: "done",
        reason: "Done",
      });
      expect(withoutEngine).toEqual([]);
      expect(closed).toEqual([]);

      // 2. With decisionEngine, only the Bead judged finished is closed; the future Bead stays open.
      const judged = yield* BeadsOrchestration.syncThreadBeadsForDecision({
        beads: mockBeads,
        projectId,
        threadId,
        ownerLabel: settings.beads.ownerLabel,
        route: "done",
        reason: "Done",
        decisionEngine: {
          decide: () =>
            Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                b0: { type: "noul", noul: 0.96, confidence: 0.94 },
                b1: { type: "noul", noul: 0.12, confidence: 0.95 },
              },
            } satisfies DecisionEngineDecideResult),
        },
        settings,
        evidence: "changed src/login.ts; tests passed",
      });
      expect(judged).toEqual(["bd-done"]);
      expect(closed).toEqual(["bd-done"]);

      // 3. If the thread resumed while judging, checkThreadStillReady=false aborts closing.
      const closedBeforeResume = closed.length;
      const aborted = yield* BeadsOrchestration.syncThreadBeadsForDecision({
        beads: mockBeads,
        projectId,
        threadId,
        ownerLabel: settings.beads.ownerLabel,
        route: "done",
        reason: "Done",
        decisionEngine: {
          decide: () =>
            Effect.succeed({
              engine: "jev",
              model: "m",
              ms: 1,
              answers: {
                b0: { type: "noul", noul: 0.96, confidence: 0.94 },
              },
            } satisfies DecisionEngineDecideResult),
        },
        settings,
        evidence: "changed src/login.ts",
        checkThreadStillReady: () => Effect.succeed(false),
      });
      expect(aborted).toEqual([]);
      expect(closed.length).toBe(closedBeforeResume);
    }),
);

it.effect(
  "chainUnblockedBeadsAfterMerge chains a same-thread follow-up only, and nothing from a private thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sourceThreadId = ThreadId.make("thread:same-thread-chain");
      const requests: string[] = [];
      const launchedBeads: string[] = [];
      const followUp = (id: string, thread: string) => ({
        id,
        title: `Follow-up ${id}`,
        status: "open",
        assignee: null,
        metadata: { t3_thread: thread },
      });

      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          requests.push(`${request.method} ${request.path}`);
          if (request.method === "GET" && request.path === "/issues/bd-s1") {
            return Effect.succeed({
              id: "bd-s1",
              dependents: [
                { id: "bd-s2", dependency_type: "blocks" },
                { id: "bd-s3", dependency_type: "blocks" },
              ],
            });
          }
          if (request.method === "GET" && request.path === "/ready") {
            return Effect.succeed({
              has_more: false,
              items: [followUp("bd-s2", sourceThreadId), followUp("bd-s3", "thread:elsewhere")],
            });
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        magicComposer: {
          ...DEFAULT_SERVER_SETTINGS.magicComposer,
          enabled: true,
          modelRotation: rotation,
        },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };
      const launches = {
        launch: (input: ThreadLaunch.ThreadLaunchInput) => {
          launchedBeads.push(String(input.threadId));
          return Effect.succeed({
            threadId: input.threadId ?? ThreadId.make("chain:s2"),
            projection: null,
            resumed: false,
          });
        },
      } as unknown as ThreadLaunch.ThreadLaunchService["Service"];
      const projectStore = {
        get: () => Effect.succeedNone,
      } as unknown as ProjectStore.ProjectStoreV2["Service"];
      const decisionEngine = {
        decide: () =>
          Effect.succeed({
            engine: "jev",
            model: "m",
            ms: 1,
            answers: {
              model: { type: "choice", choice: "m1", confidence: 0.9, probabilities: { m1: 0.9 } },
            },
          } satisfies DecisionEngineDecideResult),
      };
      const sourceThread = {
        ...liveThreadShell(sourceThreadId, { activeRunId: null }),
        status: "completed" as const,
        projectId,
        title: "Finished Step 1",
      };
      const chain = (thread: typeof sourceThread & Pick<OrchestrationV2ThreadShell, "privacy">) =>
        BeadsOrchestration.chainUnblockedBeadsAfterMerge({
          beads: mockBeads,
          sql,
          decisionEngine,
          launches,
          projectStore,
          providers: testProviders,
          settings,
          projectId,
          sourceThread: thread,
          sourceRunId: "run:settled",
          closedBeadIds: ["bd-s1"],
          mergeDescription: "Branch merged",
        });

      const fromPrivate = yield* chain({ ...sourceThread, privacy: { mode: "incognito" } });
      expect(fromPrivate.launched).toEqual([]);
      expect(requests).toEqual([]);

      const out = yield* chain(sourceThread);
      expect(out.launched.map((entry) => entry.beadId)).toEqual(["bd-s2"]);
      expect(launchedBeads).toHaveLength(1);
      expect(requests.filter((entry) => entry.endsWith(":close"))).toEqual([]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "reconcileThreadBead aborts PATCH reassignment when another thread claims the Bead during the decision window",
  () =>
    Effect.gen(function* () {
      const oldSettledId = ThreadId.make("thread:old-settled");
      const newThreadId = ThreadId.make("thread:reconcile-racer");
      const patchCalls: Array<BeadsService.BeadsHttpRequest> = [];
      let currentAssignee = `t3:${oldSettledId}`;

      const mockBeads = {
        canServe: () => Effect.succeed(true),
        request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
          if (request.method === "PATCH") patchCalls.push(request);
          if (request.method === "GET" && request.path === "/issues") {
            const hasFilter =
              Boolean(request.query?.assignee) ||
              (Array.isArray(request.query?.metadata_field) &&
                request.query.metadata_field.length > 0);
            return Effect.succeed({
              has_more: false,
              items: hasFilter
                ? []
                : [
                    {
                      id: "bd-race-reassign",
                      title: "Reassignable Bead",
                      status: "in_progress",
                      priority: 1,
                      assignee: currentAssignee,
                      metadata: {},
                    },
                  ],
            });
          }
          if (request.method === "GET" && request.path === "/issues/bd-race-reassign") {
            return Effect.succeed({
              id: "bd-race-reassign",
              status: "in_progress",
              assignee: currentAssignee,
            });
          }
          if (request.method === "POST" && request.path === "/issues/bd-race-reassign:claim") {
            return Effect.fail(new BeadsError({ message: "already claimed" }));
          }
          return Effect.succeed({});
        },
      } as unknown as BeadsService.BeadsService["Service"];

      const settledShell = {
        ...liveThreadShell(oldSettledId, { activeRunId: null }),
        projectId,
        settledAt: DateTime.makeUnsafe(1_700_000_000_000),
      };
      const threads = {
        getThreadShell: (id: ThreadId) => Effect.succeed(id === oldSettledId ? settledShell : null),
      };
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      };

      const result = yield* BeadsOrchestration.reconcileThreadBead({
        beads: mockBeads,
        decisionEngine: {
          decide: () =>
            Effect.sync(() => {
              // Simulate another thread claiming the Bead while the Decision Engine call is in flight.
              currentAssignee = "t3:thread:winner";
              return {
                engine: "jev",
                model: "m",
                ms: 1,
                answers: {
                  match: {
                    type: "choice",
                    choice: "b0",
                    confidence: 0.95,
                    probabilities: { b0: 0.95 },
                  },
                },
              } satisfies DecisionEngineDecideResult;
            }),
        },
        threads,
        settings,
        projectId,
        threadId: newThreadId,
        messageId: MessageId.make("msg:race-reassign"),
        title: "Reassignable Bead",
        text: "Take over reassignable Bead",
      });
      expect(result).toEqual({ status: "uncertain" });
      expect(patchCalls).toEqual([]);
    }),
);

it.effect("reconcileThreadBead does not take an unassigned Bead another active thread opened", () =>
  Effect.gen(function* () {
    const openerId = ThreadId.make("thread:opener-active");
    const requests: Array<BeadsService.BeadsHttpRequest> = [];
    const mockBeads = {
      canServe: () => Effect.succeed(true),
      request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
        requests.push(request);
        if (request.method === "GET" && request.path === "/issues") {
          const filtered =
            request.query?.assignee !== undefined || request.query?.metadata_field !== undefined;
          return Effect.succeed({
            has_more: false,
            items: filtered
              ? []
              : [
                  {
                    id: "bd-opened",
                    title: "Fix the badge",
                    status: "open",
                    priority: 2,
                    assignee: null,
                    metadata: { t3_thread: openerId },
                  },
                ],
          });
        }
        return Effect.succeed({});
      },
    } as unknown as BeadsService.BeadsService["Service"];
    const result = yield* BeadsOrchestration.reconcileThreadBead({
      beads: mockBeads,
      decisionEngine: {
        decide: () =>
          Effect.succeed({
            engine: "jev",
            model: "m",
            ms: 1,
            answers: {
              match: {
                type: "choice",
                choice: "b0",
                confidence: 0.95,
                probabilities: { b0: 0.95 },
              },
            },
          } satisfies DecisionEngineDecideResult),
      },
      threads: {
        getThreadShell: (id: ThreadId) =>
          Effect.succeed(
            id === openerId
              ? { ...liveThreadShell(openerId, { activeRunId: null }), title: "Badge work" }
              : null,
          ),
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        beads: { ...DEFAULT_SERVER_SETTINGS.beads, enabled: true },
        decisionEngine: {
          ...DEFAULT_SERVER_SETTINGS.decisionEngine,
          engine: "jev" as const,
          jevKey: "k",
        },
      },
      projectId,
      threadId: ThreadId.make("thread:second-arrival"),
      messageId: MessageId.make("msg:second-arrival"),
      title: "Fix the badge",
      text: "Fix the badge",
    });
    expect(result).toMatchObject({
      status: "duplicate",
      issueId: "bd-opened",
      activeThreadId: openerId,
    });
    expect(requests.some((request) => request.path.endsWith(":claim"))).toBe(false);
  }),
);

it("leaves the note of a model without a tier exactly as written", () => {
  const { tier: _tier, ...unmarked } = rotation[0]!;
  const notes = buildExecOptions({
    rotation: [{ ...unmarked, note: "  keep my spacing  " }],
    providers: testProviders,
    allowedEfforts: [],
    now: 0,
  }).map((option) => option.note);
  expect(notes).toEqual(["  keep my spacing  "]);
});
