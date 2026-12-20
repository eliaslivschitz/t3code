import { describe, expect, it } from "vite-plus/test";

import { acceptDraftEdits, replacementForRange, singleOwnedRange } from "./draftCorrection.ts";
import { diffFromDraftEdits, wrapBidiIsolate } from "./draftCorrectionDiff.ts";

describe("draftCorrection", () => {
  it("keeps a single owned range and skips split ownership", () => {
    expect(singleOwnedRange([{ start: 2, end: 5 }])).toEqual({ start: 2, end: 5 });
    expect(singleOwnedRange([])).toBeNull();
    expect(
      singleOwnedRange([
        { start: 0, end: 2 },
        { start: 4, end: 6 },
      ]),
    ).toBeNull();
  });

  it("changes a Hebrew homophone and leaves the neighboring code word", () => {
    const text = "תבדוק עם ה־CI נכשל אחרי ה־merge";
    const range = { start: 0, end: text.length };
    const accepted = acceptDraftEdits({
      text,
      range,
      edits: [{ old: "עם", new: "אם" }],
    });
    expect(replacementForRange(text, range, accepted)).toBe("תבדוק אם ה־CI נכשל אחרי ה־merge");
    expect(
      acceptDraftEdits({
        text,
        range,
        edits: [{ old: "CI", new: "ci" }],
      }),
    ).toEqual([]);
  });

  it("repairs a typed token from the adjacent draft and refuses an intentional identifier", () => {
    const text = "The webhook now retries on 429. תעדכן את התיעוד של ה־wbehko";
    const start = text.indexOf("wbehko");
    const range = { start, end: start + "wbehko".length };
    const accepted = acceptDraftEdits({
      text,
      range,
      edits: [{ old: "wbehko", new: "webhook" }],
    });
    expect(replacementForRange(text, range, accepted)).toBe("webhook");

    const intentional = "אל תשנה את retyCount ב־src/rety.ts";
    expect(
      acceptDraftEdits({
        text: intentional,
        range: { start: 0, end: intentional.length },
        edits: [
          { old: "retyCount", new: "retryCount" },
          { old: "src/rety.ts", new: "src/retry.ts" },
        ],
      }),
    ).toEqual([]);
  });

  it("drops an edit under the caret, a second match, and a translation", () => {
    const text = "עם עם";
    expect(
      acceptDraftEdits({
        text,
        range: { start: 0, end: text.length },
        edits: [{ old: "עם", new: "אם" }],
      }),
    ).toEqual([]);
    expect(
      acceptDraftEdits({
        text: "עם",
        range: { start: 0, end: 2 },
        cursor: 1,
        edits: [{ old: "עם", new: "אם" }],
      }),
    ).toEqual([]);
    expect(
      acceptDraftEdits({
        text: "עם",
        range: { start: 0, end: 2 },
        edits: [{ old: "עם", new: "with" }],
      }),
    ).toEqual([]);
  });

  it("diffs Hebrew homophone replacement and reconstructs before and after losslessly", () => {
    const span = "תבדוק עם ה־CI/CD נכשל אחרי ה־merge";
    const edits = acceptDraftEdits({
      text: span,
      range: { start: 0, end: span.length },
      edits: [{ old: "עם", new: "אם" }],
    });
    const diff = diffFromDraftEdits(span, edits);
    expect(diff.mode).toBe("inline");
    expect(diff.changedCount).toBe(1);
    expect(diff.before).toBe(span);
    expect(diff.after).toBe("תבדוק אם ה־CI/CD נכשל אחרי ה־merge");
    expect(diff.segments.map((segment) => segment.before).join("")).toBe(diff.before);
    expect(diff.segments.map((segment) => segment.after).join("")).toBe(diff.after);
    expect(diff.segments.find((segment) => segment.kind !== "equal")).toEqual({
      kind: "replaced",
      before: "עם",
      after: "אם",
    });
  });

  it("classifies word join and split as merged with direction and preserves Hebrew marks", () => {
    const joinSpan = "נפגש בֵּית סֵפֶר מחר";
    const joinStart = joinSpan.indexOf("בֵּית סֵפֶר");
    const joinDiff = diffFromDraftEdits(joinSpan, [
      { start: joinStart, end: joinStart + "בֵּית סֵפֶר".length, replacement: "ביה״ס" },
    ]);
    expect(joinDiff.segments.find((segment) => segment.kind !== "equal")).toEqual({
      kind: "merged",
      direction: "join",
      before: "בֵּית סֵפֶר",
      after: "ביה״ס",
    });

    const splitSpan = "בדוק את הביה״ס עכשיו";
    const splitStart = splitSpan.indexOf("הביה״ס");
    const splitDiff = diffFromDraftEdits(splitSpan, [
      { start: splitStart, end: splitStart + "הביה״ס".length, replacement: "בית הספר" },
    ]);
    expect(splitDiff.segments.find((segment) => segment.kind !== "equal")).toEqual({
      kind: "merged",
      direction: "split",
      before: "הביה״ס",
      after: "בית הספר",
    });
  });

  it("classifies insertions, deletions, unsorted edits, and rewrites", () => {
    const span = "hello world";
    const diff = diffFromDraftEdits(span, [
      { start: span.length, end: span.length, replacement: " now" },
      { start: 0, end: 6, replacement: "" },
    ]);
    expect(diff.segments).toEqual([
      { kind: "deleted", before: "hello ", after: "" },
      { kind: "equal", before: "world", after: "world" },
      { kind: "inserted", before: "", after: " now" },
    ]);
    expect(diff.segments.map((segment) => segment.before).join("")).toBe(span);
    expect(diff.segments.map((segment) => segment.after).join("")).toBe("world now");

    const rewriteSpan = "אני רוצה ללכת הביתה";
    const rewriteDiff = diffFromDraftEdits(rewriteSpan, [
      { start: 0, end: rewriteSpan.length, replacement: "נלך הביתה עכשיו" },
    ]);
    expect(rewriteDiff.mode).toBe("rewritten");
    expect(rewriteDiff.segments).toEqual([
      {
        kind: "rewritten",
        before: "אני רוצה ללכת הביתה",
        after: "נלך הביתה עכשיו",
      },
    ]);
    const punctuationDiff = diffFromDraftEdits("hello comma world", [
      { start: 6, end: 11, replacement: "," },
    ]);
    expect(punctuationDiff.segments).toEqual([
      { kind: "equal", before: "hello ", after: "hello " },
      { kind: "replaced", before: "comma", after: "," },
      { kind: "equal", before: " world", after: " world" },
    ]);
  });

  it("wraps mixed-direction runs with Unicode FSI/PDI isolates", () => {
    expect(wrapBidiIsolate("CI/CD")).toBe("\u2068CI/CD\u2069");
  });
});
