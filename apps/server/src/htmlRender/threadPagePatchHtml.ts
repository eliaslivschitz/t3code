import type { ThreadPagePatch, ThreadPagePatchOp } from "@t3tools/contracts/threadPage";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";

const MAX_PATCH_HTML_CHARS = 8_000;
const MAX_STYLE_CHARS = 400;

// The concierge writes patches from page text and speech it was told to treat as data. The page
// already runs its author's scripts in an opaque origin, so this is a second fence: a patch may
// restyle and rewrite its own element, never run code, load a frame or reach outside the element.
const ALLOWED_TAGS = new Set(
  (
    "a abbr b blockquote br button caption code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i " +
    "input ins kbd label li mark ol option p pre q s select small span strong sub summary sup table " +
    "tbody td textarea tfoot th thead tr u ul"
  ).split(" "),
);
const VOID_TAGS = new Set(["br", "hr", "input"]);
/** Dropped with everything inside them. */
const OPAQUE_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "template",
  "svg",
  "math",
  "noscript",
  "title",
  "head",
  "frameset",
  "form",
]);
const ALLOWED_ATTRIBUTES = new Set([
  "class",
  "title",
  "dir",
  "lang",
  "hidden",
  "open",
  "checked",
  "disabled",
  "selected",
  "value",
  "name",
  "type",
  "for",
  "colspan",
  "rowspan",
  "href",
  "role",
  "placeholder",
  "rows",
  "start",
  "style",
]);
const INPUT_TYPES = new Set(["checkbox", "radio", "text", "number", "date", "range"]);
// Anything that takes a box out of its element's flow, or paints over what is outside it.
const BLOCKED_STYLE_PROPERTY =
  /^(?:position|inset(?:-.*)?|top|right|bottom|left|z-index|float|transform|translate|pointer-events|content|behavior|-moz-binding|animation.*|transition.*)$/;
