import type { ProjectScript, ProjectScriptIcon } from "@t3tools/contracts/project";
import {
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  ThreadPageInteraction,
  type ThreadPageState,
} from "@t3tools/contracts/threadPage";
import * as Schema from "effect/Schema";

import { fnv1a64 } from "./fnv1a64.ts";
import {
  threadPage,
  threadPageV2Runtime,
  threadPageV2Styles,
} from "./htmlRender/assets.generated.ts";
import {
  THREAD_PAGE_APP_STATE_METHOD,
  THREAD_PAGE_DRAFT_METHOD,
  THREAD_PAGE_FLUSH_METHOD,
  THREAD_PAGE_GESTURE_METHOD,
  THREAD_PAGE_INTERACT_METHOD,
  THREAD_PAGE_MAX_HOLD_MS,
  THREAD_PAGE_PLACE_METHOD,
  THREAD_PAGE_READY_METHOD,
  THREAD_PAGE_STATE_METHOD,
  THREAD_PAGE_VIEW_CAPTURE_METHOD,
  THREAD_PAGE_VIEW_MAX_BYTES,
  THREAD_PAGE_VIEW_MAX_CONTAINERS,
  THREAD_PAGE_VIEW_MAX_CONTROLS,
  THREAD_PAGE_VIEW_MAX_DETAILS,
  THREAD_PAGE_VIEW_MAX_KEY_CHARS,
  THREAD_PAGE_VIEW_MAX_SELECTED,
  THREAD_PAGE_VIEW_MAX_VALUE_CHARS,
  THREAD_PAGE_VIEW_READY_METHOD,
  THREAD_PAGE_VIEW_RESTORE_METHOD,
  THREAD_PAGE_VIEW_SAVE_METHOD,
} from "./htmlRender/protocol.ts";

export { THREAD_PAGE_APP_STATE_METHOD };

export const THREAD_PAGE_TOOL_NAME = "thread_page_update";
export const THREAD_PAGE_READ_TOOL_NAME = "thread_page_read";

export const THREAD_ATTACHMENT_SEGMENT_MAX_CHARS = 80;
export const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";

// Fixed per thread so every client can address the page without a wire field; the server
// serves it no-cache because its bytes change in place.
const THREAD_PAGE_UUID = "00000000-0000-4000-8000-746872656164";
const THREAD_PAGE_ID_SUFFIX = `-${THREAD_PAGE_UUID}-html`;

function normalizedThreadSegment(threadId: string): string {
  return threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
}

