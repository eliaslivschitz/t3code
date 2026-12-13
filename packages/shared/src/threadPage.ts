import type { ProjectScript, ProjectScriptIcon } from "@t3tools/contracts";

export const THREAD_PAGE_TOOL_NAME = "thread_page_update";
export const THREAD_PAGE_READ_TOOL_NAME = "thread_page_read";

export const THREAD_ATTACHMENT_SEGMENT_MAX_CHARS = 80;
export const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";

// Fixed per thread so every client can address the page without a wire field; the server
// serves it no-cache because its bytes change in place.
const THREAD_PAGE_UUID = "00000000-0000-4000-8000-746872656164";
const THREAD_PAGE_ID_SUFFIX = `-${THREAD_PAGE_UUID}-html`;

export function toSafeThreadAttachmentSegment(threadId: string): string | null {
  const segment = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, THREAD_ATTACHMENT_SEGMENT_MAX_CHARS)
    .replace(/[-_]+$/g, "");
  if (segment.length === 0) {
    return null;
  }
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

export function threadPageAttachmentId(threadId: string): string | null {
  const segment = toSafeThreadAttachmentSegment(threadId);
  return segment === null ? null : `${segment}${THREAD_PAGE_ID_SUFFIX}`;
}

export function isThreadPageAttachmentId(attachmentId: string): boolean {
  return attachmentId.toLowerCase().endsWith(THREAD_PAGE_ID_SUFFIX);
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
