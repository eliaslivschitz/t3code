import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

/** A provider still writing its transcript would bring the file back, so the session ends first. */
const SESSION_END_CHECKS = Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(30)]);
const DELETE_ATTEMPTS = 3;

/**
 * Deleting a private thread also deletes the copies Claude and Codex keep in their own homes.
 * Ordinary threads keep theirs, as before.
 */
export const start = Effect.fn("PrivateThreadCleanup.start")(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const clean = Effect.fn("PrivateThreadCleanup.clean")(function* (
    stored: OrchestrationV2StoredEvent,
  ) {
    const { event } = stored;
    if (event.type !== "thread.deleted" || event.payload.privacy === undefined) return;
    const { providerThreads } = yield* projections.getThreadRecords(event.threadId, [
      "providerThreads",
    ]);
    yield* Effect.forEach(
      providerThreads,
      Effect.fnUntraced(function* (providerThread) {
        const nativeId = providerThread.nativeThreadRef?.nativeId;
        const instance = yield* instances.getInstance(providerThread.providerInstanceId);
        if (nativeId == null || instance?.deleteNativeThread === undefined) return;
        const { providerSessionId } = providerThread;
        // Codex shares one process among threads; only Claude's ends with the thread.
        if (providerSessionId !== null && instance.driverKind === "claudeAgent") {
          yield* sessions
            .isLive(providerSessionId)
            .pipe(Effect.repeat({ while: (live) => live, schedule: SESSION_END_CHECKS }));
        }
        yield* instance
          .deleteNativeThread(nativeId)
          .pipe(
            Effect.retry({ times: DELETE_ATTEMPTS - 1, schedule: Schedule.spaced("5 seconds") }),
          );
      }),
      { discard: true },
    );
  });

  yield* forkParked(
    Effect.gen(function* () {
      const afterSequence = yield* engine.latestEventSequence;
      yield* Stream.runForEach(
        engine.streamStoredEventsOfTypes({ afterSequence, eventTypes: ["thread.deleted"] }),
        (stored) =>
          clean(stored).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not delete a private thread's provider transcript", {
                threadId: stored.event.threadId,
                cause,
              }),
            ),
          ),
      );
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Private thread cleanup stopped", { cause })),
    ),
  );
});
