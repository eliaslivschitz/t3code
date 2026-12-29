import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { codexUsageLimitReopened } from "../provider/codexUsageLimits.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand, recoverySnoozed } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const nextProbe = new Map<ProviderInstanceId, number>();
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(providers.streamChanges, (snapshots) =>
      snapshots.some((provider) => nextProbe.has(provider.instanceId))
        ? due.invalidate
        : Effect.void,
    ),
  );
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      includePendingResumes: "scoped",
    });
    const watching = new Set<ProviderInstanceId>();
    const snapshots = candidates.length ? yield* providers.getProviders : [];
    let acted = false;
    for (const thread of candidates) {
      let reopened = false;
      if (
        thread.usageLimitScope &&
        thread.latestRunCompletedAt &&
        thread.limitRecovery?.autoResume &&
        thread.limitRecovery.runId === thread.latestRunId &&
        Date.parse(thread.limitRecovery.resetAt) > nowMs &&
        !recoverySnoozed(thread, thread.limitRecovery, nowMs)
      ) {
        reopened = codexUsageLimitReopened(
          snapshots.find((provider) => provider.instanceId === thread.providerInstanceId),
          thread.usageLimitScope,
          thread.latestRunModel,
          DateTime.toEpochMillis(thread.latestRunCompletedAt),
          nowMs,
        );
        if (!reopened) watching.add(thread.providerInstanceId);
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
        reopened,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // External credit redemptions need a read even when no client or session is open.
    for (const id of nextProbe.keys()) if (!watching.has(id)) nextProbe.delete(id);
    yield* Effect.forEach(
      watching,
      (id) => {
        if ((nextProbe.get(id) ?? 0) > nowMs) return Effect.void;
        nextProbe.set(id, nowMs + 30_000);
        return providers.refreshUsageLimits(id);
      },
      { concurrency: 4, discard: true },
    );
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, Math.min(wakeAt ?? Infinity, ...nextProbe.values()), nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
