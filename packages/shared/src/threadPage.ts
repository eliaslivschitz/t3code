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
