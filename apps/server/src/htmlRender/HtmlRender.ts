// oxlint-disable-next-line effecttsgo/node-builtin-import -- revision and media content hashes are synchronous SHA-256 over buffers.
import * as NodeCrypto from "node:crypto";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { safeDecodeURIComponent } from "@t3tools/shared/markdownLinks";
import { isNetworkPath } from "@t3tools/shared/path";
import {
  clampHtmlRenderHeight,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MEASURE_FONTS,
  HTML_RENDER_MEASURE_WIDTHS,
  htmlRenderTheme,
  htmlRenderThemeFragment,
  injectHtmlRenderBootstrap,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
} from "@t3tools/shared/themePalettes";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { openMediaFile } from "../assets/MediaFile.ts";
import { extractedTextPath, resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  createAttachmentId,
  removeAttachmentFiles,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import {
  THREAD_PAGE_MEDIA_SCHEME,
  THREAD_PAGE_MEDIA_SUFFIX,
  THREAD_PAGE_MEDIA_URI_PATTERN,
  THREAD_PAGE_STATE_SUFFIX,
  formatThreadPageMediaManifest,
  parseThreadPageMediaManifest,
  threadPageAttachmentId,
  threadPageAttachmentPrefix,
} from "@t3tools/shared/threadPage";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import { resolveRootCliCommand } from "../cli/invocation.ts";
import * as ServerConfig from "../config.ts";
import { decodeHtmlAttribute } from "../project/ProjectFaviconResolver.ts";
import { renderThreadSurface } from "./threadPageSurface.ts";
import { hasThreadPageMarker, styleThreadPage } from "./threadPageAuthoring.ts";
import { validateThreadPageSource } from "./threadPageValidation.ts";
import * as HeadlessChrome from "./headlessChrome.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";

const MIB = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * MIB;
const MAX_MANAGED_MEDIA_BYTES = 50 * MIB;
const MAX_PAGE_BYTES = 25 * MIB;
// Edits grow the source an agent reads back into its context, so cap it like inline html.
const MAX_THREAD_PAGE_SOURCE_BYTES = 512_000;
const HTML_FILE_EXTENSION = /\.html?$/i;
// Like the image check, judge the bytes: a renamed .env or key does not start like a page.
const HTML_DOCUMENT_START = /^\s*<(?:!doctype\s+html|html)[\s>]/i;
// Round up, so a size just over a limit never reads as the limit itself.
const formatMib = (bytes: number) => `${(Math.ceil((bytes * 10) / MIB) / 10).toFixed(1)} MiB`;

export class HtmlRenderFileError extends Schema.TaggedError<HtmlRenderFileError>()(
  "HtmlRenderFileError",
  { path: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `${this.path} is not a readable HTML document. Pass an absolute path to a regular .html file that starts with <!doctype html> or <html>, or pass html instead.`;
  }
}

export class HtmlRenderFileNotFoundError extends Schema.TaggedError<HtmlRenderFileNotFoundError>()(
  "HtmlRenderFileNotFoundError",
  { path: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `${this.path} does not exist. Write the file first or fix the path, or pass html instead.`;
  }
}

export class HtmlRenderFileTooLargeError extends Schema.TaggedError<HtmlRenderFileTooLargeError>()(
  "HtmlRenderFileTooLargeError",
  { path: Schema.String, sizeBytes: Schema.Number },
) {
  override get message(): string {
    return `${this.path} is ${formatMib(this.sizeBytes)}; a page must be at most ${formatMib(MAX_PAGE_BYTES)}.`;
  }
}

export class HtmlRenderImagesNotFoundError extends Schema.TaggedError<HtmlRenderImagesNotFoundError>()(
  "HtmlRenderImagesNotFoundError",
  { paths: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `These local images could not be read: ${this.paths.join(", ")}. Use absolute paths to existing image files, or remove them.`;
  }
}

export class HtmlRenderLocalImagesDeniedError extends Schema.TaggedError<HtmlRenderLocalImagesDeniedError>()(
  "HtmlRenderLocalImagesDeniedError",
  { paths: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `Embed these images as data: URIs instead of local paths: ${this.paths.join(", ")}. Only full-access threads may pass a local image path.`;
  }
}

export class HtmlRenderImageTooLargeError extends Schema.TaggedError<HtmlRenderImageTooLargeError>()(
  "HtmlRenderImageTooLargeError",
  { path: Schema.String, sizeBytes: Schema.Number },
) {
  override get message(): string {
    return `${this.path} is ${formatMib(this.sizeBytes)}; each local image or clip must be at most ${formatMib(MAX_IMAGE_BYTES)}.`;
  }
}

export class HtmlRenderPageTooLargeError extends Schema.TaggedError<HtmlRenderPageTooLargeError>()(
  "HtmlRenderPageTooLargeError",
  { sizeBytes: Schema.Number },
) {
  override get message(): string {
    return `With its images inlined the page is ${formatMib(this.sizeBytes)}; the limit is ${formatMib(MAX_PAGE_BYTES)}. Use smaller images.`;
  }
}

export class HtmlRenderViewportHeightError extends Schema.TaggedError<HtmlRenderViewportHeightError>()(
  "HtmlRenderViewportHeightError",
  { found: Schema.String },
) {
  override get message(): string {
    return `The page uses a viewport height unit (${this.found}). The frame grows to fit the page, so a size that follows the viewport makes it grow again and again. Let content set the height, or use fixed pixel heights.`;
  }
}

// Check stylesheets, style attributes, and scripts (which may write either); skip comments whole.
// Consume unclosed comments, tags, or quotes through EOF to keep every pattern linear.
// A start tag's attributes, where a quoted value may hold `>`, as in `media="(width > 400px)"`.
const TAG_BODY = String.raw`(?:=[\t\n\f\r ]*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|[^>])*`;
const HTML_CSS_SOURCE = new RegExp(
  String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<script(?=[\s/>])(${TAG_BODY})(?:>|$)([\s\S]*?)(?:<\/script\s*>|$)|<style(?=[\s/>])${TAG_BODY}(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|<[a-z](${TAG_BODY})`,
  "gi",
);
export class ThreadPageSurfaceError extends Schema.TaggedError<ThreadPageSurfaceError>()(
  "ThreadPageSurfaceError",
  { reason: Schema.String },
) {
  override get message() {
    return "Invalid thread page A2UI block. " + this.reason;
  }
}

export class ThreadPageValidationError extends Schema.TaggedError<ThreadPageValidationError>()(
  "ThreadPageValidationError",
  { errors: Schema.Array(Schema.String) },
) {
  override get message() {
    return `Thread page validation failed: ${this.errors.join(" ")}`;
  }
}

export class ThreadPageRevisionConflictError extends Schema.TaggedError<ThreadPageRevisionConflictError>()(
  "ThreadPageRevisionConflictError",
  { expected: Schema.String, actual: Schema.optional(Schema.String) },
) {
  override get message() {
    return `Thread page revision mismatch (expected ${this.expected}, current ${this.actual ?? "none"}). Call thread_page_read and retry.`;
  }
}

export function threadPageRevision(source: string): string {
  return NodeCrypto.createHash("sha256").update(source).digest("hex").slice(0, 12);
}

function compileThreadPage(source: string) {
  if (!source.includes("application/a2ui+json")) return Effect.succeed(styleThreadPage(source));
  return Effect.try({
    try: () => {
      let cursor = 0;
      const parts: string[] = [];
      const themed = hasThreadPageMarker(source);
      for (const match of source.matchAll(HTML_CSS_SOURCE)) {
        const [, attributes, body] = match;
        if (
          !attributes ||
          !/^\s*type\s*=\s*(?:"application\/a2ui\+json"|'application\/a2ui\+json')\s*$/.test(
            attributes,
          )
        )
          continue;
        if (!themed || !/<\/script\s*>$/i.test(match[0]))
          throw new Error("Include the page marker and close the script tag.");
        parts.push(source.slice(cursor, match.index), renderThreadSurface(body ?? ""));
        cursor = match.index + match[0].length;
      }
      return styleThreadPage(parts.join("") + source.slice(cursor));
    },
    catch: (error) =>
      new ThreadPageSurfaceError({
        reason: error instanceof Error ? error.message.slice(0, 360) : "Check the component tree.",
      }),
  });
}

// Inside a tag, skip other attributes' quoted values, such as a title that mentions style=.
// A quote opens a value only right after `=`; an unquoted value such as `it's` or `a="b` runs to a space.
const TAG_STYLE =
  /\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))|=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)/gi;
