import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as BeadBranches from "../persistence/BeadBranches.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadBranchStatus from "./BeadBranchStatus.ts";
import * as BeadsBranchMerge from "./BeadsBranchMerge.ts";
import * as BeadsService from "./BeadsService.ts";

const projectId = ProjectId.make("project:merge");
const instanceId = "codex" as ProviderInstanceId;

/** Sweeps one merged branch whose Bead blocks an open, unassigned follow-up. */
const sweepMergedBranch = (unified: boolean) => {
  const requests: Array<string> = [];
  const launched: Array<string> = [];
  const beads = {
    canServe: () => Effect.succeed(true),
    request: (_projectId: ProjectId, request: BeadsService.BeadsHttpRequest) => {
      requests.push(`${request.method} ${request.path}`);
      if (request.path === "/issues:query") {
        return Effect.succeed({
          items: [{ id: "bd-1", title: "Step 1", status: "open", assignee: null }],
        });
      }
      if (request.path === "/issues/bd-1") {
        return Effect.succeed({ dependents: [{ id: "bd-2", dependency_type: "blocks" }] });
      }
      if (request.path === "/ready") {
        return Effect.succeed({
          items: [{ id: "bd-2", title: "Step 2", status: "open", assignee: null }],
        });
      }
      return Effect.succeed({});
    },
  } as unknown as BeadsService.BeadsService["Service"];
  const settings = {
    beads: { enabled: true, onBranchMerged: "close" as const },
    magicComposer: {
      enabled: true,
      modelRotation: [{ instanceId, model: "gpt-5.4", note: "Strong", effort: null }],
    },
    decisionEngine: { engine: "jev" as const, jevKey: "test-key" },
    ...(unified ? { lifecycleHooks: { unified: { enabled: true } } } : {}),
  };
  const providers = [
    {
      instanceId,
      driver: "codex",
      displayName: "Codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug: "gpt-5.4", name: "GPT-5.4" }],
    } as unknown as ServerProvider,
  ];
  const layer = BeadsBranchMerge.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(BeadsService.BeadsService, beads),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: () => Effect.succeed(null),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(BeadBranchStatus.BeadBranchStatus, {
          landed: () =>
            Effect.succeed([
              {
                beadId: "bd-1",
                threadIds: [ThreadId.make("thread:merge-source")],
                branches: ["feat/step-1"],
              },
            ]),
          markMergeHandled: () => Effect.void,
        } as unknown as BeadBranchStatus.BeadBranchStatus["Service"]),
        Layer.succeed(BeadBranches.BeadBranchesRepository, {
          awaitingMerge: () => Effect.succeed([projectId]),
        } as unknown as BeadBranches.BeadBranchesRepository["Service"]),
        Layer.succeed(ThreadLaunch.ThreadLaunchService, {
          launch: (input: ThreadLaunch.ThreadLaunchInput) => {
            launched.push(String(input.threadId));
            return Effect.succeed({ threadId: input.threadId, resumed: false });
          },
        } as unknown as ThreadLaunch.ThreadLaunchService["Service"]),
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          get: () => Effect.succeedNone,
        } as unknown as ProjectStore.ProjectStoreV2["Service"]),
        Layer.succeed(DecisionEngine.DecisionEngine, {
          decide: () =>
            Effect.succeed({
              engine: "jev",
              model: "judge",
              ms: 1,
              answers: {
                model: { type: "choice", choice: "m0", confidence: 0.9, probabilities: {} },
              },
            }),
        }),
        ProviderRegistryMock.layer(providers),
        ServerSettings.layerTest(settings),
        SqlitePersistence.layerMemory,
      ),
    ),
  );
  return Effect.gen(function* () {
    yield* (yield* BeadsBranchMerge.BeadsBranchMerge).sweep();
    return { requests, launched };
  }).pipe(Effect.provide(layer));
};

it.effect("with the main switch off, a merged branch closes its Bead and starts nothing", () =>
  Effect.gen(function* () {
    const { requests, launched } = yield* sweepMergedBranch(false);
    assert.deepStrictEqual(requests, ["GET /issues:query", "POST /issues/bd-1:close"]);
    assert.deepStrictEqual(launched, []);
  }),
);

it.effect("with the main switch on, a merged branch also starts what its Bead unblocked", () =>
  Effect.gen(function* () {
    const { launched } = yield* sweepMergedBranch(true);
    assert.deepStrictEqual(launched, [`chain:${projectId}:bd-2`]);
  }),
);
