import type { LegendListRef } from "@legendapp/list/react";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  subscribeThreadMessageJump,
  THREAD_END,
} from "@t3tools/client-runtime/thread-message-jump";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore, type RefObject } from "react";

import { TIMELINE_MINIMAP_TARGET_OFFSET, type MessagesTimelineRow } from "./MessagesTimeline.logic";

/**
 * Scrolls the timeline to the message or card another control asked this thread to open at,
 * loading earlier history first when the message is not in the rows yet.
 */
export function useThreadMessageJump({
  threadKey,
  rows,
  listRef,
  listReady,
  navigate,
  topInset,
  historyControls,
}: {
  threadKey: string;
  rows: ReadonlyArray<MessagesTimelineRow>;
  listRef: RefObject<LegendListRef | null>;
  listReady: boolean;
  navigate: () => void;
  topInset: number;
  historyControls?:
    | {
        readonly hasMoreHistory: boolean;
        readonly gaps?: ReadonlyArray<unknown>;
        readonly loading: boolean;
        readonly error: string | null;
        readonly onLoadEarlier: (throughEntryId?: string) => void;
      }
    | undefined;
}) {
  const requested = useSyncExternalStore(subscribeThreadMessageJump, () =>
    pendingThreadMessageJump(threadKey),
  );
  const messageId = requested === THREAD_END ? null : requested;
  const rowIndex =
    messageId === null
      ? -1
      : rows.findIndex(
          (row) =>
            (row.kind === "message" && row.message.id === messageId) ||
            (row.kind === "event" && String(row.projectedItem.item.id) === messageId),
        );
  const requestedPageRef = useRef<string | null>(null);
  const releaseFollow = useEffectEvent(navigate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList to a requested message after the commit that rendered its row
  useEffect(() => {
    if (messageId === null) {
      requestedPageRef.current = null;
      return;
    }
    if (!listReady) return;
    if (rowIndex >= 0) {
      releaseFollow();
      // The list aligns its last row with its own bottom edge, which the composer covers.
      if (rowIndex === rows.length - 1) void listRef.current?.scrollToEnd({ animated: false });
      else
        void listRef.current?.scrollToIndex({
          index: rowIndex,
          animated: false,
          viewOffset: topInset + TIMELINE_MINIMAP_TARGET_OFFSET,
        });
      finishThreadMessageJump(threadKey);
      return;
    }
    const unloaded =
      historyControls?.hasMoreHistory === true || (historyControls?.gaps?.length ?? 0) > 0;
    if (historyControls && unloaded && historyControls.loading) return;
    if (!historyControls || !unloaded || historyControls.error !== null) {
      finishThreadMessageJump(threadKey);
      return;
    }
    // One request per message and loaded page, however often the timeline renders meanwhile.
    const page = `${messageId}:${rows[0]?.id ?? ""}`;
    if (requestedPageRef.current === page) return;
    requestedPageRef.current = page;
    historyControls.onLoadEarlier(messageId);
  }, [messageId, rowIndex, rows, listReady, historyControls, listRef, threadKey, topInset]);
}
