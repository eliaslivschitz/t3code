import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";

const MAX_EXTRACTION_TEXT_BYTES = 8_192;

const INJECTED_BLOCK_RE =
  /<(?:external_t3_memory|t3_memory|external_[A-Za-z0-9_.-]+)\b[^>]*>[\s\S]*?<\/(?:external_t3_memory|t3_memory|external_[A-Za-z0-9_.-]+)>/gi;

const SENDER_NOTE_LINE_RE = /^\[T3 Code:[^\]]*\]\s*/gm;

export interface OwnerMessageCandidate {
  readonly role?: string | undefined;
  readonly text: string;
  readonly createdBy?: string | undefined;
  readonly creationSource?: string | undefined;
  readonly scheduledTaskId?: string | undefined;
  readonly senderThreadId?: string | undefined;
  readonly linkedSender?: unknown | undefined;
  readonly delegatedCompletion?: unknown | undefined;
  readonly idleCompaction?: unknown | undefined;
  readonly context?: { readonly guest?: unknown | undefined } | undefined;
}

export interface OwnerThreadCandidate {
  readonly guestShare?: unknown | null | undefined;
  readonly lineage?: unknown;
  readonly creationSource?: string | null | undefined;
  readonly privacy?: unknown;
}

export const isOutsideOwnerMemory = (thread: OwnerThreadCandidate | undefined): boolean => {
  if (thread === undefined) return false;
  if (thread.privacy !== undefined) return true;
  if (thread.guestShare !== undefined && thread.guestShare !== null) return true;
  const lineageKind =
    typeof thread.lineage === "object" && thread.lineage !== null && "kind" in thread.lineage
      ? (thread.lineage as { readonly kind?: unknown }).kind
      : undefined;
  if (lineageKind === "subagent" && thread.creationSource === "provider") return true;
  return false;
};

/** Strip injected memory blocks and T3 sender-note banners before extraction. */
export const sanitizeOwnerMessageText = (raw: string): string =>
  raw.replace(INJECTED_BLOCK_RE, "").replace(SENDER_NOTE_LINE_RE, "").trim();

/**
 * Positive provenance check: only real owner messages from web/mobile/desktop count for
 * automatic preference/decision extraction. Rejects agent relays, delegations, scheduled tasks,
 * guest-attributed messages, subagents, slash commands, and injected blocks.
 */
export const isOwnerMemoryMessage = (
  message: OwnerMessageCandidate,
  thread: OwnerThreadCandidate | undefined,
): boolean => {
  if (isOutsideOwnerMemory(thread)) return false;
  if (message.role !== undefined && message.role !== "user") return false;
  if (message.createdBy !== "user") return false;
  if (message.creationSource !== "web" && message.creationSource !== "mobile") return false;
  if (message.scheduledTaskId !== undefined && message.scheduledTaskId !== null) return false;
  if (message.senderThreadId !== undefined && message.senderThreadId !== null) return false;
  if (message.linkedSender !== undefined && message.linkedSender !== null) return false;
  if (message.delegatedCompletion !== undefined && message.delegatedCompletion !== null)
    return false;
  if (message.idleCompaction !== undefined && message.idleCompaction !== null) return false;
  if (message.context?.guest !== undefined && message.context.guest !== null) return false;

  const trimmedRaw = message.text.trimStart();
  if (trimmedRaw.startsWith("/") || trimmedRaw.startsWith("$")) return false;
  if (/^\[T3 Code:\s*the agent in T3 thread/i.test(trimmedRaw)) return false;

  const cleaned = sanitizeOwnerMessageText(message.text);
  if (cleaned.length === 0) return false;
  if (Buffer.byteLength(cleaned, "utf8") > MAX_EXTRACTION_TEXT_BYTES) return false;
  return true;
};

export const isPersistedOwnerMessage = (
  message: OrchestrationV2ConversationMessage,
  thread: OrchestrationV2AppThread | undefined,
): boolean => isOwnerMemoryMessage(message, thread);
