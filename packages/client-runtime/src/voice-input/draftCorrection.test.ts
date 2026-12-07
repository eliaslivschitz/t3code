import { describe, expect, it } from "vite-plus/test";

import { acceptDraftEdits, replacementForRange, singleOwnedRange } from "./draftCorrection.ts";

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
});
