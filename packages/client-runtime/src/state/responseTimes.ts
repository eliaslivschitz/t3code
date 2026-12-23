import {
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type RunId,
  WS_METHODS,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { resendAfterSocketLoss } from "../operations/commands.ts";
import { isLostTransportCause, requestGuarded } from "../rpc/client.ts";
import {
  awaitAtomResult,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

/** How long a thread's responses took, and the checks of why one took long. */
export function createResponseTimeAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  const responseTimes = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:thread:response-times",
    tag: WS_METHODS.threadsResponseTimes,
    staleTimeMs: 0,
    refreshTrigger: ({ environmentId, input }) =>
      Atom.make((get) => {
        const thread = get(snapshotAtom(environmentId))?.threads.find(
          ({ id }) => id === input.threadId,
        );
        if (thread === undefined) return null;
        return [
          thread.activeRunId,
          thread.latestRunId,
          thread.latestRunStartedAt != null,
          thread.latestRunCompletedAt != null,
          backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []),
        ].join(" ");
      }),
  });
  /** This client's own request for a response's check, while it runs and after it failed. */
  const responseCheckState = Atom.family((runId: RunId) =>
    Atom.make<"checking" | "failed" | null>(null).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:thread:response-check:${runId}`),
    ),
  );
  return {
    responseTimes,
    responseCheckState,
    checkResponseTime: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:check-response-time",
      tag: WS_METHODS.threadsCheckResponseTime,
      // The server goes on with a check when its caller drops, and the same request joins it.
      execute: (input) =>
        resendAfterSocketLoss(requestGuarded(WS_METHODS.threadsCheckResponseTime, input)),
      onStart: ({ input }, registry) => {
        registry.set(responseCheckState(input.runId), "checking");
      },
      // Stays "checking" until the list with the new check arrives. The server finishes a check
      // whose reply was lost with the connection, so only its own answer counts as a failure.
      onSettled: ({ environmentId, input }, registry, exit) => {
        const list = responseTimes({ environmentId, input: { threadId: input.threadId } });
        registry.refresh(list);
        const state =
          Exit.isFailure(exit) && !isLostTransportCause(exit.cause) ? ("failed" as const) : null;
        return awaitAtomResult(registry, list).pipe(
          Effect.exit,
          Effect.andThen(Effect.sync(() => registry.set(responseCheckState(input.runId), state))),
        );
      },
    }),
  };
}
