import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { useRightPanelStore } from "../../rightPanelStore";

/** The thread page fills the view, with the chat one restore away; or the chat comes back. */
export function showThreadOpeningView(threadRef: ScopedThreadRef, onPage: boolean): void {
  const store = useRightPanelStore.getState();
  if (onPage) store.open(threadRef, "thread-page");
  store.setMaximized(threadRef, onPage);
}

/**
 * Shows the page of a thread set to open on it, once each time the thread opens.
 * `opensOnPage` is undefined until the thread's shell loads.
 */
export function useOpenOnThreadPage(
  threadRef: ScopedThreadRef | null,
  opensOnPage: boolean | undefined,
): void {
  const openedKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every way of opening a thread (sidebar, palette, link, notification) lands here, so the page is shown once per open; later changes leave the reader's view alone
  useEffect(() => {
    if (threadRef === null || opensOnPage === undefined) return;
    const threadKey = scopedThreadKey(threadRef);
    if (openedKey.current === threadKey) return;
    openedKey.current = threadKey;
    if (opensOnPage) showThreadOpeningView(threadRef, true);
  }, [threadRef, opensOnPage]);
}
