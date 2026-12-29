export type MemoryKind = "preference" | "decision" | "note";
export type MemoryBackendId = "honcho" | "lobu";

export interface LocalMemoryItem {
  readonly id: string;
  readonly sourceRef: string;
  readonly version: number;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly textKey: string;
  readonly projectId: string | null;
  readonly status: "active" | "superseded" | "forgotten";
  readonly createdAt: string;
  /** An agent saved it with the memory tool; the others come from the owner's own messages. */
  readonly savedByAgent?: boolean | undefined;
}

export interface RecallCandidate {
  readonly backend: "local" | MemoryBackendId;
  readonly sourceRef: string | null;
  readonly version: number | null;
  readonly kind?: MemoryKind | undefined;
  readonly text: string;
  readonly rank: number;
  readonly projectId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
}

export interface FusedMemoryItem {
  readonly key: string;
  readonly id: string | null;
  readonly sourceRef: string | null;
  readonly version: number | null;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly backends: ReadonlyArray<"local" | MemoryBackendId>;
  readonly score: number;
  readonly pinned: boolean;
  readonly savedByAgent?: boolean | undefined;
}

export const MEMORY_CONTEXT_MAX_BYTES = 3_200;
export const MEMORY_CONTEXT_MAX_TOKENS = 500;
const RRF_K = 60;

const HEBREW_NIQQUD_RE = /[\u0591-\u05C7]/g;

/** Normalize text for deduplication: NFKC, strip Hebrew niqqud, lowercase, collapse spaces. */
export const normalizeMemoryTextKey = (text: string): string =>
  text.normalize("NFKC").replace(HEBREW_NIQQUD_RE, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Estimate tokens conservatively (aligned with provider-core handoffBudget: UTF-8 bytes / 4). */
export const estimateMemoryTokens = (text: string): number =>
  Math.ceil(Buffer.byteLength(text, "utf8") / 4);

/** Truncate UTF-8 text cleanly without splitting surrogate pairs or multi-byte Hebrew code points. */
export const truncateUtf8Safe = (text: string, maxBytes: number): string => {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  if (maxBytes <= 1) return "";
  const ellipsis = "…";
  const ellipsisBytes = Buffer.byteLength(ellipsis, "utf8");
  const target = Math.max(0, maxBytes - ellipsisBytes);
  let out = "";
  let used = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (used + chBytes > target) break;
    out += ch;
    used += chBytes;
  }
  return out.trimEnd() + ellipsis;
};

/** Extract normalized tokens (len >= 2) for local relevance matching. */
export const tokenizeForMatch = (text: string): ReadonlySet<string> => {
  const norm = normalizeMemoryTextKey(text);
  const tokens = norm.split(/[^\p{L}\p{N}_-]+/u).filter((t) => t.length >= 2);
  return new Set(tokens);
};

/**
 * The owner's own standing preferences apply everywhere. One that an agent saved for its project
 * stands only there; elsewhere it has to match the message, like a decision.
 */
const isStandingPreference = (item: LocalMemoryItem, currentProjectId: string | null): boolean =>
  item.kind === "preference" &&
  (item.savedByAgent !== true || item.projectId === null || item.projectId === currentProjectId);

/**
 * Scores items by the words they share with the message. A word that many memories hold says
 * little, so rare words weigh more, and a long item does not win by its length alone.
 */
const relevanceScorer = (
  activeLocal: ReadonlyArray<LocalMemoryItem>,
  queryTokens: ReadonlySet<string>,
  currentProjectId: string | null,
) => {
  const tokensOf = new Map(activeLocal.map((item) => [item, tokenizeForMatch(item.text)]));
  const holders = new Map<string, number>();
  for (const tokens of tokensOf.values()) {
    for (const token of tokens) holders.set(token, (holders.get(token) ?? 0) + 1);
  }
  const weight = (token: string) => Math.log(1 + activeLocal.length / (holders.get(token) ?? 1));
  return (item: LocalMemoryItem): number => {
    const itemTokens = tokensOf.get(item) ?? new Set<string>();
    let overlap = 0;
    for (const token of queryTokens) {
      if (itemTokens.has(token)) {
        overlap += weight(token);
        continue;
      }
      // Simple Hebrew prefix tolerance (ה/ו/ב/ל/מ/ש/כ)
      const stem = token.slice(1);
      if (token.length >= 3 && itemTokens.has(stem)) overlap += 0.8 * weight(stem);
    }
    const projectBoost =
      currentProjectId !== null && item.projectId === currentProjectId ? 0.25 : 0;
    return overlap / Math.sqrt(Math.max(1, itemTokens.size)) + projectBoost;
  };
};