export function toSafeThreadAttachmentSegment(threadId: string): string | null {
  const segment = normalizedThreadSegment(threadId)
    .slice(0, THREAD_ATTACHMENT_SEGMENT_MAX_CHARS)
    .replace(/[-_]+$/g, "");
  if (segment.length === 0) {
    return null;
  }
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

export function threadPageAttachmentId(threadId: string): string | null {
  // Batch launches differ only at the end of the id. A truncated prefix used to give
  // every sibling the same HTML and state file. Leave ordinary attachment ids alone.
  if (/^thread:.*:[0-9]+$/.test(threadId)) {
    const full = normalizedThreadSegment(threadId);
    if (full.length > THREAD_ATTACHMENT_SEGMENT_MAX_CHARS) {
      const suffix = "-" + fnv1a64(threadId);
      return (
        full.slice(0, THREAD_ATTACHMENT_SEGMENT_MAX_CHARS - suffix.length) +
        suffix +
        THREAD_PAGE_ID_SUFFIX
      );
    }
  }
  const segment = toSafeThreadAttachmentSegment(threadId);
  return segment === null ? null : `${segment}${THREAD_PAGE_ID_SUFFIX}`;
}

export function isThreadPageAttachmentId(attachmentId: string): boolean {
  return attachmentId.toLowerCase().endsWith(THREAD_PAGE_ID_SUFFIX);
}

/** Stable thread prefix shared by a thread's page id and its managed media attachment ids. */
export function threadPageAttachmentPrefix(pageAttachmentId: string): string | null {
  if (!isThreadPageAttachmentId(pageAttachmentId)) return null;
  const prefix = pageAttachmentId.slice(0, -THREAD_PAGE_ID_SUFFIX.length);
  return prefix.length > 0 ? prefix : null;
}

export const THREAD_PAGE_SCRIPTS_ELEMENT_ID = "t3-thread-scripts";
const MAX_THREAD_SCRIPTS = 20;
const THREAD_SCRIPTS_BLOCK = new RegExp(
  String.raw`<script\b[^>]*\bid\s*=\s*["']${THREAD_PAGE_SCRIPTS_ELEMENT_ID}["'][^>]*>([\s\S]*?)</script>`,
  "i",
);
const THREAD_SCRIPT_ICONS: ReadonlySet<string> = new Set<ProjectScriptIcon>([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);

/**
 * The thread's own scripts, declared by its page as
 * `<script type="application/json" id="t3-thread-scripts">[{"name","command","icon"?}]</script>`.
 * Malformed entries are dropped; a page without the block has none.
 */
export function parseThreadPageScripts(html: string): ReadonlyArray<ProjectScript> {
  const block = THREAD_SCRIPTS_BLOCK.exec(html)?.[1];
  if (block === undefined) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(block);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const scripts: Array<ProjectScript> = [];
  for (const entry of entries) {
    if (scripts.length >= MAX_THREAD_SCRIPTS) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { name, command, icon } = entry as Record<string, unknown>;
    if (typeof name !== "string" || typeof command !== "string") continue;
    const trimmedName = name.trim().slice(0, 80);
    const trimmedCommand = command.trim();
    if (trimmedName.length === 0 || trimmedCommand.length === 0) continue;
    scripts.push({
      id: `thread-script-${scripts.length + 1}`,
      name: trimmedName,
      command: trimmedCommand,
      icon:
        typeof icon === "string" && THREAD_SCRIPT_ICONS.has(icon)
          ? (icon as ProjectScriptIcon)
          : "play",
      runOnWorktreeCreate: false,
    });
  }
  return scripts;
}

export const THREAD_PAGE_ACK_TOOL_NAME = "thread_page_ack";

/** Model-facing: how a page author makes its parts reactable. */
export const THREAD_PAGE_ITEMS_GUIDE = `Mark every item, finding, decision or question the reader may respond to with a stable data-t3-item="ID" (letters, digits, . _ : -; keep it when the wording changes, take a new one for a new question) and a short data-t3-label. To ask, put native radio, select or textarea controls inside the marked element: one question per element, nothing chosen beforehand, and the whole answer in each <label>, since its words are what you get. T3 saves and restores the choices, draws the reaction, comment and send controls, and tells you what the reader did in a message that ends in a "[Thread page · batch …]" record; answer it per item with ${THREAD_PAGE_ACK_TOOL_NAME}. Never draw your own reaction, save or send buttons. Keep filters and search outside marked elements.`;

/** The reactions file beside a thread page's `.html`, removed wherever the page is. */
export const THREAD_PAGE_STATE_SUFFIX = ".reactions.json";

/** Manifest of managed on-demand media attachments owned by a thread page, removed with it. */
export const THREAD_PAGE_MEDIA_SUFFIX = ".media.json";

const ThreadPageMediaManifest = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeThreadPageMediaManifest = Schema.decodeUnknownOption(ThreadPageMediaManifest);
const encodeThreadPageMediaManifest = Schema.encodeSync(ThreadPageMediaManifest);

export function parseThreadPageMediaManifest(raw: string | undefined): ReadonlyArray<string> {
  if (raw === undefined) return [];
  const decoded = decodeThreadPageMediaManifest(raw);
  return decoded._tag === "Some" ? decoded.value.filter((id) => id.length > 0) : [];
}

export function formatThreadPageMediaManifest(ids: ReadonlyArray<string>): string {
  return encodeThreadPageMediaManifest(ids);
}

export interface ThreadPageItemDeclaration {
  readonly id: string;
  readonly label: string | undefined;
}

const ITEM_TAG = /<[a-z][^<>]*?\sdata-t3-item\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))[^<>]*>/gi;
const ITEM_LABEL = /\sdata-t3-label\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i;
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_ITEM_LABEL_CHARS = 120;

const decodeAttribute = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

// An id inside a script string, a style rule, a comment or a template is not an element.
const NOT_MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|template|textarea|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

