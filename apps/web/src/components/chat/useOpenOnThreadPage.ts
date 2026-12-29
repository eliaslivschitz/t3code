import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef } from "react";

import { useRightPanelStore } from "../../rightPanelStore";

/**
 * Opening a page-first thread maximizes its page, once per open, unless the thread waits on the
 * reader. A chat-first open restores a page this maximized, so turning the setting off sticks.
 * `thread` is null until it loads.
 */
export function useOpenOnThreadPage(
  threadRef: ScopedThreadRef | null,
  thread: Pick<
    EnvironmentThreadShell,
    "opensOnPage" | "hasPendingApprovals" | "hasPendingUserInput"
  > | null,
): void {
  const opensOnPage = thread === null ? undefined : thread.opensOnPage === true;
  const awaitingReader =
    thread !== null && (thread.hasPendingApprovals || thread.hasPendingUserInput);
  const openedKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every way of opening a thread (sidebar, palette, link, notification) lands here, so the page is shown once per open; later changes leave the reader's view alone
  useEffect(() => {
    if (threadRef === null || opensOnPage === undefined) return;
    const threadKey = scopedThreadKey(threadRef);
    if (openedKey.current === threadKey) return;
    openedKey.current = threadKey;
    const store = useRightPanelStore.getState();
    if (opensOnPage && !awaitingReader) {
      store.open(threadRef, "thread-page");
      store.setMaximized(threadRef, true, true);
    } else if (!opensOnPage && store.byThreadKey[threadKey]?.pageFirst === true) {
      store.setMaximized(threadRef, false);
    }
  }, [threadRef, opensOnPage, awaitingReader]);
}