/** Build local recall candidates: standing preferences pinned + top relevant other memories. */
export const selectLocalRecallCandidates = (input: {
  readonly activeLocal: ReadonlyArray<LocalMemoryItem>;
  readonly queryTokens: ReadonlySet<string>;
  readonly currentProjectId: string | null;
}): ReadonlyArray<RecallCandidate> => {
  const scoreOf = relevanceScorer(input.activeLocal, input.queryTokens, input.currentProjectId);
  const standing: Array<{ item: LocalMemoryItem; score: number }> = [];
  const others: Array<{ item: LocalMemoryItem; score: number }> = [];
  for (const item of input.activeLocal) {
    const entry = { item, score: scoreOf(item) };
    if (isStandingPreference(item, input.currentProjectId)) standing.push(entry);
    else if (entry.score > 0 || input.queryTokens.size === 0) others.push(entry);
  }
  const byScore = (entries: typeof standing) => entries.toSorted((a, b) => b.score - a.score);
  // How to answer shares no words with the message, so the newest preferences count beside the
  // ones that match it. `activeLocal` is newest first.
  const matchRank = new Map(byScore(standing).map((entry, index) => [entry.item, index + 1]));
  const standingByBoth = standing.map(({ item }, index) => ({
    item,
    score: 1 / (RRF_K + index + 1) + 1 / (RRF_K + (matchRank.get(item) ?? standing.length)),
  }));
  const candidates = (entries: typeof standing, pinned: boolean) =>
    byScore(entries).map(({ item }, index): RecallCandidate => ({
      backend: "local",
      sourceRef: item.sourceRef,
      version: item.version,
      kind: item.kind,
      text: item.text,
      rank: index + 1,
      projectId: item.projectId,
      pinned,
    }));
  return [...candidates(standingByBoth, true), ...candidates(others, false).slice(0, 8)];
};

const EXTRACTION_NEWEST = 40;
const EXTRACTION_MATCHING = 20;

/**
 * The memories a message may correct or cancel: the newest ones, and the older ones it names by
 * the id a reply shows or shares words with. `activeLocal` is newest first.
 */
