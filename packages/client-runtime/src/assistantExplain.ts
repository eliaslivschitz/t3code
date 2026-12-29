import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export interface AssistantExplainTarget {
  readonly messageId: string;
  readonly term: string;
  readonly contextSnippet?: string;
  readonly sideChatRef: ScopedThreadRef | null;
  readonly status: "starting" | "open" | "error";
  readonly error?: string;
}

export interface ExplainTurnItemLike {
  readonly item: {
    readonly type: string;
    readonly status?: string;
    readonly text?: string | null;
  };
}

/**
 * Extracts the latest assistant reply created after the forked side chat's first user message
 * (so the bubble displays the explanation, never the parent thread's forked history).
 */
export function latestSideChatExplainReply(
  items: ReadonlyArray<ExplainTurnItemLike>,
): { readonly text: string; readonly streaming: boolean } | null {
  let lastUserIndex = -1;
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]?.item.type === "user_message") {
      lastUserIndex = index;
    }
  }
  if (lastUserIndex === -1) return null;
  for (let index = items.length - 1; index > lastUserIndex; index -= 1) {
    const entry = items[index]?.item;
    if (entry?.type !== "assistant_message") continue;
    const text = typeof entry.text === "string" ? entry.text.trim() : "";
    if (!text) continue;
    return { text, streaming: entry.status === "in_progress" || entry.status === "running" };
  }
  return null;
}
