import type {
  THREAD_PAGE_COMMENT_MAX_CHARS,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
} from "@t3tools/contracts/threadPage";

export const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
export const OPEN_LINK_METHOD = "ui/open-link";
export const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
// Custom bridge forwards app shortcuts because focused frames otherwise capture them.
export const SHORTCUTS_METHOD = "t3/notifications/shortcuts";
export const KEY_DOWN_METHOD = "t3/notifications/keydown";
export const OPEN_IMAGE_METHOD = "t3/notifications/open-image";

export const THEME_FRAGMENT_KEY = "t3-theme";

export const CONTAIN_SCROLL_FRAGMENT_KEY = "t3-contain-scroll";

export const INERT_LINKS_FRAGMENT_KEY = "t3-inert-links";

export const FILE_PREVIEW_SCROLL_METHOD = "t3/notifications/file-preview-scroll";
export const FILE_PREVIEW_RESTORE_SCROLL_METHOD = "t3/file-preview/restore-scroll";
export const FILE_PREVIEW_SCROLL_RESTORED_METHOD = "t3/notifications/file-preview-scroll-restored";
export const SELECTION_METHOD = "t3/notifications/selection";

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
// Where the reader left the page: scroll, open sections, filters and tabs. It stays on the device,
// and never carries an answer.
export const THREAD_PAGE_VIEW_READY_METHOD = "t3/thread-page/view-ready";
export const THREAD_PAGE_VIEW_SAVE_METHOD = "t3/thread-page/view-save";
export const THREAD_PAGE_VIEW_RESTORE_METHOD = "t3/thread-page/view-restore";
export const THREAD_PAGE_VIEW_CAPTURE_METHOD = "t3/thread-page/view-capture";
export const THREAD_PAGE_VIEW_MAX_BYTES = 32 * 1024;
export const THREAD_PAGE_VIEW_MAX_CONTROLS = 128;
export const THREAD_PAGE_VIEW_MAX_CONTAINERS = 64;
export const THREAD_PAGE_VIEW_MAX_DETAILS = 128;
export const THREAD_PAGE_VIEW_MAX_KEY_CHARS = 512;
export const THREAD_PAGE_VIEW_MAX_VALUE_CHARS = 4_000;
export const THREAD_PAGE_VIEW_MAX_SELECTED = 64;
// The script cannot carry the contracts package with it, so these say its values again.
export const THREAD_PAGE_WHOLE_PAGE_ITEM: typeof THREAD_PAGE_WHOLE_PAGE_ITEM_ID = "page";
export const THREAD_PAGE_COMMENT_CHARS: typeof THREAD_PAGE_COMMENT_MAX_CHARS = 2000;
export const THREAD_PAGE_MAX_HOLD_MS = 60_000;