/** The items a page marks with `data-t3-item`, in page order, each id once. */
export function parseThreadPageItems(html: string): ReadonlyArray<ThreadPageItemDeclaration> {
  const items = new Map<string, ThreadPageItemDeclaration>();
  for (const match of html.replace(NOT_MARKUP, " ").matchAll(ITEM_TAG)) {
    const id = match[1] ?? match[2] ?? match[3] ?? "";
    if (!ITEM_ID.test(id) || id === THREAD_PAGE_WHOLE_PAGE_ITEM_ID || items.has(id)) continue;
    const labelMatch = ITEM_LABEL.exec(match[0]);
    const label = decodeAttribute(labelMatch?.[1] ?? labelMatch?.[2] ?? labelMatch?.[3] ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_ITEM_LABEL_CHARS);
    items.set(id, { id, label: label.length === 0 ? undefined : label });
  }
  return [...items.values()];
}

export type ThreadPageRequest =
  /**
   * Asks for the state; `loaded` when the page has just loaded, so it knows of nothing before. The
   * script of an older server does not tell.
   */
  | { readonly type: "ready"; readonly loaded: boolean | undefined }
  /** Where the reader scrolled to, for when the page loads again. */
  | { readonly type: "place"; readonly y: number }
  | { readonly type: "flush" }
  /** The reader pressed a key or a pointer in the page; a host that can check it remembers when. */
  | { readonly type: "gesture" }
  /** An answer or a comment the reader is still typing. */
  | { readonly type: "draft"; readonly interaction: ThreadPageInteraction }
  | {
      readonly type: "interact";
      readonly interaction: ThreadPageInteraction;
      /** How long the reader held the element, for a `hold`: the window their speech attaches to. */
      readonly heldMs: number | undefined;
    };

const decodeInteraction = Schema.decodeUnknownOption(ThreadPageInteraction);
const HOLD_SLACK_MS = 1_500;
/** How long after the reader pressed something in the page it may still speak for them. */
export const THREAD_PAGE_GESTURE_MS = 5_000;
// A choice made in a native picker, or typed and left, reports some time after the last touch.
const ANSWER_GESTURE_MS = 60_000;

export const isThreadPageAnswer = (request: ThreadPageRequest) =>
  request.type === "draft" ||
  (request.type === "interact" && request.interaction.kind === "answer");

/**
 * Whether a request may speak for the reader, given when the host last saw them touch the page.
 * The page can forge any request, so only the host's own observation counts. A hold began with the
 * press the host saw, so it can only be as long as the time since then, and only while the reader
 * is still in the page (`focused`). The page's own `heldMs` never widens the window.
 */
export function threadPageGestureAllows(
  request: ThreadPageRequest,
  lastGestureAt: number,
  now: number,
  focused: boolean,
): boolean {
  if (request.type === "ready" || request.type === "place" || request.type === "gesture") {
    return true;
  }
  if (request.type === "draft") {
    // Dropping a half-typed comment says nothing for the reader. Browsers do not count Escape as
    // activity, so a box closed with it after a long pause would otherwise still be saved.
    const { kind, value } = request.interaction;
    if (kind === "comment" && value === "") return true;
  }
  const age = now - lastGestureAt;
  if (age < 0) return false;
  if (request.type === "interact" && request.interaction.kind === "hold") {
    return (
      focused &&
      age <= THREAD_PAGE_MAX_HOLD_MS + HOLD_SLACK_MS &&
      Math.abs(age - (request.heldMs ?? 0)) <= HOLD_SLACK_MS
    );
  }
  return age <= (isThreadPageAnswer(request) ? ANSWER_GESTURE_MS : THREAD_PAGE_GESTURE_MS);
}

/**
 * What a thread page asks of its host. The page is agent-authored and can forge any of these, so
 * the host supplies the thread and the server checks the rest.
 */