// A script is not markup, so take any style block or attribute it spells out.
const SCRIPT_STYLE =
  /<!--[\s\S]*?(?:-->|$)|<style(?=[\s/>])[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))/gi;
// vb and vmax follow the frame height too; vmin stays, as the frame width caps it.
const VIEWPORT_HEIGHT_LENGTH = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])`;
// The lookbehind skips base64 runs, such as an inlined image that happens to contain "1vh",
// and identifiers such as `.h-100vmax` or `.h\+100vh`, while signed and scientific-notation lengths still count.
const VIEWPORT_HEIGHT_UNIT = new RegExp(String.raw`(?<![\w.+/\\-])${VIEWPORT_HEIGHT_LENGTH}`, "i");
// In CSS, skip comments, strings (ended by a newline, as CSS does) and unquoted url() bodies whole,
// so a length may follow `/`, as in `*/100vh` or `14px/3vh`. Escapes go first, running on
// through their identifier (`.h\/100vh`): after one, a quote or `/*` is plain text.
const CSS_VIEWPORT_HEIGHT_UNIT = new RegExp(
  String.raw`\\[\s\S][\w-]*|url\((?!\s*["'])[^)]*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?|((?<![\w.+\\-])${VIEWPORT_HEIGHT_LENGTH})`,
  "gi",
);

const findInCss = (css: string) => {
  for (const [, found] of css.matchAll(CSS_VIEWPORT_HEIGHT_UNIT)) {
    if (found !== undefined) return found;
  }
  return undefined;
};

// A style attribute is CSS once its character references are decoded.
const findInStyleAttributes = (tag: string) => {
  for (const [, ...values] of tag.matchAll(TAG_STYLE)) {
    for (const css of values) {
      const found = css === undefined ? undefined : findInCss(decodeHtmlAttribute(css, true));
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

// Scripts hold their own quotes, so what they write is not parsed as CSS strings.
const findInScript = (script: string) => {
  for (const [, ...captures] of script.matchAll(SCRIPT_STYLE)) {
    for (const css of captures) {
      const found = css === undefined ? undefined : VIEWPORT_HEIGHT_UNIT.exec(css)?.[0];
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

const rejectViewportHeight = (html: string) => {
  for (const [, scriptTag, script, sheet, tag] of html.matchAll(HTML_CSS_SOURCE)) {
    const found =
      script !== undefined
        ? (findInStyleAttributes(scriptTag ?? "") ?? findInScript(script))
        : tag !== undefined
          ? findInStyleAttributes(tag)
          : findInCss(sheet ?? "");
    if (found !== undefined) return Effect.fail(new HtmlRenderViewportHeightError({ found }));
  }
  return Effect.void;
};

export class HtmlRenderStoreError extends Schema.TaggedError<HtmlRenderStoreError>()(
  "HtmlRenderStoreError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The HTML render could not be saved.";
  }
}

export class ThreadPageEditError extends Schema.TaggedError<ThreadPageEditError>()(
  "ThreadPageEditError",
  {
    edit: Schema.Number,
    reason: Schema.Literals(["no-page", "not-found", "ambiguous", "too-large"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "no-page":
        return "This thread has no page source to edit yet. Pass html for the whole page.";
      case "not-found":
        return `Edit ${this.edit + 1}: oldText is not in the page. Read the page with thread_page_read and copy the text exactly.`;
      case "ambiguous":
        return `Edit ${this.edit + 1}: oldText occurs more than once. Include more of the surrounding text.`;
      case "too-large":
        return "The page source would pass 500 KB. Trim it, or link to files for the detail.";
    }
  }
}

export interface ThreadPageEdit {
  readonly oldText: string;
  readonly newText: string;
}

export type ThreadPageSource = HtmlRenderSource | { readonly edits: ReadonlyArray<ThreadPageEdit> };

export type HtmlRenderPrepareError =
  | ThreadPageSurfaceError
  | HtmlRenderImagesNotFoundError
  | HtmlRenderLocalImagesDeniedError
  | HtmlRenderImageTooLargeError
  | HtmlRenderPageTooLargeError
  | HtmlRenderViewportHeightError;

export type HtmlRenderSource = { readonly html: string } | { readonly path: string };

export interface HtmlPreview {
  readonly png: string;
  readonly width: number;
  readonly contentHeight: number;
  readonly capturedHeight: number;
  readonly overflowX: number;
  readonly htmlBytes: number;
  readonly consoleMessages: ReadonlyArray<HeadlessChrome.ConsoleMessage>;
  readonly missingImages?: ReadonlyArray<string>;
  readonly diagnostics?: ReadonlyArray<string>;
}

export class HtmlRender extends Context.Service<
  HtmlRender,
  {
    /** `localImages`: whether the caller may have local image files read for it. */
    readonly prepare: (
      html: string,
      localImages: boolean,
    ) => Effect.Effect<string, HtmlRenderPrepareError>;
    readonly publish: (
      input: HtmlRenderSource & {
        readonly threadId: ThreadId;
        readonly title: string;
        readonly height: number;
        readonly localImages: boolean;
      },
    ) => Effect.Effect<
      HtmlRenderReference,
      | HtmlRenderFileError
      | HtmlRenderFileNotFoundError
      | HtmlRenderFileTooLargeError
      | HtmlRenderPrepareError
      | HtmlRenderStoreError
    >;
    readonly publishThreadPage: (
      input: ThreadPageSource & {
        readonly threadId: ThreadId;
        readonly localImages: boolean;
        readonly validateV2?: boolean | undefined;
        readonly baseRevision?: string | undefined;
      },
    ) => Effect.Effect<
      {
        readonly attachmentId: string;
        readonly revision: string;
        readonly changed: boolean;
        readonly diagnostics?: ReadonlyArray<string>;
      },
      | HtmlRenderFileError
      | HtmlRenderFileNotFoundError
      | HtmlRenderFileTooLargeError
      | HtmlRenderPrepareError
      | HtmlRenderStoreError
      | ThreadPageEditError
      | ThreadPageValidationError
      | ThreadPageRevisionConflictError
    >;
    readonly readThreadPage: (
      threadId: ThreadId,
    ) => Effect.Effect<string | undefined, HtmlRenderStoreError>;
    /**
     * Reads the page's reaction sidecar and, when `change` returns new content, replaces it, all
     * under the page's write lock. The sidecar is its own file because a byte changed in the page
     * moves its revision, which reloads every open viewer.
     */
    readonly modifyThreadPageState: <A>(
      threadId: ThreadId,
      change: (current: {
        readonly state: string | undefined;
        readonly source: string | undefined;
      }) => readonly [A, string | undefined],
    ) => Effect.Effect<A, HtmlRenderStoreError>;
    /** What `modifyThreadPageState` last stored for every page that has any. */
    readonly threadPageStates: Effect.Effect<ReadonlyArray<string>, HtmlRenderStoreError>;
    readonly preview: (
      input: HtmlRenderSource & {
        readonly threadId?: ThreadId | undefined;
        readonly width?: number | undefined;
        readonly appearance?: ThemeAppearance | undefined;
        readonly localImages: boolean;
      },
    ) => Effect.Effect<
      HtmlPreview,
      | HtmlRenderFileError
      | HtmlRenderFileNotFoundError
      | HtmlRenderFileTooLargeError
      | Exclude<HtmlRenderPrepareError, HtmlRenderImagesNotFoundError>
      | PreviewBrowser.PreviewBrowserInstallError
      | PreviewBrowser.PreviewBrowserInstallingError
      | PreviewBrowser.PreviewBrowserUnsupportedError
      | PreviewBrowserHost.PreviewBrowserHostError
      | HeadlessChrome.HtmlRenderBrowserError
    >;
  }
