import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { BEADS_WAITING_OWNER_LABEL } from "@t3tools/contracts/beads";
import { unifiedHooksActive } from "@t3tools/contracts/lifecycleHooks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as BeadBranches from "../persistence/BeadBranches.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadBranchStatus from "./BeadBranchStatus.ts";
import * as BeadsOrchestration from "./BeadsOrchestration.ts";
import * as BeadsService from "./BeadsService.ts";

const MERGE_ACTOR = "t3:branch-merge";
/** A merge can happen in any terminal and tells nobody, so the branches are read this often. */
const SWEEP_SPACING = "5 minutes";

/** Closes the beads whose branches were merged, when the owner chose that a merge closes them. */
export class BeadsBranchMerge extends Context.Service<
  BeadsBranchMerge,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: () => Effect.Effect<void>;
  }
>()("t3/beads/BeadsBranchMerge") {}

const make = Effect.gen(function* () {
  const beads = yield* BeadsService.BeadsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const branches = yield* BeadBranchStatus.BeadBranchStatus;
  const repository = yield* BeadBranches.BeadBranchesRepository;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
  const decisionEngineOpt = yield* Effect.serviceOption(DecisionEngine.DecisionEngine);
  const launchesOpt = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const startedAt = DateTime.formatIso(yield* DateTime.now);

  const closeLanded = Effect.fn("BeadsBranchMerge.closeLanded")(function* (
    projectId: ProjectId,
    landed: BeadBranchStatus.LandedBead,
    ownerLabel: string,
  ) {
    const page = (yield* beads.request(projectId, {
      method: "GET",
      path: "/issues:query",
      query: { q: BeadsService.beadsByIdQuery([landed.beadId]), limit: 1 },
    })) as { readonly items?: unknown } | null;
    const items: ReadonlyArray<unknown> = Array.isArray(page?.items) ? page.items : [];
    const [bead] = BeadsService.toThreadIssues(items, ownerLabel);
    if (bead !== undefined && bead.status !== "closed") {
      // Another chat has it now, and its work is not on these branches.
      const elsewhere =
        !!bead.assignee && !landed.threadIds.some((threadId) => bead.assignee === `t3:${threadId}`);
      if (elsewhere) return;
      const path = `/issues/${encodeURIComponent(bead.id)}`;
      const reason = `Its branch was merged: ${landed.branches.join(", ")}`;
      if (!bead.ownerCloses) {
        if (bead.waitingOwner || bead.status === "blocked" || bead.status === "deferred") return;
        for (const threadId of new Set(landed.threadIds)) {
          const shell = yield* projections.getThreadShell(threadId);
          if (shell !== null && BeadsService.hasUnfinishedWork(shell)) return;
        }
        const result = yield* beads.request(projectId, {
          expectedAssignee: bead.assignee,
          method: "POST",
          path: `${path}:close`,
          body: { actor: MERGE_ACTOR, reason },
        });
        if (result === BeadsService.AUTO_CLOSE_SKIPPED) return;
        const currentSettings = yield* serverSettings.getSettings.pipe(
          Effect.orElseSucceed(() => null),
        );
        if (
          currentSettings !== null &&
          unifiedHooksActive(currentSettings) &&
          currentSettings.lifecycleHooks.unified.chainAfterMerge &&
          Option.isSome(sqlOpt) &&
          Option.isSome(decisionEngineOpt) &&
          Option.isSome(launchesOpt) &&
          Option.isSome(projectStoreOpt) &&
          Option.isSome(providerRegistryOpt)
        ) {
          const firstThreadId = landed.threadIds[0];
          const sourceThread =
            firstThreadId === undefined
              ? null
              : yield* projections
                  .getThreadShell(firstThreadId)
                  .pipe(Effect.orElseSucceed(() => null));
          yield* BeadsOrchestration.chainUnblockedBeadsAfterMerge({
            beads,
            sql: sqlOpt.value,
            decisionEngine: decisionEngineOpt.value,
            launches: launchesOpt.value,
            projectStore: projectStoreOpt.value,
            providers: yield* providerRegistryOpt.value.getProviders,
            settings: currentSettings,
            projectId,
            sourceThread,
            sourceRunId: sourceThread?.latestRunId ?? `branch-merge:${landed.beadId}`,
            closedBeadIds: [bead.id],
            mergeDescription: reason,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("chaining unblocked beads after branch merge failed", {
                projectId,
                beadId: bead.id,
                cause,
              }),
            ),
          );
        }
      } else if (!bead.waitingOwner) {
        yield* beads.request(projectId, {
          method: "POST",
          path: `${path}/comments`,
          body: {
            author: MERGE_ACTOR,
            text: `${reason}. Only you close this task, so it waits for you.`,
          },
        });
        yield* beads.request(projectId, {
          method: "PATCH",
          path,
          body: { actor: MERGE_ACTOR, patch: { add_labels: [BEADS_WAITING_OWNER_LABEL] } },
        });
      }
    }
    yield* branches.markMergeHandled(projectId, landed);
  });

  const sweep = Effect.fn("BeadsBranchMerge.sweep")(
    function* () {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) return;
      if (!settings.beads.enabled || settings.beads.onBranchMerged !== "close") return;
      // Only for beads claimed since the choice, or every task that was ever merged would close.
      // A choice written into the settings file by hand has no time.
      const since = settings.userSettingsChangedAt?.["beads.onBranchMerged"] ?? startedAt;
      for (const projectId of yield* repository.awaitingMerge(since)) {
        if (!(yield* beads.canServe(projectId))) continue;
        yield* branches.landed(projectId, since).pipe(
          Effect.flatMap(
            Effect.forEach((bead) => closeLanded(projectId, bead, settings.beads.ownerLabel), {
              discard: true,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("closing the beads of merged branches failed", { projectId, cause }),
          ),
        );
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("reading the branches of beads failed", { cause }),
    ),
  );

  const start: BeadsBranchMerge["Service"]["start"] = Effect.fn("BeadsBranchMerge.start")(
    function* () {
      const chosen = serverSettings.streamChanges.pipe(
        Stream.map(({ beads }) => beads.enabled && beads.onBranchMerged === "close"),
        Stream.changes,
      );
      yield* forkParked(
        sweep().pipe(
          Effect.andThen(
            Stream.fromSchedule(Schedule.spaced(SWEEP_SPACING)).pipe(
              Stream.merge(chosen),
              Stream.runForEach(sweep),
            ),
          ),
        ),
      );
    },
  );

  return BeadsBranchMerge.of({ start, sweep });
});

export const layer = Layer.effect(BeadsBranchMerge, make);