export function readThreadPageRequest(data: unknown): ThreadPageRequest | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0") return undefined;
  if (method === THREAD_PAGE_FLUSH_METHOD) return { type: "flush" };
  if (method === THREAD_PAGE_GESTURE_METHOD) return { type: "gesture" };
  if (typeof params !== "object" || params === null) return undefined;
  const { heldMs, ...rest } = params as Record<string, unknown>;
  if (method === THREAD_PAGE_READY_METHOD) {
    return { type: "ready", loaded: typeof rest.loaded === "boolean" ? rest.loaded : undefined };
  }
  if (method === THREAD_PAGE_PLACE_METHOD) {
    return Number.isFinite(rest.y) ? { type: "place", y: Number(rest.y) } : undefined;
  }
  if (method !== THREAD_PAGE_INTERACT_METHOD && method !== THREAD_PAGE_DRAFT_METHOD) {
    return undefined;
  }
  const decoded = decodeInteraction(rest);
  if (decoded._tag === "None") return undefined;
  const interaction = decoded.value;
  if (method === THREAD_PAGE_DRAFT_METHOD) {
    return interaction.kind === "answer" || interaction.kind === "comment"
      ? { type: "draft", interaction }
      : undefined;
  }
  return {
    type: "interact",
    interaction,
    heldMs:
      typeof heldMs === "number" && heldMs > 0
        ? Math.min(heldMs, THREAD_PAGE_MAX_HOLD_MS)
        : undefined,
  };
}

/** The server's state, plus what only the host knows. */
export type ThreadPageShown = ThreadPageState & {
  /** The server did not answer yet: all this tells is what becomes of the reader's own input. */
  readonly unread?: boolean;
  /** Items with something the host could not deliver so far. */
  readonly unsent?: ReadonlyArray<string>;
  /** Items with something the host is still delivering. */
  readonly inFlight?: ReadonlyArray<string>;
  /** The ids of the interactions the host still holds for the server. */
  readonly queued?: ReadonlyArray<string>;
  /** Items the server no longer finds on the page, so nothing done there can be saved. */
  readonly gone?: ReadonlyArray<string>;
  /** The host is sending what is waiting to the agent. */
  readonly sending?: boolean;
  /** `autoSendInMs` as a time on this device, so a state shown again later still counts down right. */
  readonly autoSendAt?: number;
  /** The host sends what is waiting once the reader leaves the page. */
  readonly sendsOnLeave?: boolean;
  /** Where the reader was before the page loaded again. */
  readonly place?: number;
};

/** `listening`: the host has a live microphone, so the page reports holds for speech to attach to. */
export function threadPageStateMessage(
  state: ThreadPageShown,
  listening: boolean,
  method:
    | typeof THREAD_PAGE_STATE_METHOD
    | typeof THREAD_PAGE_APP_STATE_METHOD = THREAD_PAGE_STATE_METHOD,
) {
  return { jsonrpc: "2.0", method, params: { state, listening } } as const;
}

const viewText = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/** How an element is found again: `p:` its `data-t3-persist`, `i:` its id, `s:` its position. */
const viewElement = {
  key: viewText(THREAD_PAGE_VIEW_MAX_KEY_CHARS).check(Schema.isPattern(/^[pis]:/)),
  is: viewText(64),
};

const ThreadPageViewSnapshot = Schema.Struct({
  scroll: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
  containers: Schema.Array(
    Schema.Struct({ ...viewElement, x: Schema.Finite, y: Schema.Finite }),
  ).check(Schema.isMaxLength(THREAD_PAGE_VIEW_MAX_CONTAINERS)),
  details: Schema.Array(Schema.Struct({ ...viewElement, open: Schema.Boolean })).check(
    Schema.isMaxLength(THREAD_PAGE_VIEW_MAX_DETAILS),
  ),
  controls: Schema.Array(
    Schema.Union([
      Schema.Struct({
        ...viewElement,
        kind: Schema.Literal("value"),
        value: viewText(THREAD_PAGE_VIEW_MAX_VALUE_CHARS),
      }),
      Schema.Struct({
        ...viewElement,
        kind: Schema.Literal("selected"),
        values: Schema.Array(viewText(THREAD_PAGE_VIEW_MAX_VALUE_CHARS)).check(
          Schema.isMaxLength(THREAD_PAGE_VIEW_MAX_SELECTED),
        ),
      }),
      Schema.Struct({
        ...viewElement,
        kind: Schema.Literals(["checked", "pressed", "tab", "active"]),
        on: Schema.Boolean,
      }),
    ]),
  ).check(Schema.isMaxLength(THREAD_PAGE_VIEW_MAX_CONTROLS)),
  /** What the page's own `window.t3PageState` captured. */
  page: Schema.optionalKey(
    Schema.Struct({ version: Schema.optionalKey(viewText(128)), state: Schema.Json }),
  ),
});
/** Where the reader left a thread page. It never holds an answer: those go to the server. */
export type ThreadPageViewSnapshot = typeof ThreadPageViewSnapshot.Type;

