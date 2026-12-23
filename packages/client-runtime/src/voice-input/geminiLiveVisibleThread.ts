import { unified } from "unified";
import remarkParse from "remark-parse";
import {
  composerContextProviderTextForDisplay,
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { renderCodexDirectivesForCopy } from "@t3tools/shared/codexMarkdownDirectives";
import { resolveUserMessagePresentation } from "../userMessage.ts";

export type LiveThreadReader = () => readonly string[];

/** Who a row comes from. "user" is the caller alone: another agent can send a request too. */
export function liveMessageAuthor(message: Parameters<typeof resolveUserMessagePresentation>[0]) {
  const { attribution } = resolveUserMessagePresentation(message);
  if (attribution === null || attribution === "page") return message.role;
  return attribution === "agent" ? "another agent" : attribution;
}

export function visibleLiveMessage(
  message: Parameters<typeof resolveUserMessagePresentation>[0] & {
    attachments?: readonly { name?: string }[] | undefined;
  },
  body: "open" | "preview" | "unmeasured",
) {
  const presentation = resolveUserMessagePresentation(message);
  const display = composerFileLinksToPlainText(
    replaceComposerContextReferences(
      composerContextProviderTextForDisplay(stripAttachmentOnlyBootstrapPrompt(presentation.text)),
      (ref) => ref.label,
    ),
  );
  // oxlint-disable-next-line t3code/no-untranslated-copy -- the live voice model reads this label aloud and the owner asked for no translations
  if (presentation.attribution === "automation" && body !== "open") return "Scheduled task";
  const visible = display.replace(/<t3_context\b[^>]*>[\s\S]*?(?:<\/t3_context>|$)/giu, "");
  const text = displayMarkdownLinks(
    closedDetailsSummaries(renderCodexDirectivesForCopy(visible)),
  ).trim();
  const preview =
    body === "preview" ||
    (body === "unmeasured" &&
      (presentation.attribution === "agent" ||
        presentation.attribution === "automation" ||
        (message.role === "user" && (text.length > 240 || text.split("\n").length > 4))));
  const excerpt = preview ? text.split("\n", 1)[0]!.slice(0, 96) : text;
  const names = preview
    ? []
    : (message.attachments?.flatMap((a) => (a.name ? [a.name] : [])) ?? []);
  return [excerpt, ...names].filter(Boolean).join("\n");
}

// Unmounted rows have no disclosure state. A nested close must never reveal its parent's body.
function closedDetailsSummaries(text: string) {
  if (!/<details\b/i.test(text)) return text;
  let visible = "",
    depth = 0,
    cursor = 0;
  for (const tag of text.matchAll(/<(\/?)details\b[^>]*>/gi)) {
    if (!depth) visible += text.slice(cursor, tag.index);
    if (tag[1]) depth = Math.max(0, depth - 1);
    else if (depth++ === 0) {
      const rest = text.slice(tag.index + tag[0].length);
      visible += /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(rest)?.[1] ?? "";
    }
    cursor = tag.index + tag[0].length;
  }
  return depth ? visible : visible + text.slice(cursor);
}

const markdownParser = unified().use(remarkParse);
function displayMarkdownLinks(markdown: string) {
  if (!markdown.includes("]") && !markdown.includes("<")) return markdown;
  const root = markdownParser.parse(markdown);
  function visible(node: (typeof root)["children"][number]): string {
    if (node.type === "definition" || node.type === "html") return "";
    if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
    if ("children" in node) return node.children.map(visible).join("");
    return "value" in node ? node.value : "";
  }
  let text = "",
    cursor = 0;
  function visit(node: (typeof root)["children"][number]) {
    if (
      node.type === "link" ||
      node.type === "linkReference" ||
      node.type === "definition" ||
      node.type === "image" ||
      node.type === "imageReference" ||
      node.type === "html"
    ) {
      const start = node.position?.start.offset,
        end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        text += markdown.slice(cursor, start) + visible(node);
        cursor = end;
      }
    } else if ("children" in node) node.children.forEach(visit);
  }
  root.children.forEach(visit);
  return text + markdown.slice(cursor);
}
