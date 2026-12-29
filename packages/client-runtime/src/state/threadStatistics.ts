import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ThreadStatistics } from "@t3tools/contracts/threadStatistics";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import { createEnvironmentQueryAtomFamily } from "./runtime.ts";
import { threadWorkSignal } from "./threadWorkSignal.ts";

/** How long a thread worked and what it used. */
export const createThreadStatisticsAtom = <R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) =>
  createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:thread:statistics",
    staleTimeMs: 0,
    refreshTrigger: threadWorkSignal(snapshotAtom),
    // The times are there at once, while the usage can take seconds.
    execute: Effect.fn("threadEnvironment.statistics")(function* (
      { threadId }: { readonly threadId: ThreadId },
      emit: (value: ThreadStatistics) => Effect.Effect<void>,
      previous: Option.Option<ThreadStatistics>,
    ) {
      const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
      const input = { threadId, timeZone };
      const times = yield* request(WS_METHODS.threadsStatistics, { ...input, withoutUsage: true });
      if (times.usage !== null) return times;
      const usage = Option.isSome(previous) ? previous.value.usage : null;
      yield* emit({ ...times, usage });
      return yield* request(WS_METHODS.threadsStatistics, input);
    }),
  });
