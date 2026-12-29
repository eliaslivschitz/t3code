import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadNodes, useTimelineVisibleTurnItems } from "../../state/entities";
import { environmentShell } from "../../state/shell";
import { environmentThreadStateAtom } from "../../state/threads";
import {
  forgetRememberedThreadTimeline,
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  type RememberedTimelineFreshness,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  warmRefresh = false,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
  warmRefresh?: boolean;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const nodes = useThreadNodes(threadDetailRef);
  const shellFreshness: RememberedTimelineFreshness | undefined = (() => {
    if (threadDetailRef === null) return undefined;
    const shellState = appAtomRegistry.get(
      environmentShell.stateValueAtom(threadDetailRef.environmentId),
    );
    const minSequence = shellState.threadSequences?.get(threadDetailRef.threadId);
    const shellSnapshot = Option.getOrNull(shellState.snapshot);
    const shellRow =
      shellSnapshot?.threads.find((row) => row.id === threadDetailRef.threadId) ??
      shellSnapshot?.archivedThreads.find((row) => row.id === threadDetailRef.threadId);
    const minUpdatedAtMs =
      shellRow === undefined ? undefined : DateTime.toEpochMillis(shellRow.updatedAt);
    return minSequence !== undefined || minUpdatedAtMs !== undefined
      ? { minSequence, minUpdatedAtMs }
      : undefined;
  })();
  const remembered = warmRefresh
    ? null
    : peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey, shellFreshness);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    warmRefresh,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  const optimisticCount = entriesInput.optimisticMessages.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || warmRefresh || draftEntries !== null || optimisticCount > 0) {
      return;
    }
    if (entries.length === 0) {
      forgetRememberedThreadTimeline(activeThreadKey);
      return;
    }
    if (timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    const threadState =
      threadDetailRef === null
        ? null
        : AsyncResult.getOrElse(
            appAtomRegistry.get(
              environmentThreadStateAtom(threadDetailRef.environmentId, threadDetailRef.threadId),
            ),
            () => null,
          );
    const detailProjection = threadState === null ? null : Option.getOrNull(threadState.data);
    rememberReadyThreadTimeline({
      threadKey: activeThreadKey,
      entries,
      ...(threadState !== null && threadState.sequence > 0
        ? { sequence: threadState.sequence }
        : {}),
      ...(detailProjection !== null
        ? { updatedAtMs: DateTime.toEpochMillis(detailProjection.thread.updatedAt) }
        : {}),
    });
  }, [
    activeThreadKey,
    detailLoading,
    draftEntries,
    entries,
    optimisticCount,
    threadDetailRef,
    warmRefresh,
  ]);
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <MessagesTimeline {...timelineProps} syncing={syncing} timelineEntries={displayedEntries} />
    </FileLinkOpenerContext>
  );
}