const ThreadPageStoredView = Schema.Struct({
  version: Schema.Literal(1),
  /** The page file the view was taken from; absent where the server names none. */
  fileRevision: Schema.optionalKey(Schema.String),
  savedAt: Schema.Finite,
  snapshot: ThreadPageViewSnapshot,
});
export type ThreadPageStoredView = typeof ThreadPageStoredView.Type;

const decodeViewSnapshot = Schema.decodeUnknownOption(ThreadPageViewSnapshot);
const decodeStoredView = Schema.decodeUnknownOption(ThreadPageStoredView);

const fitsViewLimit = (snapshot: ThreadPageViewSnapshot) =>
  new TextEncoder().encode(JSON.stringify(snapshot)).length <= THREAD_PAGE_VIEW_MAX_BYTES;

/** A view this device saved, or `null` when it is damaged or of a version this app does not know. */
export function readThreadPageStoredView(payload: string): ThreadPageStoredView | null {
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  const decoded = decodeStoredView(data);
  return decoded._tag === "Some" && fitsViewLimit(decoded.value.snapshot) ? decoded.value : null;
}

/** `load` names one opening of the page, so nothing meant for an earlier one is taken for it. */
export type ThreadPageViewMessage =
  | { readonly type: "ready"; readonly load: string }
  | {
      readonly type: "save";
      readonly load: string;
      readonly seq: number;
      /** The page may stop running, so this is not to wait for a next one. */
      readonly final: boolean;
      readonly snapshot: ThreadPageViewSnapshot;
    };

/**
 * What a thread page tells of its own view. Hosts read it before anything else a page asks for: it
 * needs no gesture, uses none up, and never reaches the thread.
 */
export function readThreadPageViewMessage(data: unknown): ThreadPageViewMessage | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || typeof params !== "object" || params === null) return undefined;
  if (method !== THREAD_PAGE_VIEW_READY_METHOD && method !== THREAD_PAGE_VIEW_SAVE_METHOD) {
    return undefined;
  }
  const { load, seq, final, snapshot } = params as Record<string, unknown>;
  if (typeof load !== "string" || load.length === 0 || load.length > 64) return undefined;
  if (method === THREAD_PAGE_VIEW_READY_METHOD) return { type: "ready", load };
  if (typeof seq !== "number" || !Number.isSafeInteger(seq)) return undefined;
  const decoded = decodeViewSnapshot(snapshot);
  return decoded._tag === "Some" && fitsViewLimit(decoded.value)
    ? { type: "save", load, seq, final: final === true, snapshot: decoded.value }
    : undefined;
}

/** Answers `ready`, also when there is nothing to give back: the page saves nothing before it. */
export function threadPageViewRestoreMessage(
  load: string,
  snapshot: ThreadPageViewSnapshot | null,
) {
  return {
    jsonrpc: "2.0",
    method: THREAD_PAGE_VIEW_RESTORE_METHOD,
    params: { load, snapshot },
  } as const;
}

/** Asks for what the page has not saved yet, as the reader leaves it. */
export const threadPageViewCaptureMessage = {
  jsonrpc: "2.0",
  method: THREAD_PAGE_VIEW_CAPTURE_METHOD,
} as const;

/**
 * What makes a thread page's marked items answerable: it reports each choice, reaction and comment
 * through the host bridge and shows on the page where it stands. It draws nothing until a host
 * answers `ready` with the page's state, except that a choice nobody takes says so.
 */
export const THREAD_PAGE_REACTIONS_CODE = threadPage;

/** Appended to a served thread page, never stored in it, so a fix needs no page rewritten. */
export const THREAD_PAGE_REACTIONS_SCRIPT = `<script>${threadPage}</script>`;

/** Server-injected v2 stylesheet and progressive interactive runtime for `<!--t3-page:v2-->` pages. */
export const THREAD_PAGE_V2_STYLES = threadPageV2Styles;
export const THREAD_PAGE_V2_RUNTIME = threadPageV2Runtime;

/** Stable internal scheme for on-demand managed media attachments inside compiled thread pages. */
export const THREAD_PAGE_MEDIA_SCHEME = "t3-page-media://";
export const THREAD_PAGE_MEDIA_URI_PATTERN = /t3-page-media:\/\/([a-z0-9_-]+)/gi;
