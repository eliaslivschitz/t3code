import type {
  EnvironmentId as EnvironmentIdType,
  ThreadId as ThreadIdType,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import type * as Persistence from "../platform/persistence.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import * as EnvironmentThreads from "./environmentThreads.ts";
import type { EnvironmentShellState } from "./shell.ts";
import { followStreamInEnvironment } from "./runtime.ts";
import type * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "./threadState.ts";

export function createEnvironmentThreadStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    | EnvironmentThreads.EnvironmentThreads
    | EnvironmentRegistry.EnvironmentRegistry
    | Persistence.EnvironmentCacheStore
    | ThreadSnapshotLoader.ThreadSnapshotLoader
    | R,
    E
  >,
  options?: {
    readonly showCachedImmediately?: boolean;
    readonly shellStateValueAtom?: (
      environmentId: EnvironmentIdType,
    ) => Atom.Atom<EnvironmentShellState>;
  },
) {
  const recentFamily = Atom.family((_id: EnvironmentIdType) =>
    Atom.make((): EnvironmentThreads.RecentSnapshots => new Map()).pipe(Atom.setIdleTTL(0)),
  );
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return runtime
      .atom(
        (get) => {
          let seed: OrchestrationV2ThreadDetailSnapshot | undefined;
          if (options?.showCachedImmediately) {
            const recent = get.once(recentFamily(ref.environmentId));
            seed = recent.get(ref.threadId);
            recent.delete(ref.threadId);
          }
          const shell = options?.shellStateValueAtom?.(ref.environmentId);
          const shellHint =
            shell === undefined
              ? undefined
              : EnvironmentThreads.shellFreshnessHintForThread(
                  get.once(shell),
                  ref.threadId,
                  options?.showCachedImmediately,
                );
          const shells = shell && AtomRegistry.toStream(get.registry, shell);
          return Stream.unwrap(
            Effect.map(EnvironmentThreads.EnvironmentThreads, (threads) =>
              threads.changes(ref, { shellHint, shells, seed }),
            ),
          );
        },
        { initialValue: EMPTY_ENVIRONMENT_THREAD_STATE },
      )
      .pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-state:${key}`));
  });

  const syncCacheAtom = Atom.family((environmentId: EnvironmentIdType) =>
    runtime
      .atom((get) => {
        const shell = options?.shellStateValueAtom?.(environmentId);
        if (!shell) return Stream.empty;
        const recent = get.once(recentFamily(environmentId));
        get.mount(recentFamily(environmentId));
        get.addFinalizer(() => recent.clear());
        return Stream.unwrap(
          Effect.map(EnvironmentThreads.EnvironmentThreads, (threads) =>
            followStreamInEnvironment(
              environmentId,
              Stream.fromEffect(
                Effect.scoped(
                  EnvironmentThreads.runThreadCacheSync(
                    environmentId,
                    get.registry,
                    shell,
                    threads.resumeCache,
                    recent,
                  ),
                ),
              ),
            ),
          ),
        );
      })
      .pipe(Atom.setIdleTTL(0), Atom.withLabel("thread-cache-sync:" + environmentId)),
  );

  return {
    syncCacheAtom,
    stateAtom: (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
      family(threadKey({ environmentId, threadId })),
  };
}

export { threadErrorText } from "./environmentThreads.ts";
export * as EnvironmentThreads from "./environmentThreads.ts";
export * from "./acknowledgedMessages.ts";
export * as ThreadCommandQueue from "./threadCommandQueue.ts";
export * as ThreadShellUpdates from "./threadShellUpdates.ts";
export * from "./archivedThreads.ts";
export * from "./checkpointDiff.ts";
export * as BoundedThreadSnapshotLoader from "./boundedThreadSnapshotHttp.ts";
export * as ThreadHistoryController from "./threadHistoryController.ts";
export type { ThreadHistoryLoadEarlierResult } from "./threadHistoryController.ts";
export * from "./threadHistoryAutoLoad.ts";
export * from "./threadHistoryMerge.ts";
export * from "./threadSnapshotHttp.ts";
export * from "./composerPathSearch.ts";
export * from "./threadCommands.ts";
export * from "./threadFeedback.ts";
export * from "./threadDetail.ts";
export * from "./threadFamilies.ts";
export * from "./olderSettledThreads.ts";
export * from "./threadShell.ts";
export * from "./threadKeepAlive.ts";
export * from "./threadState.ts";
export * from "./threadTagFilter.ts";
export * from "./idleThreadPages.ts";