>()("t3/htmlRender/HtmlRender") {}

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};
const VIDEO_MIME_TYPES: Record<string, string> = { mp4: "video/mp4" };
const MANAGED_MEDIA_EXTENSIONS = [
  "mp4",
  "m4v",
  "webm",
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "opus",
  "aac",
  "flac",
] as const;
const MANAGED_MEDIA_EXT_PATTERN = MANAGED_MEDIA_EXTENSIONS.join("|");
const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME_TYPES).join("|");
const ABSOLUTE_PATH = String.raw`(?:file:\/\/(?=\/(?![\\/]))|file:\/\/\/(?=[a-z]:[\\/]))?(?:/(?![\\/])|[a-z]:[\\/])`;
const MANAGED_MEDIA_TAG = new RegExp(
  String.raw`<(?:video|audio|source)\b[^>]*?\ssrc=(["'])(${ABSOLUTE_PATH}(?:(?!\1)[^\r\n]){0,2048}?\.(?:${MANAGED_MEDIA_EXT_PATTERN}))\1`,
  "gid",
);
const LOCAL_IMAGE_PATTERN = new RegExp(
  String.raw`(["'\x60])(${ABSOLUTE_PATH}(?:(?!\1)[^\r\n]){0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#(?:(?!\1)[^\r\n]){0,2048})?\1` +
    String.raw`|url\(\s*(${ABSOLUTE_PATH}[^\r\n"'\x60()]{0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#[^\s"'\x60()]{0,2048})?\s*\)` +
    // A clip is inlined only where it plays: pages also quote the paths of full-size recordings.
    String.raw`|(?<=\ssrc=)(["'])(${ABSOLUTE_PATH}(?:(?!\4)[^\r\n]){0,2048}?\.mp4)\4`,
  "gid",
);
const HTML_TAG_END = String.raw`(?:[^"'<>]|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)`;
// The lookahead-and-backreference makes the tag name atomic, so an unterminated tag cannot backtrack quadratically.
const HTML_TOKEN = new RegExp(
  String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?)(?=([a-z][^\s"'<>/=]*))\2${HTML_TAG_END}|<[!/?]${HTML_TAG_END}`,
  "gi",
);
const HTML_TAG_ATTR = /([^\s"'<>/=]+)(?:\s*=\s*("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*))?/g;
const PLAIN_TEXT_ATTR = /^(?:title|alt|placeholder|aria-label|aria-description)$/i;
const CODE_ELEMENT = /^(?:script|style)$/;
const TEXT_ELEMENT = /^(?:textarea|title|xmp|iframe|noembed|noframes|noscript)$/;
const FOREIGN_ELEMENT = /^(?:svg|math)$/;
// Elements inside SVG/MathML whose children browsers parse as HTML again.
const HTML_INTEGRATION_POINT = /^(?:svg (?:foreignobject|desc)|math (?:mi|mo|mn|ms|mtext))$/;
const blank = (source: string) => source.replace(/[^\r\n]+/g, (run) => " ".repeat(run.length));
const blankPlainTextAttrs = (tag: string) =>
  tag.replace(HTML_TAG_ATTR, (attr, name: string, value: string | undefined) =>
    value && PLAIN_TEXT_ATTR.test(name) ? attr.slice(0, -value.length) + blank(value) : attr,
  );

// Text content, comments and text attributes like `title` are visible text, never image references.
const findLocalImages = (html: string) => {
  const images: Array<{ readonly start: number; readonly end: number; readonly path: string }> = [];
  const scan = (offset: number, source: string, inTag: boolean) => {
    for (const match of source.matchAll(LOCAL_IMAGE_PATTERN)) {
      const span =
        match.indices?.[2] ?? match.indices?.[3] ?? (inTag ? match.indices?.[5] : undefined);
      if (!span) continue;
      const start = offset + span[0];
      const end = offset + span[1];
      const rawPath = html.slice(start, end);
      const path = inTag ? decodeHtmlAttribute(rawPath, true) : rawPath;
      if (path === rawPath || !isNetworkPath(path)) images.push({ start, end, path });
    }
  };
  // Inside SVG/MathML `<x/>` closes itself and `</svg>` ends an unclosed `title`. Script and style
  // still end only at their own close tag, since SVG script bodies may quote markup in CDATA.
  // One entry per open `<svg>`/`<math>`, with the HTML integration point open in it, if any.
  const foreignRoots: Array<{ readonly root: string; htmlIn?: string | undefined }> = [];
  const tokens = new RegExp(HTML_TOKEN);
  for (let token = tokens.exec(html); token; token = tokens.exec(html)) {
    const [source, closing, rawName] = token;
    const name = rawName?.toLowerCase();
    if (!name) continue;
    const current = foreignRoots.at(-1);
    if (closing) {
      if (FOREIGN_ELEMENT.test(name)) foreignRoots.pop();
      else if (current?.htmlIn === name) current.htmlIn = undefined;
      continue;
    }
    scan(token.index, blankPlainTextAttrs(source), true);
    // Unquoted values keep a trailing `/` (`data-base=/assets/>`), so drop attributes first.
    const selfClosing = source.replace(HTML_TAG_ATTR, "").endsWith("/>");
    const foreign = current !== undefined && current.htmlIn === undefined;
    if (FOREIGN_ELEMENT.test(name)) {
      // An `<svg>` directly inside `<math>` stays MathML, and the reverse.
      if (!selfClosing) foreignRoots.push({ root: foreign ? current.root : name });
      continue;
    }
    if (foreign && !selfClosing && HTML_INTEGRATION_POINT.test(`${current.root} ${name}`)) {
      current.htmlIn = name;
      continue;
    }
    if (!foreign && name === "plaintext") break;
    const code = CODE_ELEMENT.test(name);
    if ((!code && !TEXT_ELEMENT.test(name)) || (foreign && selfClosing)) continue;
    const bodyStart = token.index + source.length;
    const close = new RegExp(
      String.raw`</(${name}${foreign && !code ? "|svg|math" : ""})(?=[\s/>])${HTML_TAG_END}`,
      "gi",
    );
    close.lastIndex = bodyStart;
    const end = close.exec(html);
    const bodyEnd = end?.index ?? html.length;
    if (code) scan(bodyStart, html.slice(bodyStart, bodyEnd), false);
    tokens.lastIndex = end?.[1]!.toLowerCase() === name ? bodyEnd + end[0].length : bodyEnd;
  }
  return images;
};

// Inside a JS string literal a Windows path's backslashes are escaped.
const filePathFor = (reference: string) => {
  const local = /^file:\/\/\/[a-z]:[\\/]/i.test(reference)
    ? reference.slice("file:///".length)
    : /^file:\/\/\/(?![\\/])/i.test(reference)
      ? reference.slice("file://".length)
      : reference;
  return /^[a-z]:/i.test(local) ? local.replaceAll("\\\\", "\\") : local;
};

// A file: URL means its decoded path; a raw path tries itself before its decoded form.
const filePathCandidatesFor = (reference: string) => {
  const literal = filePathFor(reference);
  if (/^file:/i.test(literal)) return [];
  const decoded = safeDecodeURIComponent(literal);
  const candidates = /^file:/i.test(reference) ? [decoded, literal] : [literal, decoded];
  return [...new Set(candidates)].filter(
    (candidate) => !candidate.includes("\0") && !isNetworkPath(candidate),
  );
};

const dataUriPrefix = (path: string) => {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const mimeType = IMAGE_MIME_TYPES[extension] ?? VIDEO_MIME_TYPES[extension];
  return `data:${mimeType ?? "application/octet-stream"};base64,`;
};

const latin1 = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

const isManagedMediaBytes = (bytes: Uint8Array) => {
  if (bytes.byteLength < 4) return false;
  const head = latin1(bytes, 0, Math.min(16, bytes.byteLength));
  // MP4 / M4V / M4A / QuickTime
  if (head.length >= 8 && head.slice(4, 8) === "ftyp") return true;
  // WebM / Matroska
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  // WAV (RIFF....WAVE)
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WAVE") return true;
  // Ogg / Opus
  if (head.startsWith("OggS")) return true;
  // FLAC
  if (head.startsWith("fLaC")) return true;
  // MP3 (ID3 tag or MPEG sync) / AAC ADTS
  if (head.startsWith("ID3")) return true;
  if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) return true;
  return false;
};

const managedMediaAttachmentId = (
  threadId: ThreadId,
  digestHex: string,
  ext: string,
): string | null => {
  const pageId = threadPageAttachmentId(threadId);
  const segment = pageId === null ? null : threadPageAttachmentPrefix(pageId);
  if (segment === null) return null;
  const h = digestHex.slice(0, 32);
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return `${segment}-${uuid}-${ext.toLowerCase()}`;
};

const extractManagedMediaIds = (html: string, threadPrefix: string | null): Array<string> => {
  if (threadPrefix === null || !html.includes(THREAD_PAGE_MEDIA_SCHEME)) return [];
  const lowerPrefix = `${threadPrefix.toLowerCase()}-`;
  return [
    ...new Set(
      [...html.matchAll(THREAD_PAGE_MEDIA_URI_PATTERN)]
        .map((match) => match[1] ?? "")
        .filter((id) => id.toLowerCase().startsWith(lowerPrefix)),
    ),
  ];
};

const findManagedMedia = (html: string) => {
  const refs: Array<{
    readonly start: number;
    readonly end: number;
    readonly path: string;
    readonly ext: string;
  }> = [];
  for (const match of html.matchAll(MANAGED_MEDIA_TAG)) {
    const span = match.indices?.[2];
    if (!span) continue;
    const rawPath = html.slice(span[0], span[1]);
    const path = decodeHtmlAttribute(rawPath, true);
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    if (path === rawPath || !isNetworkPath(path)) {
      refs.push({ start: span[0], end: span[1], path, ext });
    }
  }
  return refs;
};

// Validate bytes, not filenames, so renamed files or symlinks cannot inline secrets.
const isImageBytes = (bytes: Uint8Array) => {
  const head = latin1(bytes, 0, 12);
  if (
    head.startsWith("\x89PNG") ||
    head.startsWith("\xff\xd8\xff") ||
    head.startsWith("GIF8") ||
    head.startsWith("\0\0\x01\0") ||
    (head.startsWith("BM") && head.slice(6, 10) === "\0\0\0\0") ||
    (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") ||
    /^ftyp(?:avif|avis|mif1|isom|iso[2-6]|mp4[12]|avc1)$/.test(head.slice(4, 12))
  ) {
    return true;
  }
  return hasSvgRoot(new TextDecoder().decode(bytes.subarray(0, 4096)));
};

const after = (text: string, token: string, from: number) => {
  const at = text.indexOf(token, from);
  return at === -1 ? -1 : at + token.length;
};

const hasSvgRoot = (text: string) => {
  let at = 0;
  while (at !== -1) {
    while (/\s/.test(text.charAt(at))) at += 1;
    if (text.startsWith("<?", at)) at = after(text, "?>", at + 2);
    else if (text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
    else if (text.slice(at, at + 9).toLowerCase() === "<!doctype") at = afterDoctype(text, at + 9);
    // XML names are case-sensitive, and only these characters can end one here.
    else return /^<svg[ \t\r\n/>]/.test(text.slice(at, at + 5));
  }
  return false;
};

const afterDoctype = (text: string, from: number) => {
  let inSubset = false;
  let at = from;
  while (at !== -1 && at < text.length) {
    const char = text[at];
    if (char === '"' || char === "'") at = after(text, char, at + 1);
    else if (inSubset && text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
    else if (inSubset && text.startsWith("<?", at)) at = after(text, "?>", at + 2);
    else if (char === ">" && !inSubset) return at + 1;
    else {
      if (char === "[") inSubset = true;
      else if (char === "]") inSubset = false;
      at += 1;
    }
  }
  return -1;
};

const inlineLocalImages = Effect.fn("HtmlRender.inlineLocalImages")(function* (
  html: string,
  localImages: boolean,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const references = findLocalImages(html);
  // Decided on the exact references read below, before any file is touched.
  if (!localImages && references.length > 0) {
    return yield* new HtmlRenderLocalImagesDeniedError({
      paths: [...new Set(references.map((reference) => reference.path))],
    });
  }
  const files = yield* Effect.forEach(
    [...new Set(references.map((reference) => reference.path))],
    (path) =>
      Effect.gen(function* () {
        for (const candidate of filePathCandidatesFor(path)) {
          const info = yield* fileSystem.stat(candidate).pipe(Effect.option);
          if (Option.isSome(info) && info.value.type === "File") {
            return { path, filePath: candidate, size: Number(info.value.size) };
          }
        }
        return { path, filePath: undefined, size: undefined };
      }),
    { concurrency: 8 },
  );
  const oversized = files.find((file) => file.size !== undefined && file.size > MAX_IMAGE_BYTES);
  if (oversized?.size !== undefined) {
    return yield* new HtmlRenderImageTooLargeError({
      path: oversized.path,
      sizeBytes: oversized.size,
    });
  }
  const sizes = new Map(files.map((file) => [file.path, file.size]));
  const pageBytes = references.reduce((total, reference) => {
    const size = sizes.get(reference.path);
    return size === undefined
      ? total
      : total +
          dataUriPrefix(reference.path).length +
          Math.ceil(size / 3) * 4 -
          Buffer.byteLength(html.slice(reference.start, reference.end));
  }, Buffer.byteLength(html));
  if (pageBytes > MAX_PAGE_BYTES) {
    return yield* new HtmlRenderPageTooLargeError({ sizeBytes: pageBytes });
  }
  // Files can grow after stat; bound each read and stop when accumulated images cannot fit.
  let readBytes = 0;
  const images = yield* Effect.forEach(
    files.filter((file) => file.size !== undefined),
    (file) =>
      Effect.gen(function* () {
        if (file.filePath === undefined) return [];
        const read = yield* fileSystem
          .stream(file.filePath, { bytesToRead: MAX_IMAGE_BYTES + 1 })
          .pipe(Stream.mkUint8Array, Effect.option);
        if (Option.isNone(read) || !isImageBytes(read.value)) return [];
        const bytes = read.value;
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          return yield* new HtmlRenderImageTooLargeError({
            path: file.path,
            sizeBytes: bytes.byteLength,
          });
        }
        readBytes += Math.ceil(bytes.byteLength / 3) * 4;
        if (readBytes > MAX_PAGE_BYTES) {
          return yield* new HtmlRenderPageTooLargeError({ sizeBytes: readBytes });
        }
        return [{ path: file.path, bytes }];
      }),
    { concurrency: 4 },
  ).pipe(Effect.map((entries) => entries.flat()));
  const dataUris = new Map(
    images.map(
      (image) =>
        [
          image.path,
          dataUriPrefix(image.path) + Buffer.from(image.bytes).toString("base64"),
        ] as const,
    ),
  );
  const parts: Array<string> = [];
  let cursor = 0;
  for (const reference of references) {
    const dataUri = dataUris.get(reference.path);
    if (dataUri === undefined) continue;
    parts.push(html.slice(cursor, reference.start), dataUri);
    cursor = reference.end;
  }
  parts.push(html.slice(cursor));
  const inlined = parts.join("");
  const inlinedBytes = Buffer.byteLength(inlined);
  if (inlinedBytes > MAX_PAGE_BYTES) {
    return yield* new HtmlRenderPageTooLargeError({ sizeBytes: inlinedBytes });
  }
  return {
    html: inlined,
    missing: files.filter((file) => !dataUris.has(file.path)).map((file) => file.path),
  };
});

const MIN_PREVIEW_WIDTH = 240;
const MAX_PREVIEW_WIDTH = 1_600;
const MAX_CONCURRENT_BROWSERS = 2;
const MEASURE_TIMEOUT = "6 seconds";

// Measure the desktop width last so a slow text read cannot delay another page load.
const MEASURE_WIDTHS = [
  ...HTML_RENDER_MEASURE_WIDTHS.filter((width) => width !== HTML_RENDER_COLUMN_WIDTH),
  HTML_RENDER_COLUMN_WIDTH,
];

const MEASURE_FRAGMENT = htmlRenderThemeFragment(
  htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark", HTML_RENDER_MEASURE_FONTS),
);

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const previewBrowser = yield* PreviewBrowser.PreviewBrowser;
  const threadViewers = yield* ThreadViewers.ThreadViewers;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();
  const browsers = yield* Semaphore.make(MAX_CONCURRENT_BROWSERS);
  // Keep Chrome sandboxed unless explicitly disabled; root must opt out to run.
  const noSandbox = PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment);
  // sudo resets the environment, so the command has to name this server's home.
  const setupCommand = yield* resolveRootCliCommand(PreviewBrowserHost.SETUP_SUBCOMMAND, [
    "--base-dir",
    config.baseDir,
  ]);

  const launching = <A>(
    executable: string,
    run: (noSandbox: boolean) => Effect.Effect<A, HeadlessChrome.HtmlRenderBrowserError>,
  ) =>
    browsers.withPermits(1)(
      run(noSandbox).pipe(
        Effect.catchTags({
          HtmlRenderBrowserError: (error) =>
            error.output === undefined
              ? Effect.fail(error)
              : PreviewBrowserHost.diagnoseLaunchFailure({
                  executable,
                  setupCommand,
                  output: error.output,
                }).pipe(
                  Effect.provideContext(services),
                  Effect.flatMap((hostError) => Effect.fail(hostError ?? error)),
                ),
        }),
      ),
    );

  const measure = Effect.fn("HtmlRender.measure")(
    function* (html: string) {
      const executable = yield* previewBrowser.installed;
      if (Option.isNone(executable)) return undefined;
      const heights: Array<readonly [number, number]> = [];
      const text = yield* launching(executable.value, (noSandbox) =>
        HeadlessChrome.measureHtmlRender({
          executable: executable.value,
          noSandbox,
          html,
          widths: MEASURE_WIDTHS,
          onHeight: (width, height) => heights.push([width, height]),
          urlFragment: MEASURE_FRAGMENT,
        }).pipe(Effect.provideContext(services)),
      ).pipe(
        Effect.timeoutOrElse({
          duration: MEASURE_TIMEOUT,
          orElse: () => {
            // All widths can be ready while the optional text reply is still in flight.
            if (heights.length === MEASURE_WIDTHS.length) return Effect.succeed("");
            return Effect.fail(
              new HeadlessChrome.HtmlRenderBrowserError({
                reason: `measuring took longer than ${MEASURE_TIMEOUT}`,
              }),
            );
          },
        }),
      );
      return { heights: heights.toSorted(([left], [right]) => left - right), text };
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not measure an HTML render; publishing it without heights.", {
        cause,
      }).pipe(Effect.as(undefined)),
    ),
  );

  const readPageFile = Effect.fn("HtmlRender.readPageFile")(function* (filePath: string) {
    const unreadable = new HtmlRenderFileError({ path: filePath });
    const [primary, fallback] = filePathCandidatesFor(filePath).filter((candidate) =>
      path.isAbsolute(candidate),
    );
    if (primary === undefined) return yield* unreadable;
    // Check the resolved file, so a symlink named .html cannot reach another file.
    const realPath = yield* fileSystem.realPath(primary).pipe(
      Effect.catchIf(
        (cause) =>
          fallback !== undefined &&
          (cause.reason._tag === "NotFound" ||
            (cause.reason._tag === "Unknown" &&
              Predicate.hasProperty(cause.reason.cause, "code") &&
              cause.reason.cause.code === "ENAMETOOLONG")),
        () => fileSystem.realPath(fallback!),
      ),
      Effect.mapError((cause) =>
        cause.reason._tag === "NotFound"
          ? new HtmlRenderFileNotFoundError({ path: filePath, cause })
          : new HtmlRenderFileError({ path: filePath, cause }),
      ),
    );
    if (!HTML_FILE_EXTENSION.test(realPath) || (yield* isServerInternalPath(realPath))) {
      return yield* unreadable;
    }
    // Open without following links and recheck the path, so a link or FIFO swapped in is refused.
    const html = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* openMediaFile(realPath).pipe(
          Effect.mapError((cause) => new HtmlRenderFileError({ path: filePath, cause })),
        );
        // Unlike client reads, the caller may be sandboxed: a second hard link could give any
        // file an .html name.
        if (file === null || file.info.nlink !== 1n) return yield* unreadable;
        if (file.info.size > BigInt(MAX_PAGE_BYTES)) {
          return yield* new HtmlRenderFileTooLargeError({
            path: filePath,
            sizeBytes: Number(file.info.size),
          });
        }
        // One read may return fewer bytes, so fill up to the checked size; growth past it is ignored.
        return yield* Effect.tryPromise({
          try: async () => {
            const buffer = Buffer.alloc(Number(file.info.size));
            let filled = 0;
            while (filled < buffer.length) {
              const { bytesRead } = await file.handle.read(buffer, filled, buffer.length - filled);
              if (bytesRead === 0) break;
              filled += bytesRead;
            }
            return buffer.toString("utf8", 0, filled);
          },
          catch: (cause) => new HtmlRenderFileError({ path: filePath, cause }),
        });
      }),
    );
    return HTML_DOCUMENT_START.test(html) ? html : yield* unreadable;
  });

  const readSource = (input: HtmlRenderSource) =>
    "path" in input ? readPageFile(input.path) : Effect.succeed(input.html);

  // The bootstrap goes in first so its head scan never runs over inlined image data.
  const inline = (html: string, localImages: boolean) =>
    inlineLocalImages(injectHtmlRenderBootstrap(html), localImages).pipe(
      Effect.provideContext(services),
    );

  const prepare = Effect.fn("HtmlRender.prepare")(function* (html: string, localImages: boolean) {
    yield* rejectViewportHeight(html);
    const inlined = yield* inline(html, localImages);
    if (inlined.missing.length > 0) {
      return yield* new HtmlRenderImagesNotFoundError({ paths: inlined.missing });
    }
    return inlined.html;
  });

  const publish = Effect.fn("HtmlRender.publish")(function* (
    input: HtmlRenderSource & {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly height: number;
      readonly localImages: boolean;
    },
  ) {
    const source = yield* readSource(input);
    const html = yield* prepare(source, input.localImages);
    // The `-html` id suffix makes the asset route serve it as a sandboxed text/html document.
    const attachmentId = createAttachmentId(input.threadId, "html");
    const filePath =
      attachmentId === null
        ? null
        : resolveAttachmentRelativePath({
            attachmentsDir: config.attachmentsDir,
            relativePath: `${attachmentId}.html`,
          });
    if (attachmentId === null || filePath === null) {
      return yield* new HtmlRenderStoreError({ cause: new Error("Invalid thread id.") });
    }
    const baseReference: HtmlRenderReference = {
      attachmentId,
      title: input.title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "HTML",
      height: clampHtmlRenderHeight(input.height),
    };
    return yield* fileSystem.writeFileString(filePath, html).pipe(
      Effect.mapError((cause) => new HtmlRenderStoreError({ cause })),
      Effect.uninterruptible,
      Effect.andThen(measure(html)),
      Effect.tap((measured) =>
        measured?.text
          ? fileSystem.writeFileString(extractedTextPath(filePath), measured.text).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not save HTML render text for Find.", {
                  attachmentId,
                  cause,
                }),
              ),
            )
          : Effect.void,
      ),
      Effect.andThen((measured) => {
        const reference: HtmlRenderReference = {
          ...baseReference,
          ...(measured === undefined ? {} : { heights: measured.heights }),
        };
        return mcpSessions
          .recordHtmlRender(
            input.threadId,
            {
              html: source,
              path: "path" in input ? input.path : undefined,
              title: input.title,
              height: input.height,
            },
            reference,
          )
          .pipe(Effect.as(reference));
      }),
      // An interrupted publish must leave neither an attachment nor a recoverable reference.
      Effect.onError(() =>
        Effect.all(
          [
            removeAttachmentFiles(fileSystem, filePath).pipe(Effect.ignore),
            mcpSessions.takeHtmlRender(input.threadId, input, baseReference).pipe(Effect.ignore),
          ],
          { discard: true },
        ),
      ),
    );
  });

  const threadPagePath = (threadId: ThreadId) => {
    const attachmentId = threadPageAttachmentId(threadId);
    const filePath =
      attachmentId === null
        ? null
        : resolveAttachmentRelativePath({
            attachmentsDir: config.attachmentsDir,
            relativePath: `${attachmentId}.html`,
          });
    return attachmentId === null || filePath === null
      ? Effect.fail(new HtmlRenderStoreError({ cause: new Error("Invalid thread id.") }))
      : Effect.succeed({ attachmentId, filePath });
  };

  // The source the agent wrote, before the theme and inlined images, sits in the attachment's
  // text sidecar, which every attachment cleanup already removes with the page.
  const readSidecar = (path: string) =>
    fileSystem.readFileString(path).pipe(
      Effect.map((source): string | undefined => source),
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound"
            ? Effect.undefined
            : Effect.fail(new HtmlRenderStoreError({ cause: error })),
      }),
    );
  const readPageSource = (filePath: string) => readSidecar(`${filePath}.txt`);

  const applyEdits = Effect.fn("HtmlRender.applyEdits")(function* (
    source: string | undefined,
    edits: ReadonlyArray<ThreadPageEdit>,
  ) {
    if (source === undefined) {
      return yield* new ThreadPageEditError({ edit: 0, reason: "no-page" });
    }
    let html = source;
    for (const [edit, { oldText, newText }] of edits.entries()) {
      const at = oldText.length === 0 ? -1 : html.indexOf(oldText);
      if (at === -1) return yield* new ThreadPageEditError({ edit, reason: "not-found" });
      if (html.indexOf(oldText, at + 1) !== -1) {
        return yield* new ThreadPageEditError({ edit, reason: "ambiguous" });
      }
      html = html.slice(0, at) + newText + html.slice(at + oldText.length);
    }
    return html;
  });

  // Viewers read these files while they are replaced, so swap each in whole.
  // Windows refuses to rename over a file a viewer is still streaming, so after a few tries write
  // the bytes in place: a reader mid-stream may then see a mixed page, but the write lands.
  const replaceFile = (threadId: ThreadId, filePath: string, content: string) => {
    // Writes to one page file are serialized by pageLock, so one fixed temp name per file is enough.
    // A longer suffix pushed the name past the 255-character limit Windows puts on one file name.
    const tempPath = `${filePath}.tmp`;
    return fileSystem.writeFileString(tempPath, content).pipe(
      Effect.andThen(
        fileSystem.rename(tempPath, filePath).pipe(
          Effect.retry({ times: 4, schedule: Schedule.spaced("50 millis") }),
          Effect.catch(() =>
            fileSystem
              .writeFileString(filePath, content)
              .pipe(Effect.andThen(fileSystem.remove(tempPath, { force: true }))),
          ),
        ),
      ),
      Effect.onError(() => fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
      Effect.mapError((cause) => new HtmlRenderStoreError({ cause })),
    );
  };

  // A parent and its subagent may edit one page at once; serialize per page so neither edit is lost.
  const pageWrites = new Map<string, Semaphore.Semaphore>();
  const pageLock = (filePath: string) => {
    let lock = pageWrites.get(filePath);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      pageWrites.set(filePath, lock);
    }
    return lock;
  };

  const externalizeThreadPageMedia = Effect.fn("HtmlRender.externalizeThreadPageMedia")(function* (
    html: string,
    threadId: ThreadId,
    localImages: boolean,
  ) {
    const refs = findManagedMedia(html);
    if (refs.length === 0) return html;
    if (!localImages) {
      return yield* new HtmlRenderLocalImagesDeniedError({
        paths: [...new Set(refs.map((ref) => ref.path))],
      });
    }
    const resolved = new Map<string, string>();
    const missing: Array<string> = [];
    for (const uniquePath of new Set(refs.map((ref) => ref.path))) {
      let matchedPath: string | undefined;
      for (const candidate of filePathCandidatesFor(uniquePath)) {
        const info = yield* fileSystem.stat(candidate).pipe(Effect.option);
        if (Option.isSome(info) && info.value.type === "File") {
          const size = Number(info.value.size);
          if (size > MAX_MANAGED_MEDIA_BYTES) {
            return yield* new HtmlRenderImageTooLargeError({ path: uniquePath, sizeBytes: size });
          }
          matchedPath = candidate;
          break;
        }
      }
      if (matchedPath === undefined) {
        missing.push(uniquePath);
        continue;
      }
      const bytes = yield* fileSystem
        .stream(matchedPath, { bytesToRead: MAX_MANAGED_MEDIA_BYTES + 1 })
        .pipe(Stream.mkUint8Array, Effect.option);
      if (Option.isNone(bytes) || !isManagedMediaBytes(bytes.value)) {
        missing.push(uniquePath);
        continue;
      }
      if (bytes.value.byteLength > MAX_MANAGED_MEDIA_BYTES) {
        return yield* new HtmlRenderImageTooLargeError({
          path: uniquePath,
          sizeBytes: bytes.value.byteLength,
        });
      }
      const ext = uniquePath.slice(uniquePath.lastIndexOf(".") + 1).toLowerCase();
      const digest = NodeCrypto.createHash("sha256")
        .update(threadId)
        .update("\0")
        .update(bytes.value)
        .digest("hex");
      const attachmentId = managedMediaAttachmentId(threadId, digest, ext);
      if (attachmentId === null) continue;
      const destPath = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: `${attachmentId}.${ext}`,
      });
      if (destPath === null) continue;
      const exists = yield* fileSystem.exists(destPath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) {
        yield* fileSystem
          .writeFile(destPath, bytes.value)
          .pipe(Effect.mapError((cause) => new HtmlRenderStoreError({ cause })));
      }
      resolved.set(uniquePath, `${THREAD_PAGE_MEDIA_SCHEME}${attachmentId}`);
    }
    if (missing.length > 0) {
      return yield* new HtmlRenderImagesNotFoundError({ paths: missing });
    }
    const parts: Array<string> = [];
    let cursor = 0;
    for (const ref of refs) {
      const replacement = resolved.get(ref.path);
      if (replacement === undefined) continue;
      parts.push(html.slice(cursor, ref.start), replacement);
      cursor = ref.end;
    }
    parts.push(html.slice(cursor));
    return parts.join("");
  });

  const publishThreadPage = Effect.fn("HtmlRender.publishThreadPage")(function* (
    input: ThreadPageSource & {
      readonly threadId: ThreadId;
      readonly localImages: boolean;
      readonly validateV2?: boolean | undefined;
      readonly baseRevision?: string | undefined;
    },
  ) {
    const { attachmentId, filePath } = yield* threadPagePath(input.threadId);
    return yield* pageLock(filePath).withPermits(1)(
      Effect.gen(function* () {
        const existingSource = yield* readPageSource(filePath);
        const existingRevision =
          existingSource === undefined ? undefined : threadPageRevision(existingSource);
        if (input.baseRevision !== undefined && existingRevision !== input.baseRevision) {
          return yield* new ThreadPageRevisionConflictError({
            expected: input.baseRevision,
            actual: existingRevision,
          });
        }
        const source =
          "edits" in input
            ? yield* applyEdits(existingSource, input.edits)
            : yield* readSource(input);
        const sourceBytes = Buffer.byteLength(source);
        if (sourceBytes > MAX_THREAD_PAGE_SOURCE_BYTES) {
          return yield* new ThreadPageEditError({ edit: 0, reason: "too-large" });
        }
        const validation = validateThreadPageSource(source, {
          requireV2: input.validateV2 === true && existingSource === undefined,
        });
        if (input.validateV2 === true && validation.errors.length > 0) {
          return yield* new ThreadPageValidationError({ errors: validation.errors });
        }
        const revision = threadPageRevision(source);
        const hasLocalRefs =
          findLocalImages(source).length > 0 || findManagedMedia(source).length > 0;
        const renderedUpToDate =
          existingSource === source && !hasLocalRefs
            ? yield* Effect.gen(function* () {
                const [sourceStat, renderedStat] = yield* Effect.all([
                  fileSystem.stat(`${filePath}.txt`),
                  fileSystem.stat(filePath),
                ]);
                const sourceMtime = Option.getOrUndefined(sourceStat.mtime)?.getTime();
                const renderedMtime = Option.getOrUndefined(renderedStat.mtime)?.getTime();
                return (
                  renderedStat.type === "File" &&
                  renderedStat.size > BigInt(0) &&
                  (sourceMtime === undefined ||
                    renderedMtime === undefined ||
                    renderedMtime >= sourceMtime)
                );
              }).pipe(Effect.orElseSucceed(() => false))
            : false;
        if (existingSource === source && !hasLocalRefs && renderedUpToDate) {
          return {
            attachmentId,
            revision,
            changed: false,
            ...(validation.diagnostics.length === 0 ? {} : { diagnostics: validation.diagnostics }),
          };
        }
        const mediaManifestPath = `${filePath}${THREAD_PAGE_MEDIA_SUFFIX}`;
        const previousMediaIds = parseThreadPageMediaManifest(
          yield* readSidecar(mediaManifestPath),
        );
        const compiled = yield* compileThreadPage(source);
        const mediaProcessed =
          validation.version === "v2"
            ? yield* externalizeThreadPageMedia(compiled, input.threadId, input.localImages)
            : compiled;
        const html = yield* prepare(mediaProcessed, input.localImages);
        const finalValidation = validateThreadPageSource(source, {
          requireV2: false,
          compiledBytes: Buffer.byteLength(html),
        });
        const threadPrefix = threadPageAttachmentPrefix(attachmentId);
        const nextMediaIds = extractManagedMediaIds(html, threadPrefix);
        // Source first: if the page swap then fails, the next write rebuilds it from the source.
        yield* replaceFile(input.threadId, `${filePath}.txt`, source).pipe(
          Effect.andThen(replaceFile(input.threadId, filePath, html)),
          Effect.andThen(
            nextMediaIds.length > 0
              ? replaceFile(
                  input.threadId,
                  mediaManifestPath,
                  formatThreadPageMediaManifest(nextMediaIds),
                )
              : fileSystem
                  .remove(mediaManifestPath, { force: true })
                  .pipe(Effect.mapError((cause) => new HtmlRenderStoreError({ cause }))),
          ),
          Effect.uninterruptible,
        );
        if (previousMediaIds.length > 0 && threadPrefix !== null) {
          const retained = new Set(nextMediaIds);
          const lowerPrefix = `${threadPrefix.toLowerCase()}-`;
          const staleIds = previousMediaIds.filter(
            (id) => !retained.has(id) && id.toLowerCase().startsWith(lowerPrefix),
          );
          yield* Effect.forEach(
            staleIds,
            (staleId) => {
              const stalePath = resolveAttachmentPathById({
                attachmentsDir: config.attachmentsDir,
                attachmentId: staleId,
              });
              return stalePath === null
                ? Effect.void
                : removeAttachmentFiles(fileSystem, stalePath).pipe(Effect.ignore);
            },
            { discard: true, concurrency: 4 },
          );
        }
        return {
          attachmentId,
          revision,
          changed: true,
          ...(finalValidation.diagnostics.length === 0
            ? {}
            : { diagnostics: finalValidation.diagnostics }),
        };
      }),
    );
  });

  const readThreadPage = Effect.fn("HtmlRender.readThreadPage")(function* (threadId: ThreadId) {
    const { filePath } = yield* threadPagePath(threadId);
    return yield* readPageSource(filePath);
  });

  const modifyThreadPageState = Effect.fn("HtmlRender.modifyThreadPageState")(function* <A>(
    threadId: ThreadId,
    change: (current: {
      readonly state: string | undefined;
      readonly source: string | undefined;
    }) => readonly [A, string | undefined],
  ) {
    const { filePath } = yield* threadPagePath(threadId);
    const statePath = `${filePath}${THREAD_PAGE_STATE_SUFFIX}`;
    return yield* pageLock(filePath).withPermits(1)(
      Effect.gen(function* () {
        const [result, next] = change({
          state: yield* readSidecar(statePath),
          source: yield* readPageSource(filePath),
        });
        if (next !== undefined) {
          yield* replaceFile(threadId, statePath, next).pipe(Effect.uninterruptible);
        }
        return result;
      }),
    );
  });

  const threadPageStates = Effect.gen(function* () {
    const names = yield* fileSystem.readDirectory(config.attachmentsDir);
    const states = yield* Effect.forEach(
      names.filter((name) => name.endsWith(`.html${THREAD_PAGE_STATE_SUFFIX}`)),
      (name) => readSidecar(path.join(config.attachmentsDir, name)),
    );
    return states.filter((state) => state !== undefined);
  }).pipe(Effect.mapError((cause) => new HtmlRenderStoreError({ cause })));

  const preview = Effect.fn("HtmlRender.preview")(function* (
    input: HtmlRenderSource & {
      readonly threadId?: ThreadId | undefined;
      readonly width?: number | undefined;
      readonly appearance?: ThemeAppearance | undefined;
      readonly localImages: boolean;
    },
  ) {
    const width = Math.min(
      MAX_PREVIEW_WIDTH,
      Math.max(MIN_PREVIEW_WIDTH, Math.round(input.width ?? HTML_RENDER_COLUMN_WIDTH)),
    );
    const viewerTheme =
      input.threadId === undefined ? undefined : threadViewers.previewTheme(input.threadId);
    const appearance = input.appearance ?? viewerTheme?.appearance ?? "dark";
    const source = yield* readSource(input);
    yield* rejectViewportHeight(source);
    const inlined = yield* inline(yield* compileThreadPage(source), input.localImages);
    const executable = yield* previewBrowser.executable;
    const baseTheme = htmlRenderTheme(
      appearance === "light" ? T3_CODE_LIGHT_THEME_COLORS : T3_CODE_DARK_THEME_COLORS,
      appearance,
      HTML_RENDER_MEASURE_FONTS,
    );
    const theme =
      viewerTheme?.appearance === appearance
        ? {
            appearance,
            variables: Object.fromEntries(
              Object.entries(baseTheme.variables).map(([key, value]) => [
                key,
                key === "--radius" || key.startsWith("--font-")
                  ? value
                  : (viewerTheme.colors[key] ?? value),
              ]),
            ),
          }
        : baseTheme;
    const screenshot = yield* launching(executable, (noSandbox) =>
      HeadlessChrome.captureHtmlScreenshot({
        executable,
        noSandbox,
        html: inlined.html,
        width,
        urlFragment: htmlRenderThemeFragment(theme),
        appearance,
      }).pipe(Effect.provideContext(services)),
    );
    const htmlBytes = Buffer.byteLength(inlined.html);
    const previewValidation = validateThreadPageSource(source, {
      requireV2: false,
      compiledBytes: htmlBytes,
      overflowX: screenshot.overflowX,
    });
    return {
      ...screenshot,
      width,
      htmlBytes,
      ...(inlined.missing.length === 0 ? {} : { missingImages: inlined.missing }),
      ...(previewValidation.diagnostics.length === 0
        ? {}
        : { diagnostics: previewValidation.diagnostics }),
    } satisfies HtmlPreview;
  });

  return HtmlRender.of({
    prepare,
    publish,
    publishThreadPage,
    readThreadPage,
    modifyThreadPageState,
    threadPageStates,
    preview,
  });
});

export const layer = Layer.effect(HtmlRender, make);