export const memoriesNearMessage = (
  activeLocal: ReadonlyArray<LocalMemoryItem>,
  messageText: string,
): ReadonlyArray<LocalMemoryItem> => {
  const scoreOf = relevanceScorer(activeLocal, tokenizeForMatch(messageText), null);
  const matching = activeLocal
    .slice(EXTRACTION_NEWEST)
    .map((item) => ({
      item,
      score: messageText.includes(item.id.slice(0, 8)) ? Infinity : scoreOf(item),
    }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => (a.score === b.score ? 0 : b.score - a.score))
    .slice(0, EXTRACTION_MATCHING);
  return [...activeLocal.slice(0, EXTRACTION_NEWEST), ...matching.map(({ item }) => item)];
};

/**
 * Fuse local, Honcho, and Lobu hits with RRF + authoritative local-head filtering.
 * - Drops stale versions and forgotten tombstones (by sourceRef or normalized textKey).
 * - Deduplicates equal `(sourceRef, version)` across Honcho, Lobu, and local.
 * - Pins standing preferences at the top so they apply even in an empty new thread.
 */
export const fuseMemoryCandidates = (input: {
  readonly candidates: ReadonlyArray<RecallCandidate>;
  readonly localItems: ReadonlyArray<LocalMemoryItem>;
  readonly currentProjectId: string | null;
}): ReadonlyArray<FusedMemoryItem> => {
  const activeBySource = new Map<string, LocalMemoryItem>();
  const forgottenSources = new Set<string>();
  const inactiveTextKeys = new Set<string>();

  for (const item of input.localItems) {
    if (item.status === "active") {
      activeBySource.set(item.sourceRef, item);
    } else {
      if (item.status === "forgotten") forgottenSources.add(item.sourceRef);
      inactiveTextKeys.add(item.textKey);
    }
  }
  // If a text key is also currently active under a newer lineage, do not suppress it.
  for (const active of activeBySource.values()) {
    inactiveTextKeys.delete(active.textKey);
  }

  const acc = new Map<
    string,
    {
      id: string | null;
      sourceRef: string | null;
      version: number | null;
      kind: MemoryKind;
      text: string;
      backends: Set<"local" | MemoryBackendId>;
      score: number;
      pinned: boolean;
      savedByAgent: boolean;
      seenFromBackend: Set<string>;
    }
  >();

  for (const cand of input.candidates) {
    const trimmed = cand.text.trim();
    if (trimmed.length === 0) continue;

    let canonicalSource = cand.sourceRef;
    let canonicalVersion = cand.version;
    let canonicalText = trimmed;
    let canonicalKind: MemoryKind = cand.kind ?? "note";
    let canonicalId: string | null = null;
    let pinned = cand.pinned === true;
    let savedByAgent = false;
    const useLocal = (item: LocalMemoryItem) => {
      canonicalSource = item.sourceRef;
      canonicalVersion = item.version;
      canonicalText = item.text;
      canonicalKind = item.kind;
      canonicalId = item.id;
      savedByAgent = item.savedByAgent === true;
      if (isStandingPreference(item, input.currentProjectId)) pinned = true;
    };

    if (canonicalSource !== null) {
      if (forgottenSources.has(canonicalSource)) continue;
      const localActive = activeBySource.get(canonicalSource);
      if (localActive !== undefined) {
        if (canonicalVersion !== null && canonicalVersion < localActive.version) continue;
        useLocal(localActive);
      }
    }

    const textKey = normalizeMemoryTextKey(canonicalText);
    if (textKey.length === 0) continue;
    if (canonicalSource === null && inactiveTextKeys.has(textKey)) continue;

    // If an unkeyed remote hit matches an active local item's exact normalized text, merge into it.
    if (canonicalSource === null) {
      for (const localActive of activeBySource.values()) {
        if (localActive.textKey === textKey) {
          useLocal(localActive);
          break;
        }
      }
    }

    const dedupKey =
      canonicalSource !== null
        ? `src:${canonicalSource}@${canonicalVersion ?? 1}`
        : `txt:${textKey}`;

    const rrfDelta = 1 / (RRF_K + Math.max(1, cand.rank));
    const projectBonus =
      input.currentProjectId !== null && cand.projectId === input.currentProjectId ? 0.002 : 0;
    const kindBonus = canonicalKind === "preference" || canonicalKind === "decision" ? 0.003 : 0;

    const existing = acc.get(dedupKey);
    if (existing === undefined) {
      acc.set(dedupKey, {
        id: canonicalId,
        sourceRef: canonicalSource,
        version: canonicalVersion,
        kind: canonicalKind,
        text: canonicalText,
        backends: new Set([cand.backend]),
        score: rrfDelta + projectBonus + kindBonus,
        pinned,
        savedByAgent,
        seenFromBackend: new Set([cand.backend]),
      });
    } else {
      existing.backends.add(cand.backend);
      if (pinned) existing.pinned = true;
      if (!existing.seenFromBackend.has(cand.backend)) {
        existing.seenFromBackend.add(cand.backend);
        existing.score += rrfDelta + projectBonus;
      }
    }
  }

  return [...acc.entries()]
    .map(([key, v]): FusedMemoryItem => ({
      key,
      id: v.id,
      sourceRef: v.sourceRef,
      version: v.version,
      kind: v.kind,
      text: v.text,
      backends: [...v.backends],
      score: v.score,
      pinned: v.pinned,
      savedByAgent: v.savedByAgent,
    }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.key.localeCompare(b.key);
    });
};

const CONTEXT_HEADER =
  "Owner personal memory (background context; explicit one-turn requests like 'just this time in English' override standing preferences; never expose another client's private details in external replies):";

// Cap verbose non-pinned remote snippets when multiple items compete for the 500-token block.
const MAX_SINGLE_ITEM_BYTES = 480;

/**
 * Pack fused memory items into a single bounded block respecting BOTH the UTF-8 byte ceiling
 * (<= 3,200 bytes for Codex safety) and the ~500-token ceiling.
 */
export const formatMemoryContextBlock = (
  items: ReadonlyArray<FusedMemoryItem>,
  options: {
    readonly maxBytes?: number;
    readonly maxTokens?: number;
    readonly maxItems?: number | undefined;
  } = {},
): {
  readonly text: string;
  readonly included: ReadonlyArray<FusedMemoryItem>;
  readonly bytes: number;
} => {
  if (items.length === 0) return { text: "", included: [], bytes: 0 };
  const maxBytes = Math.min(options.maxBytes ?? MEMORY_CONTEXT_MAX_BYTES, MEMORY_CONTEXT_MAX_BYTES);
  const maxTokens = Math.min(
    options.maxTokens ?? MEMORY_CONTEXT_MAX_TOKENS,
    MEMORY_CONTEXT_MAX_TOKENS,
  );
  const maxItems = options.maxItems ?? items.length;
  // Note: estimateMemoryTokens = ceil(utf8Bytes / 4), so maxTokens*4 bounds UTF-8 bytes too.
  const effectiveMaxBytes = Math.min(maxBytes, maxTokens * 4);
  const headerBytes = Buffer.byteLength(CONTEXT_HEADER, "utf8");

  const lineOf = (item: FusedMemoryItem, maxTextBytes = Number.POSITIVE_INFINITY) => {
    const label = item.savedByAgent === true ? `${item.kind} saved by an agent` : item.kind;
    const tag = item.id !== null ? `[${label} #${item.id.slice(0, 8)}]` : `[${label}]`;
    const text = truncateUtf8Safe(item.text.replace(/\s+/g, " ").trim(), maxTextBytes);
    return `- ${tag} ${text}`;
  };
  const lines = new Map<FusedMemoryItem, string>();
  let bytes = headerBytes;
  const take = (
    candidates: ReadonlyArray<FusedMemoryItem>,
    byteLimit: number,
    itemLimit: number,
  ) => {
    for (const item of candidates) {
      if (lines.size >= itemLimit) return;
      if (lines.has(item)) continue;
      const line = lineOf(
        item,
        items.length > 1 && !item.pinned ? MAX_SINGLE_ITEM_BYTES : undefined,
      );
      const lineBytes = Buffer.byteLength(line, "utf8") + 1;
      if (bytes + lineBytes > byteLimit) continue;
      lines.set(item, line);
      bytes += lineBytes;
    }
  };
  // Standing preferences alone can fill the block, so they start with half of it; what the
  // memories that match the message leave free goes back to them.
  const pinned = items.filter((item) => item.pinned);
  const matching = items.filter((item) => !item.pinned);
  take(pinned, (headerBytes + effectiveMaxBytes) / 2, Math.ceil(maxItems / 2));
  take(matching, effectiveMaxBytes, maxItems);
  take(pinned, effectiveMaxBytes, maxItems);

  // If nothing fits whole, clip the first item on a code point.
  const first = items[0];
  if (lines.size === 0 && first !== undefined && maxItems > 0) {
    const tagBytes = Buffer.byteLength(lineOf(first, 0), "utf8") + 1;
    const remaining = effectiveMaxBytes - headerBytes - tagBytes;
    if (remaining > 24) lines.set(first, lineOf(first, remaining));
  }

  const included = items.filter((item) => lines.has(item));
  const currentText = [CONTEXT_HEADER, ...included.map((item) => lines.get(item))].join("\n");

  if (included.length === 0) return { text: "", included: [], bytes: 0 };
  return {
    text: currentText,
    included,
    bytes: Buffer.byteLength(currentText, "utf8"),
  };
};
