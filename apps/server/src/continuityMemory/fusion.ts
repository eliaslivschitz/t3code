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

const localRelevanceScore = (
  item: LocalMemoryItem,
  queryTokens: ReadonlySet<string>,
  currentProjectId: string | null,
): number => {
  const itemTokens = tokenizeForMatch(item.text);
  let overlap = 0;
  for (const token of queryTokens) {
    if (itemTokens.has(token)) {
      overlap += 1;
      continue;
    }
    // Simple Hebrew prefix tolerance (ה/ו/ב/ל/מ/ש/כ)
    if (token.length >= 3 && itemTokens.has(token.slice(1))) {
      overlap += 0.8;
    }
  }
  const projectBoost = currentProjectId !== null && item.projectId === currentProjectId ? 0.25 : 0;
  return overlap + projectBoost;
};

/** Build local recall candidates: all active standing preferences pinned + top relevant decisions/notes. */
export const selectLocalRecallCandidates = (input: {
  readonly activeLocal: ReadonlyArray<LocalMemoryItem>;
  readonly queryTokens: ReadonlySet<string>;
  readonly currentProjectId: string | null;
}): ReadonlyArray<RecallCandidate> => {
  const localCandidates: RecallCandidate[] = [];
  let localRank = 1;
  for (const pref of input.activeLocal) {
    if (pref.kind !== "preference") continue;
    localCandidates.push({
      backend: "local",
      sourceRef: pref.sourceRef,
      version: pref.version,
      kind: pref.kind,
      text: pref.text,
      rank: localRank++,
      projectId: pref.projectId,
      pinned: true,
    });
  }
  const otherLocal = input.activeLocal
    .filter((item) => item.kind !== "preference")
    .map((item) => ({
      item,
      score: localRelevanceScore(item, input.queryTokens, input.currentProjectId),
    }))
    .filter((entry) => entry.score > 0 || input.queryTokens.size === 0)
    .sort((a, b) => b.score - a.score);
  for (const entry of otherLocal.slice(0, 8)) {
    localCandidates.push({
      backend: "local",
      sourceRef: entry.item.sourceRef,
      version: entry.item.version,
      kind: entry.item.kind,
      text: entry.item.text,
      rank: localRank++,
      projectId: entry.item.projectId,
    });
  }
  return localCandidates;
};

/**
 * Fuse local, Honcho, and Lobu hits with RRF + authoritative local-head filtering.
 * - Drops stale versions and forgotten tombstones (by sourceRef or normalized textKey).
 * - Deduplicates equal `(sourceRef, version)` across Honcho, Lobu, and local.
 * - Pins active owner preferences at the top so they apply even in an empty new thread.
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

    if (canonicalSource !== null) {
      if (forgottenSources.has(canonicalSource)) continue;
      const localActive = activeBySource.get(canonicalSource);
      if (localActive !== undefined) {
        if (canonicalVersion !== null && canonicalVersion < localActive.version) continue;
        canonicalVersion = localActive.version;
        canonicalText = localActive.text;
        canonicalKind = localActive.kind;
        canonicalId = localActive.id;
        if (localActive.kind === "preference") pinned = true;
      }
    }

    const textKey = normalizeMemoryTextKey(canonicalText);
    if (textKey.length === 0) continue;
    if (canonicalSource === null && inactiveTextKeys.has(textKey)) continue;

    // If an unkeyed remote hit matches an active local item's exact normalized text, merge into it.
    if (canonicalSource === null) {
      for (const localActive of activeBySource.values()) {
        if (localActive.textKey === textKey) {
          canonicalSource = localActive.sourceRef;
          canonicalVersion = localActive.version;
          canonicalText = localActive.text;
          canonicalKind = localActive.kind;
          canonicalId = localActive.id;
          if (localActive.kind === "preference") pinned = true;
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
  options: { readonly maxBytes?: number; readonly maxTokens?: number } = {},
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
  // Note: estimateMemoryTokens = ceil(utf8Bytes / 4), so maxTokens*4 bounds UTF-8 bytes too.
  const effectiveMaxBytes = Math.min(maxBytes, maxTokens * 4);

  const lines: string[] = [CONTEXT_HEADER];
  const included: FusedMemoryItem[] = [];
  let currentText = CONTEXT_HEADER;

  for (const item of items) {
    const tag = item.id !== null ? `[${item.kind} #${item.id.slice(0, 8)}]` : `[${item.kind}]`;
    const normalizedText = item.text.replace(/\s+/g, " ").trim();
    const boundedText =
      items.length > 1 && !item.pinned
        ? truncateUtf8Safe(normalizedText, MAX_SINGLE_ITEM_BYTES)
        : normalizedText;
    const candidateLine = `- ${tag} ${boundedText}`;
    const nextText = `${currentText}\n${candidateLine}`;
    if (
      Buffer.byteLength(nextText, "utf8") <= effectiveMaxBytes &&
      estimateMemoryTokens(nextText) <= maxTokens
    ) {
      lines.push(candidateLine);
      included.push(item);
      currentText = nextText;
      continue;
    }
    // If nothing has been included yet, fit a code-point-safe truncated first item.
    if (included.length === 0) {
      const prefix = `${currentText}\n- ${tag} `;
      const remaining = effectiveMaxBytes - Buffer.byteLength(prefix, "utf8");
      if (remaining > 24) {
        const clipped = truncateUtf8Safe(normalizedText, remaining);
        const line = `- ${tag} ${clipped}`;
        lines.push(line);
        included.push(item);
        currentText = `${currentText}\n${line}`;
      }
    }
    break;
  }

  if (included.length === 0) return { text: "", included: [], bytes: 0 };
  return {
    text: currentText,
    included,
    bytes: Buffer.byteLength(currentText, "utf8"),
  };
};
