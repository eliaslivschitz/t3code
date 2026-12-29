import { describe, expect, it } from "vite-plus/test";
import {
  estimateMemoryTokens,
  formatMemoryContextBlock,
  fuseMemoryCandidates,
  memoriesNearMessage,
  MEMORY_CONTEXT_MAX_BYTES,
  MEMORY_CONTEXT_MAX_TOKENS,
  normalizeMemoryTextKey,
  truncateUtf8Safe,
  type LocalMemoryItem,
} from "./fusion.ts";

describe("fusion", () => {
  const localActiveV2: LocalMemoryItem = {
    id: "mem_v2",
    sourceRef: "t3:memory:pref1",
    version: 2,
    kind: "preference",
    text: "לענות בעברית תמציתית ובלי הקדמות",
    textKey: normalizeMemoryTextKey("לענות בעברית תמציתית ובלי הקדמות"),
    projectId: null,
    status: "active",
    createdAt: "2026-12-04T10:05:00Z",
  };
  const localSupersededV1: LocalMemoryItem = {
    id: "mem_v1",
    sourceRef: "t3:memory:pref1",
    version: 1,
    kind: "preference",
    text: "לענות באנגלית ארוכה",
    textKey: normalizeMemoryTextKey("לענות באנגלית ארוכה"),
    projectId: null,
    status: "superseded",
    createdAt: "2026-12-04T10:00:00Z",
  };
  const localForgotten: LocalMemoryItem = {
    id: "mem_dead",
    sourceRef: "t3:memory:dead",
    version: 1,
    kind: "note",
    text: "סוד שנשכח",
    textKey: normalizeMemoryTextKey("סוד שנשכח"),
    projectId: null,
    status: "forgotten",
    createdAt: "2026-12-04T09:00:00Z",
  };

  it("offers an old memory for correction when the message is about it", () => {
    const old = { ...localActiveV2, id: "old_abcd1234", text: "הדוח השבועי נשלח ביום ראשון" };
    const recent = Array.from({ length: 300 }, (_, index) => ({
      ...localActiveV2,
      id: `mem_${index}`,
      text: `הערה מספר ${index}`,
    }));
    for (const message of ["תשכח ממה שאמרתי על הדוח השבועי", "forget #old_abcd"]) {
      expect(memoriesNearMessage([...recent, old], message)).toContain(old);
    }
    expect(memoriesNearMessage([...recent, old], "הערה מספר").length).toBeLessThanOrEqual(60);
  });

  it("strips Hebrew niqqud and normalizes whitespace", () => {
    expect(normalizeMemoryTextKey("שָׁלוֹם   עוֹלָם")).toBe("שלום עולם");
  });

  it("deduplicates equal sourceRef across Honcho and Lobu, drops stale v1 and forgotten items", () => {
    const fused = fuseMemoryCandidates({
      localItems: [localActiveV2, localSupersededV1, localForgotten],
      currentProjectId: null,
      candidates: [
        {
          backend: "local",
          sourceRef: "t3:memory:pref1",
          version: 2,
          kind: "preference",
          text: localActiveV2.text,
          rank: 1,
          pinned: true,
        },
        {
          backend: "honcho",
          sourceRef: "t3:memory:pref1",
          version: 2,
          kind: "preference",
          text: localActiveV2.text,
          rank: 1,
        },
        {
          backend: "lobu",
          sourceRef: "t3:memory:pref1",
          version: 2,
          kind: "preference",
          text: localActiveV2.text,
          rank: 1,
        },
        // Stale v1 from a lagging backend must be dropped
        {
          backend: "honcho",
          sourceRef: "t3:memory:pref1",
          version: 1,
          kind: "preference",
          text: localSupersededV1.text,
          rank: 2,
        },
        // Forgotten item from either backend (keyed or unkeyed) must be dropped
        {
          backend: "lobu",
          sourceRef: "t3:memory:dead",
          version: 1,
          text: localForgotten.text,
          rank: 2,
        },
        {
          backend: "honcho",
          sourceRef: null,
          version: null,
          text: "סוד שנשכח",
          rank: 3,
        },
        // Genuine external unkeyed hit from both engines dedups once and gets RRF boost
        {
          backend: "honcho",
          sourceRef: null,
          version: null,
          text: "פלטת הצבעים המאושרת היא כחול עמוק וקרם חם",
          rank: 2,
        },
        {
          backend: "lobu",
          sourceRef: null,
          version: null,
          text: "פלטת הצבעים המאושרת היא כחול עמוק וקרם חם",
          rank: 2,
        },
      ],
    });

    expect(fused).toHaveLength(2);
    expect(fused[0]?.sourceRef).toBe("t3:memory:pref1");
    expect(fused[0]?.version).toBe(2);
    expect(fused[0]?.backends).toEqual(expect.arrayContaining(["local", "honcho", "lobu"]));
    expect(fused[1]?.text).toBe("פלטת הצבעים המאושרת היא כחול עמוק וקרם חם");
    expect(fused[1]?.backends).toEqual(expect.arrayContaining(["honcho", "lobu"]));
  });

  it("enforces UTF-8 byte ceiling (<= 3,200) and token ceiling (<= 500) without splitting Hebrew code points", () => {
    const longHebrew = "אליאס מעדיף עבודה ממוקדת וברורה בעברית ".repeat(80);
    const clipped = truncateUtf8Safe(longHebrew, 120);
    expect(Buffer.byteLength(clipped, "utf8")).toBeLessThanOrEqual(120);
    expect(clipped.endsWith("…")).toBe(true);
    expect(clipped.includes("\uFFFD")).toBe(false);

    const items = Array.from({ length: 20 }, (_, i) => ({
      key: `k${i}`,
      id: `mem_${i}`,
      sourceRef: `t3:memory:${i}`,
      version: 1,
      kind: "note" as const,
      text: `החלטה מספר ${i}: ` + "טקסט עברי ארוך לצורך בדיקת תקציב בתים וטוקנים ".repeat(4),
      backends: ["local" as const],
      score: 1 / (60 + i + 1),
      pinned: i === 0,
    }));
    const block = formatMemoryContextBlock(items);
    expect(block.bytes).toBeLessThanOrEqual(MEMORY_CONTEXT_MAX_BYTES);
    expect(estimateMemoryTokens(block.text)).toBeLessThanOrEqual(MEMORY_CONTEXT_MAX_TOKENS);
    expect(block.included.length).toBeGreaterThan(0);
    expect(block.included.length).toBeLessThan(items.length);
  });

  it("caps verbose non-pinned remote items so a single Honcho snippet cannot crowd out structured Lobu decisions", () => {
    const fused = fuseMemoryCandidates({
      currentProjectId: null,
      localItems: [],
      candidates: [
        {
          backend: "honcho",
          sourceRef: null,
          version: null,
          kind: "note",
          text: "Verbose raw transcript message from Honcho ".repeat(40),
          rank: 1,
        },
        {
          backend: "lobu",
          sourceRef: null,
          version: null,
          kind: "decision",
          text: "Always deploy Android Plus updates through the paired release planner",
          rank: 1,
        },
      ],
    });
    expect(fused[0]?.kind).toBe("decision");
    const block = formatMemoryContextBlock(fused);
    expect(block.included).toHaveLength(2);
    expect(block.text).toContain("paired release planner");
    expect(block.text).toContain("…");
  });
});
