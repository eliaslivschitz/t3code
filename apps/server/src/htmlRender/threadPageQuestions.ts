import { THREAD_PAGE_WHOLE_PAGE_ITEM_ID } from "@t3tools/contracts/threadPage";

import { decodeHtmlAttribute } from "../project/ProjectFaviconResolver.ts";

/** A marked item of a page that asks its reader to choose something. */
export interface ThreadPageQuestion {
  readonly itemId: string;
  /** The item's short name. */
  readonly label: string;
  /** The question in the page's own words. */
  readonly text: string;
  /**
   * In the words the page saves as the answer, so one given elsewhere selects the same control.
   * Empty only for a blocking item that takes just typed words.
   */
  readonly choices: ReadonlyArray<string>;
  /** The first line of a choice that says more under it, by the choice. */
  readonly titles: ReadonlyMap<string, string>;
  /** How many choices one answer takes; `mixed` holds several questions, which no one answer fits. */
  readonly takes: "one" | "several" | "mixed";
  /** The page comes with something chosen already. */
  readonly preset: boolean;
  /** Its author cannot go on without the answer. */
  readonly blocking: boolean;
}

interface Words {
  text: string;
  /** What came before its second line. */
  title?: string;
}

interface OpenItem {
  readonly itemId: string;
  readonly label: string;
  readonly headings: Map<"legend" | "heading", Words>;
  readonly choices: Array<() => string>;
  readonly titles: Map<string, string>;
  readonly groups: Set<string>;
  readonly blocking: boolean;
  preset: boolean;
}

interface OpenSelect {
  readonly item: OpenItem | null;
  readonly multiple: boolean;
  readonly options: Array<{
    readonly words: Words;
    readonly value: string | undefined;
    readonly selected: boolean;
    readonly disabled: boolean;
  }>;
}

