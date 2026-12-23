import type {
  THREAD_PAGE_COMMENT_MAX_CHARS,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
} from "@t3tools/contracts";

export const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
export const OPEN_LINK_METHOD = "ui/open-link";
export const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
// Custom bridge forwards app shortcuts because focused frames otherwise capture them.
export const SHORTCUTS_METHOD = "t3/notifications/shortcuts";
export const KEY_DOWN_METHOD = "t3/notifications/keydown";
export const OPEN_IMAGE_METHOD = "t3/notifications/open-image";

export const THEME_FRAGMENT_KEY = "t3-theme";

export const CONTAIN_SCROLL_FRAGMENT_KEY = "t3-contain-scroll";

export const FILE_PREVIEW_SCROLL_METHOD = "t3/notifications/file-preview-scroll";
export const FILE_PREVIEW_RESTORE_SCROLL_METHOD = "t3/file-preview/restore-scroll";
export const FILE_PREVIEW_SCROLL_RESTORED_METHOD = "t3/notifications/file-preview-scroll-restored";

// A thread page's script and the host that answers it; `threadPage.ts` reads and writes these.
export const THREAD_PAGE_READY_METHOD = "t3/thread-page/ready";
export const THREAD_PAGE_INTERACT_METHOD = "t3/thread-page/interact";
// An answer or a comment still being typed: the host saves it if the page closes, or loads again,
// before the reader is done. It has a name of its own because an older host would save every letter.
export const THREAD_PAGE_DRAFT_METHOD = "t3/thread-page/draft";
export const THREAD_PAGE_FLUSH_METHOD = "t3/thread-page/flush";
export const THREAD_PAGE_GESTURE_METHOD = "t3/thread-page/gesture";
// How far down the reader is, which only the page knows and only its host can keep.
export const THREAD_PAGE_PLACE_METHOD = "t3/thread-page/place";
export const THREAD_PAGE_STATE_METHOD = "t3/thread-page/state";
// The phone app brings its own copy of the page script and answers under this name, which the copy
// an older server put in the page does not know. That one then stays asleep, so only one draws.
export const THREAD_PAGE_APP_STATE_METHOD = "t3/thread-page/app-state";
// The script cannot carry the contracts package with it, so these say its values again.
export const THREAD_PAGE_WHOLE_PAGE_ITEM: typeof THREAD_PAGE_WHOLE_PAGE_ITEM_ID = "page";
export const THREAD_PAGE_COMMENT_CHARS: typeof THREAD_PAGE_COMMENT_MAX_CHARS = 2000;
export const THREAD_PAGE_MAX_HOLD_MS = 60_000;
