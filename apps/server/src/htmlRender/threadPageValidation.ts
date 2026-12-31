import { THREAD_PAGE_WHOLE_PAGE_ITEM_ID } from "@t3tools/contracts/threadPage";
import { findThreadPageMarkers } from "./threadPageAuthoring.ts";
import { readThreadPageQuestions } from "./threadPageQuestions.ts";

export interface ThreadPageValidationResult {
  readonly version: "v2" | "v1" | "custom";
  readonly mode: "document" | "hub" | "app";
  readonly errors: ReadonlyArray<string>;
  readonly diagnostics: ReadonlyArray<string>;
}

const NOT_MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const ITEM_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const STARTER_PLACEHOLDERS = [
  "[Outcome]",
  "[Goal]",
  "[Current state]",
  "[Verified as of]",
  "[Decision in a few words]",
  "[Question]",
  "[Whole answer]",
  "[Other whole answer]",
  "[Action and acceptance check]",
  "[Source and test result]",
];
const TECH_HEADING_PATTERN = /\b(?:[0-9a-f]{7,40}|vc\d{2,5})\b/i;
const MAX_DIAGNOSTICS = 6;
const HEAVY_HTML_BYTES = 1_048_576;

function maskOpaque(source: string): string {
  return source.replace(NOT_MARKUP, (chunk) => " ".repeat(chunk.length));
}

function readAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'<>]+))`, "i");
  const match = re.exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