const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_LABEL_CHARS = 200;
const MAX_QUESTION_CHARS = 500;
const NOT_MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|template|textarea|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const TAG = /<(\/?)([a-z][a-z0-9-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
const ATTRIBUTES_MATTER = /^(?:label|select|option|input)$/;
const NO_CONTENT = /^(?:input|img|br|hr|wbr|source|track|col|embed|area|base|link|meta)$/;
const HEADING = /^h[1-6]$/;

const squash = (text: string, max?: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

const readAttributes = (source: string) => {
  const attributes = new Map<string, string>();
  for (const [, name, double, single, bare] of source.matchAll(ATTRIBUTE)) {
    const key = name!.toLowerCase();
    if (attributes.has(key)) continue;
    attributes.set(key, decodeHtmlAttribute(double ?? single ?? bare ?? "", true));
  }
  return attributes;
};

const isTakenAway = (attributes: ReadonlyMap<string, string>) =>
  attributes.has("hidden") || /(?:^|;)\s*display\s*:\s*none/i.test(attributes.get("style") ?? "");

/**
 * The questions a page asks, in page order. It reads the page's own source, as the page script does
 * in the browser: a control belongs to the nearest marked element around it, and its label names it.
 * A question in a closed tab counts, one whose own element is hidden does not: that is how authors
 * retire one, and its reader could never answer it.
 */
export function readThreadPageQuestions(html: string): ReadonlyArray<ThreadPageQuestion> {
  // Without a control to choose with, or a mark, there is nothing to walk the page for.
  if (!/data-t3-item/i.test(html)) return [];
  if (!/<select\b|radio|checkbox|data-t3-blocking/i.test(html)) return [];
  const source = html.replace(NOT_MARKUP, "");
  const items = new Map<string, OpenItem>();
  // `item` is null inside a marked element that asks nothing; its controls are not the outer item's.
  const open: Array<{ readonly tag: string; depth: number; readonly item: OpenItem | null }> = [];
  const labelsFor = new Map<string, Words>();
  let label: { readonly words: Words; readonly target: string | undefined } | undefined;
  let heading: { readonly tag: string; readonly words: Words } | undefined;
  let select: OpenSelect | undefined;
  let option: Words | undefined;

  const endSelect = () => {
    if (select?.item == null) return;
    const { item, multiple } = select;
    const options = select.options.map(({ words, value, selected, disabled }) => {
      const text = squash(words.text);
      return { text, chooses: (value ?? text) !== "", selected, disabled };
    });
    for (const { text, chooses } of options) if (chooses) item.choices.push(() => text);
    // A closed list always shows something: its first option, when none is marked.
    const shown = multiple
      ? options.filter(({ selected }) => selected)
      : [options.findLast(({ selected }) => selected) ?? options.find((one) => !one.disabled)];
    if (shown.some((candidate) => candidate?.chooses)) item.preset = true;
  };

  const start = (tag: string, attributes: ReadonlyMap<string, string>) => {
    const inner = open.findLast((element) => element.tag === tag);
    const mark = attributes.get("data-t3-item");
    if (mark !== undefined) {
      const asks =
        ITEM_ID.test(mark) &&
        mark !== THREAD_PAGE_WHOLE_PAGE_ITEM_ID &&
        !items.has(mark) &&
        !isTakenAway(attributes);
      const item: OpenItem | null = asks
        ? {
            itemId: mark,
            label: squash(attributes.get("data-t3-label") ?? "", MAX_LABEL_CHARS) || mark,
            headings: new Map(),
            choices: [],
            titles: new Map(),
            groups: new Set(),
            blocking: (attributes.get("data-t3-blocking") ?? "false") !== "false",
            preset: false,
          }
        : null;
      if (item !== null) items.set(mark, item);
      open.push({ tag, depth: 1, item });
    } else if (inner !== undefined && !NO_CONTENT.test(tag)) {
      inner.depth += 1;
    }
    const item = open.at(-1)?.item ?? null;
    if (tag === "label") label = { words: { text: "" }, target: attributes.get("for") };
    if (tag === "legend" || HEADING.test(tag)) {
      const words = { text: "" };
      const kind = tag === "legend" ? "legend" : "heading";
      heading = { tag, words };
      if (item !== null && !item.headings.has(kind)) item.headings.set(kind, words);
    }
    if (tag === "select") {
      const multiple = attributes.has("multiple");
      select = { item, multiple, options: [] };
      item?.groups.add(`${multiple ? "several" : "select"}:${item.groups.size}`);
    }
    if (tag === "option" && select !== undefined) {
      option = { text: "" };
      select.options.push({
        words: option,
        value: attributes.get("value"),
        selected: attributes.has("selected"),
        disabled: attributes.has("disabled"),
      });
    }
    const type = attributes.get("type")?.toLowerCase();
    if (tag === "input" && item !== null && (type === "radio" || type === "checkbox")) {
      const id = attributes.get("id");
      const around = label?.target === undefined || label.target === id ? label?.words : undefined;
      const spare = attributes.get("aria-label") || (attributes.get("value") ?? "on");
      item.groups.add(type === "radio" ? `radio:${attributes.get("name") ?? ""}` : "several:");
      if (attributes.has("checked")) item.preset = true;
      item.choices.push(() => {
        const words = around ?? (id === undefined ? undefined : labelsFor.get(id));
        const choice = squash(words?.text ?? "", MAX_LABEL_CHARS) || squash(spare, MAX_LABEL_CHARS);
        if (words?.title !== undefined) item.titles.set(choice, squash(words.title));
        return choice;
      });
    }
    if (mark !== undefined && NO_CONTENT.test(tag)) open.pop();
  };

  const end = (tag: string) => {
    if (tag === "option" || tag === "select") option = undefined;
    if (tag === "select") {
      endSelect();
      select = undefined;
    }
    if (heading?.tag === tag) heading = undefined;
    if (tag === "label" && label !== undefined) {
      const { target, words } = label;
      if (target !== undefined && !labelsFor.has(target)) labelsFor.set(target, words);
      label = undefined;
    }
    const at = open.findLastIndex((element) => element.tag === tag);
    if (at === -1) return;
    open[at]!.depth -= 1;
    // Whatever was left open inside it ends with it.
    if (open[at]!.depth === 0) open.length = at;
  };

  let read = 0;
  let closed = false;
  for (const match of source.matchAll(TAG)) {
    const [whole, slash, name, attributes] = match;
    const tag = name!.toLowerCase();
    const heard = [label?.words, heading?.words, option].filter((words) => words !== undefined);
    if (heard.length > 0) {
      const text = decodeHtmlAttribute(source.slice(read, match.index), true);
      const blank = text.trim() === "";
      // One element after another, as in "<b>Title</b> <span>More", is how a choice gets two lines.
      const nextLine = tag === "br" || (closed && slash === "" && blank);
      for (const words of heard) {
        if (!blank || words.text !== "") words.text += text;
        if (nextLine && words.text !== "") words.title ??= words.text;
      }
    }
    closed = slash === "/";
    read = match.index + whole.length;
    if (slash === "/") end(tag);
    else {
      // An image can carry megabytes in an attribute that nothing here asks about.
      const matters = ATTRIBUTES_MATTER.test(tag) || /\sdata-t3-item\b/i.test(attributes!);
      start(tag, matters ? readAttributes(attributes!) : new Map());
    }
  }

  return [...items.values()].flatMap((item) => {
    const { itemId, label, headings, choices, titles, groups, preset, blocking } = item;
    if (choices.length === 0 && !blocking) return [];
    const [group] = groups;
    const asked = squash(
      headings.get("legend")?.text || headings.get("heading")?.text || label,
      MAX_QUESTION_CHARS,
    );
    return [
      {
        itemId,
        label,
        // Beside its number or its place in the list, a heading often just repeats the label.
        text: asked.endsWith(label) ? label : asked,
        choices: choices.map((words) => words()),
        titles,
        takes: groups.size > 1 ? "mixed" : group?.startsWith("several") ? "several" : "one",
        preset,
        blocking,
      } satisfies ThreadPageQuestion,
    ];
  });
}