const BLOCKED_STYLE_VALUE = /url\s*\(|expression\s*\(|javascript:|@import|[\\<>{}]/i;

const TAG = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/;
const ATTRIBUTE = /([^\s"'=<>/`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: String.fromCodePoint(0xa0),
  colon: ":",
  semi: ";",
  lpar: "(",
  rpar: ")",
  sol: "/",
  bsol: String.fromCodePoint(0x5c),
  tab: String.fromCodePoint(9),
  newline: String.fromCodePoint(10),
};

/**
 * A browser decodes character references before it reads an attribute, with or without the
 * closing semicolon, so `&#59` is a `;` to it. Everything here is checked on the decoded text
 * and written back with `&` escaped, which leaves the browser nothing more to decode.
 */
const decodeEntities = (text: string) =>
  text.replace(
    /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]{2,8}));?/gi,
    (whole, hex, decimal, name) => {
      if (name !== undefined) return NAMED_ENTITIES[String(name).toLowerCase()] ?? whole;
      const code = Number.parseInt(hex ?? decimal, hex === undefined ? 10 : 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );

const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (value: string) => escapeText(value).replace(/"/g, "&quot;");

function sanitizeStyle(style: string): string {
  return style
    .slice(0, MAX_STYLE_CHARS)
    .split(";")
    .flatMap((declaration) => {
      const at = declaration.indexOf(":");
      if (at < 1) return [];
      const property = declaration.slice(0, at).trim().toLowerCase();
      const value = declaration.slice(at + 1).trim();
      return /^[a-z-]+$/.test(property) &&
        !BLOCKED_STYLE_PROPERTY.test(property) &&
        value !== "" &&
        !BLOCKED_STYLE_VALUE.test(value)
        ? [`${property}:${value}`]
        : [];
    })
    .join(";");
}

/** The value to keep for an attribute, or undefined to drop it. */
function sanitizeAttribute(
  tag: string | undefined,
  rawName: string,
  rawValue: string,
): string | undefined {
  const name = rawName.toLowerCase();
  const allowed =
    ALLOWED_ATTRIBUTES.has(name) ||
    /^aria-[a-z]+$/.test(name) ||
    // The item id is what reactions and later patches are keyed by, so a patch may not move it.
    (/^data-[a-z0-9-]+$/.test(name) && name !== "data-t3-item");
  if (!allowed) return undefined;
  if (name === "style") {
    const style = sanitizeStyle(rawValue);
    return style === "" ? undefined : style;
  }
  if (name === "href") {
    // Written back by the URL parser, which encodes the spaces in a prompt; the check below drops them.
    if (promptLinkAppPath(rawValue) !== null) return new URL(rawValue).href;
    // Compared after removing what a browser ignores inside a scheme, so `java\tscript:` fails too.
    const compact = rawValue.replace(/[\u0000- ]/g, "");
    return /^(?:https?:|mailto:|t3-thread:|#)/i.test(compact) ? compact : undefined;
  }
  if (name === "type") {
    const type = rawValue.toLowerCase();
    if (tag === "input") return INPUT_TYPES.has(type) ? type : undefined;
    return tag === "button" ? "button" : undefined;
  }
  return rawValue;
}

interface Sanitized {
  readonly html: string;
  /** Whether the markup is exactly one element, which `replaceElement` needs. */
  readonly singleRoot: boolean;
}

/**
 * Rebuilds the markup from the tags and attributes it recognizes, so the output holds nothing
 * this file did not write. Unknown tags lose their tag and keep their text; unbalanced closing
 * tags are dropped and open ones closed, so a patch cannot close or continue its container.
 */
export function sanitizePatchHtml(input: string): Sanitized | undefined {
  if (input.length > MAX_PATCH_HTML_CHARS) return undefined;
  const out: Array<string> = [];
  const open: Array<string> = [];
  let roots = 0;
  let rootText = false;
  let rest = input;
  while (rest.length > 0) {
    const lt = rest.indexOf("<");
    const text = lt === -1 ? rest : rest.slice(0, lt);
    if (text.length > 0) {
      if (open.length === 0 && text.trim() !== "") rootText = true;
      out.push(escapeText(decodeEntities(text)));
      rest = rest.slice(text.length);
      continue;
    }
    if (rest.startsWith("<!--")) {
      const end = rest.indexOf("-->", 4);
      rest = end === -1 ? "" : rest.slice(end + 3);
      continue;
    }
    const match = TAG.exec(rest);
    if (match === null) {
      // A `<` that opens no tag, or a declaration: text if harmless, gone if it could be markup.
      const end = /^<[!?/]/.test(rest) ? rest.indexOf(">") : -1;
      if (end === -1) {
        if (open.length === 0) rootText = true;
        out.push("&lt;");
        rest = rest.slice(1);
      } else {
        rest = rest.slice(end + 1);
      }
      continue;
    }
    rest = rest.slice(match[0].length);
    const closing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    if (OPAQUE_TAGS.has(tag)) {
      if (closing) continue;
      const end = new RegExp(`</${tag}\\s*>`, "i").exec(rest);
      rest = end === null ? "" : rest.slice(end.index + end[0].length);
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      const at = open.lastIndexOf(tag);
      if (at === -1) continue;
      while (open.length > at) out.push(`</${open.pop()}>`);
      continue;
    }
    if (open.length === 0) roots += 1;
    const attributes: Array<string> = [];
    const seen = new Set<string>();
    for (const [, name = "", double, single, bare] of (match[3] ?? "").matchAll(ATTRIBUTE)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      const value = sanitizeAttribute(tag, key, decodeEntities(double ?? single ?? bare ?? ""));
      if (value === undefined) continue;
      seen.add(key);
      attributes.push(` ${key}="${escapeAttribute(value)}"`);
    }
    // A button with no type submits a form around it.
    if (tag === "button" && !seen.has("type")) attributes.push(' type="button"');
    out.push(`<${tag}${attributes.join("")}>`);
    if (!VOID_TAGS.has(tag)) open.push(tag);
  }
  while (open.length > 0) out.push(`</${open.pop()}>`);
  return { html: out.join(""), singleRoot: roots === 1 && !rootText };
}

const CLASS_NAME = /^[A-Za-z_][\w-]{0,63}$/;
const MAX_ATTRIBUTE_VALUE_CHARS = 400;

/** A patch the page may apply as is, or undefined when nothing safe is left of it. */
export function sanitizePatch(
  id: string,
  patch: {
    readonly itemId: string;
    readonly op: ThreadPagePatchOp;
    readonly html?: string | undefined;
    readonly name?: string | undefined;
    readonly value?: string | undefined;
  },
): ThreadPagePatch | undefined {
  const base = { id, itemId: patch.itemId, op: patch.op };
  switch (patch.op) {
    case "replaceInner":
    case "append":
    case "replaceElement": {
      const sanitized = patch.html === undefined ? undefined : sanitizePatchHtml(patch.html);
      if (sanitized === undefined) return undefined;
      if (patch.op === "replaceElement" && !sanitized.singleRoot) return undefined;
      if (patch.op !== "replaceInner" && sanitized.html === "") return undefined;
      return { ...base, html: sanitized.html };
    }
    case "setAttr": {
      if (patch.name === undefined) return undefined;
      const name = patch.name.toLowerCase();
      const raw = patch.value ?? "";
      // Cut short, a prompt link would still open, with part of its prompt missing.
      const isPromptLink = name === "href" && promptLinkAppPath(raw) !== null;
      if (isPromptLink && raw.length > MAX_PATCH_HTML_CHARS) return undefined;
      const value = sanitizeAttribute(
        undefined,
        name,
        isPromptLink ? raw : raw.slice(0, MAX_ATTRIBUTE_VALUE_CHARS),
      );
      return value === undefined ? undefined : { ...base, name, value };
    }
    case "addClass":
    case "removeClass": {
      const name = patch.value ?? patch.name ?? "";
      return CLASS_NAME.test(name) ? { ...base, value: name } : undefined;
    }
  }
}