export function validateThreadPageSource(
  source: string,
  options: {
    readonly requireV2: boolean;
    readonly compiledBytes?: number | undefined;
    readonly overflowX?: number | undefined;
  },
): ThreadPageValidationResult {
  const markers = findThreadPageMarkers(source);
  const errors: Array<string> = [];
  const diagnostics: Array<string> = [];

  const version: "v2" | "v1" | "custom" =
    markers.v2 !== -1 ? "v2" : markers.v1 !== -1 ? "v1" : "custom";

  if (markers.v1 !== -1 && markers.v2 !== -1) {
    errors.push(
      "Include only one page marker: remove <!--t3-page:v1--> when using <!--t3-page:v2-->.",
    );
  }

  const masked = maskOpaque(source);
  const mainTag = /<main\b[^>]*>/i.exec(masked)?.[0];
  const rawMode = mainTag ? readAttr(mainTag, "data-mode")?.toLowerCase() : undefined;
  const mode: "document" | "hub" | "app" =
    rawMode === "hub" || rawMode === "app" ? rawMode : "document";

  if (options.requireV2 && version !== "v2") {
    errors.push(
      'New thread pages must include <!--t3-page:v2--> in <head> and wrap content in <main class="t3-page" data-mode="document|hub|app">. Call thread_page_read to get a v2 starter.',
    );
  }

  if (version === "v2") {
    const htmlTag = /<html\b[^>]*>/i.exec(masked)?.[0];
    const lang = htmlTag ? readAttr(htmlTag, "lang")?.trim() : undefined;
    const dir = htmlTag ? readAttr(htmlTag, "dir")?.trim().toLowerCase() : undefined;
    if (!lang || !dir || !["rtl", "ltr", "auto"].includes(dir)) {
      errors.push(
        'Declare explicit lang and dir on <html> (for example <html lang="he" dir="rtl">).',
      );
    } else if (dir === "auto") {
      diagnostics.push(
        'Set an explicit dir="rtl" or dir="ltr" on <html> matching the reader\'s language.',
      );
    }

    const hasRootClass =
      /<[a-z][^<>]*\bclass\s*=\s*(?:"[^"]*\bt3-page\b[^"]*"|'[^']*\bt3-page\b[^']*')/i.test(masked);
    if (!hasRootClass) {
      errors.push('Wrap page content in <main class="t3-page">.');
    }

    const h1Count = [...masked.matchAll(/<h1(?:\s|>)/gi)].length;
    if (mode !== "app" && h1Count !== 1) {
      errors.push(`Use exactly one <h1> outcome heading (found ${h1Count}).`);
    } else if (mode === "app" && h1Count === 0 && !/<title\b[^>]*>[^<]+<\/title>/i.test(source)) {
      errors.push("App pages must include an accessible title or <h1> heading.");
    }

    const seenIds = new Set<string>();
    const missingLabels: Array<string> = [];
    for (const match of masked.matchAll(
      /<[a-z][^<>]*?\sdata-t3-item\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))[^<>]*>/gi,
    )) {
      const id = match[1] ?? match[2] ?? match[3] ?? "";
      if (!ITEM_ID_PATTERN.test(id) || id === THREAD_PAGE_WHOLE_PAGE_ITEM_ID) {
        errors.push(
          `Invalid data-t3-item id "${id}". Use 1–128 letters, digits or ._:- (never "page").`,
        );
        continue;
      }
      if (seenIds.has(id)) {
        errors.push(`Duplicate data-t3-item id "${id}". Every marked item must have a unique id.`);
        continue;
      }
      seenIds.add(id);
      if (!readAttr(match[0], "data-t3-label")?.trim()) {
        missingLabels.push(id);
      }
    }
    if (missingLabels.length > 0) {
      diagnostics.push(
        `Add data-t3-label to marked items: ${missingLabels.slice(0, 4).join(", ")}.`,
      );
    }

    // Check for preselected radio controls inside marked decision blocks.
    for (const match of masked.matchAll(
      /<(aside|section|article|div)\b([^<>]*\bdata-t3-item\s*=[^<>]*)>([\s\S]*?)<\/\1\s*>/gi,
    )) {
      if (/<input\b[^>]*type\s*=\s*(?:"radio"|'radio'|radio)[^>]*\bchecked\b/i.test(match[3]!)) {
        errors.push("Do not preselect radio choices inside data-t3-item decisions.");
        break;
      }
    }

    const foundPlaceholders = STARTER_PLACEHOLDERS.filter((token) => masked.includes(token));
    if (foundPlaceholders.length > 0) {
      errors.push(
        `Replace starter placeholders before publishing: ${foundPlaceholders.slice(0, 4).join(", ")}.`,
      );
    }
  } else {
    diagnostics.push("Legacy page format; when redesigning, upgrade to <!--t3-page:v2-->.");
  }

  const several = readThreadPageQuestions(source).filter(
    ({ blocking, takes }) => blocking && takes === "mixed",
  );
  if (several.length > 0) {
    diagnostics.push(
      `The chat cannot ask a data-t3-blocking element that holds several questions: ${several.map(({ itemId }) => itemId).join(", ")}. Give each question its own data-t3-item.`,
    );
  }

  // Advisory quality diagnostics (never block legitimate content).
  const headings = [...masked.matchAll(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/gi)].map((m) =>
    m[1]!
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (headings.some((text) => TECH_HEADING_PATTERN.test(text))) {
    diagnostics.push("Avoid commit hashes or internal build codes in reader-facing headings.");
  }

  if (mode === "document") {
    const h2Count = [...masked.matchAll(/<h2(?:\s|>)/gi)].length;
    if (h2Count > 6) {
      diagnostics.push(
        `Found ${h2Count} top-level sections; group related items or switch to data-mode="hub" with tabs.`,
      );
    }
    const detailsCount = [...masked.matchAll(/<details(?:\s|>)/gi)].length;
    if (detailsCount > 12) {
      diagnostics.push(
        `Found ${detailsCount} collapsible details blocks; prefer a searchable data-t3-collection.`,
      );
    }
  }

  if (mode !== "app") {
    let customStyleBytes = 0;
    for (const m of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      customStyleBytes += Buffer.byteLength(m[1] ?? "");
    }
    if (customStyleBytes > 6_000) {
      diagnostics.push(
        "Large custom <style> block detected; prefer built-in t3-page:v2 component classes.",
      );
    }
  }

  if (options.compiledBytes !== undefined && options.compiledBytes > HEAVY_HTML_BYTES) {
    diagnostics.push(
      `Initial HTML is ${(options.compiledBytes / 1_048_576).toFixed(1)} MiB; keep media on-demand instead of inlining large clips.`,
    );
  }

  if (options.overflowX !== undefined && options.overflowX > 0) {
    diagnostics.push(
      `Measured horizontal overflow of ${options.overflowX}px; wrap wide tables in .t3-table-wrap and avoid fixed widths.`,
    );
  }

  return {
    version,
    mode,
    errors,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
  };
}
