import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadPageAttachmentId } from "@t3tools/shared/threadPage";
import { useEffect, useEffectEvent, useState } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";
import { assetEnvironment } from "~/state/assets";
import { usePreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { useThreadShell } from "../../state/entities";

export type ThreadPageState =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Unavailable" }
  | {
      readonly _tag: "Ready";
      readonly src: string;
      /** Changes with the file. An older server names no revision, and its signed address stands in. */
      readonly revision: string;
      readonly fileRevision: string | undefined;
    };

const MAX_SEEN_THREADS = 200;

interface ThreadPageSeenState {
  readonly seen: Readonly<Record<string, string>>;
  readonly markSeen: (threadKey: string, revision: string) => void;
}

export const useThreadPageSeenStore = create<ThreadPageSeenState>()(
  persist(
    (set) => ({
      seen: {},
      markSeen: (threadKey, revision) =>
        set((state) => {
          if (state.seen[threadKey] === revision) return state;
          const { [threadKey]: _previous, ...rest } = state.seen;
          const kept = Object.entries(rest).slice(-(MAX_SEEN_THREADS - 1));
          return { seen: { ...Object.fromEntries(kept), [threadKey]: revision } };
        }),
    }),
    {
      name: "t3code:thread-page-seen:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ seen: state.seen }),
    },
  ),
);

/**
 * Asks the server for the thread page's address and file revision whenever the page may have been
 * rewritten: the thread's run moved, a child writing it finished, or `reloads` changed.
 */
export function useThreadPage(
  threadRef: ScopedThreadRef | null,
  options: { readonly enabled: boolean; readonly reloads?: number },
): ThreadPageState {
  const attachmentId = threadRef === null ? null : threadPageAttachmentId(threadRef.threadId);
  const shell = useThreadShell(threadRef);
  const latestRun = shell?.latestRun ?? null;
  const check = options.enabled
    ? `${latestRun?.runId ?? ""}:${
        latestRun?.completedAt ?? ""
      }:${shell?.pendingBackgroundTasks.length ?? 0}:${options.reloads ?? 0}`
    : null;
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const [result, setResult] = useState<{
    readonly threadKey: string | null;
    readonly page: ThreadPageState;
  }>({ threadKey: null, page: { _tag: "Loading" } });
  const connection = usePreparedConnection(threadRef?.environmentId ?? null);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const mint = useEffectEvent(async (_check: string): Promise<ThreadPageState> => {
    if (threadRef === null || attachmentId === null || httpBaseUrl === null) {
      return { _tag: "Unavailable" };
    }
    const result = await createUrl({
      environmentId: threadRef.environmentId,
      input: {
        resource: {
          _tag: "attachment",
          attachmentId,
          fileName: "thread-page.html",
          mimeType: "text/html",
          disposition: "inline",
        },
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result) as { readonly _tag?: unknown };
      return error?._tag === "AssetAttachmentNotFoundError"
        ? { _tag: "Missing" }
        : { _tag: "Unavailable" };
    }
    const src = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    return src === null
      ? { _tag: "Unavailable" }
      : {
          _tag: "Ready",
          src,
          revision: result.value.fileRevision ?? result.value.relativeUrl,
          fileRevision: result.value.fileRevision,
        };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server whether the page file changed whenever it may have been rewritten
  useEffect(() => {
    if (check === null) return;
    let cancelled = false;
    void mint(check).then(
      (page) => {
        if (!cancelled) setResult({ threadKey, page });
      },
      () => {
        if (!cancelled) setResult({ threadKey, page: { _tag: "Unavailable" } });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [check, threadKey]);
  // A result minted for another thread is not this one's.
  return result.threadKey === threadKey ? result.page : { _tag: "Loading" };
}

/** Whether the thread's page changed since the reader last had it open. */
export function useThreadPageUnseen(threadRef: ScopedThreadRef | null, enabled: boolean): boolean {
  const page = useThreadPage(threadRef, { enabled });
  const seen = useThreadPageSeenStore((state) =>
    threadRef === null ? undefined : state.seen[scopedThreadKey(threadRef)],
  );
  return enabled && page._tag === "Ready" && seen !== page.revision;
}
