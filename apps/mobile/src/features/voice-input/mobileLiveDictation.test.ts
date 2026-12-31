import { describe, expect, it } from "vite-plus/test";
import {
  applyMobileLiveUpdate,
  applyMobileReheard,
  cancelMobileLiveDictation,
  createMobileLiveDictationState,
  finishMobileLiveDictation,
} from "./mobileLiveDictation";

describe("mobileLiveDictation", () => {
  it("streams Hebrew/English updates, replaces initial selection, and finalizes cleanly", () => {
    let text = "Check old text please";
    let sel = { start: 6, end: 14 }; // "old text"
    let state = createMobileLiveDictationState(text, sel);

    let res = applyMobileLiveUpdate(state, { add: "", tentative: "שלום" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    sel = res.nextSelection;
    expect(text).toBe("Check שלום please");

    res = applyMobileLiveUpdate(state, { add: "שלום עולם", tentative: "hello" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    sel = res.nextSelection;
    expect(text).toBe("Check שלום עולם hello please");

    const done = finishMobileLiveDictation(state, "hello world", text, sel);
    expect(done.nextText).toBe("Check שלום עולם hello world please");
    expect(done.ownedSpans).toHaveLength(1);
    const owned = done.ownedSpans[0]!;
    expect(done.nextText.slice(owned.start, owned.end)).toBe("שלום עולם hello world");
  });

  it("reconciles user typing before and inside tentative phrases without clobbering edits", () => {
    let text = "Start ";
    let sel = { start: 6, end: 6 };
    let state = createMobileLiveDictationState(text, sel);

    let res = applyMobileLiveUpdate(state, { add: "", tentative: "תבדוק למה" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    sel = res.nextSelection;
    expect(text).toBe("Start תבדוק למה");

    // User prefixes "Note: " at index 0
    text = `Note: ${text}`;
    sel = { start: 6, end: 6 };

    // Hex revises tentative phrase; user's prefix and caret at 6 stay untouched
    res = applyMobileLiveUpdate(state, { add: "", tentative: "תבדוק למה זה" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    sel = res.nextSelection;
    expect(text).toBe("Note: Start תבדוק למה זה");
    expect(sel).toEqual({ start: 6, end: 6 });

    // User edits inside the tentative phrase ("למה" -> "מדוע")
    text = text.replace("למה", "מדוע");
    res = applyMobileLiveUpdate(state, { add: "", tentative: "תבדוק למה זה נתקע" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    // Late revision to the edited phrase must be dropped!
    expect(text).toBe("Note: Start תבדוק מדוע זה");

    // Once that phrase locks and a new phrase arrives, new phrase appends cleanly!
    res = applyMobileLiveUpdate(state, { add: "תבדוק למה זה", tentative: "עכשיו" }, text, sel);
    expect(res.nextText).toBe("Note: Start תבדוק מדוע זה עכשיו");
  });

  it("writes the next phrase when the one the user edited ended without words", () => {
    let text = "";
    let sel = { start: 0, end: 0 };
    let state = createMobileLiveDictationState(text, sel);
    const hear = (update: Parameters<typeof applyMobileLiveUpdate>[1]) => {
      const res = applyMobileLiveUpdate(state, update, text, sel);
      state = res.nextState;
      text = res.nextText;
      sel = res.nextSelection;
    };
    hear({ add: "", tentative: "מחר" });
    // The user changes an early guess, and then the recognizer takes that guess back.
    text = "מהר";
    hear({ add: "", tentative: "", unsaid: true });
    expect(text).toBe("מהר");
    hear({ add: "", tentative: "נלך" });
    hear({ add: "נלך לים", tentative: "" });
    expect(text).toBe("מהר נלך לים");
  });

  it("replaces only words that still stand as dictated, and not under the user's hands", () => {
    const { nextState, nextText } = applyMobileLiveUpdate(
      createMobileLiveDictationState("See ", { start: 4, end: 4 }),
      { add: "we meat at noon.", tentative: "by the" },
      "See ",
      { start: 4, end: 4 },
    );
    const first = [{ was: "we meat at noon.", text: "We will meet at noon." }];
    const inside = { start: 8, end: 8 };
    const waits = applyMobileReheard(nextState, first, nextText, inside);
    expect(waits).toMatchObject({ nextText, nextSelection: inside, missed: first });

    const placed = applyMobileReheard(waits.nextState, waits.missed, nextText, {
      start: nextText.length,
      end: nextText.length,
    });
    expect(placed).toMatchObject({ nextText: "See We will meet at noon. by the", missed: [] });
    // The dictation goes on where it was, and can still be taken back as a whole.
    const next = applyMobileLiveUpdate(
      placed.nextState,
      { add: "by the gait.", tentative: "" },
      placed.nextText,
      placed.nextSelection,
    );
    expect(next.nextText).toBe("See We will meet at noon. by the gait.");
    expect(next.nextSelection.start).toBe(next.nextText.length);
    expect(
      cancelMobileLiveDictation(next.nextState, next.nextText, next.nextSelection).nextText,
    ).toBe("See ");

    const edited = next.nextText.replace("gait", "gates");
    const second = [{ was: "by the gait.", text: "By the gate." }];
    expect(applyMobileReheard(next.nextState, second, edited, next.nextSelection)).toMatchObject({
      nextText: edited,
      changed: false,
      missed: second,
    });
  });

  it("cancels only dictation-owned text and restores displaced selection while keeping manual edits", () => {
    let text = "Fix @index.ts";
    let sel = { start: 4, end: 13 };
    let state = createMobileLiveDictationState(text, sel);

    const res = applyMobileLiveUpdate(state, { add: "first", tentative: "second" }, text, sel);
    state = res.nextState;
    text = res.nextText;
    sel = res.nextSelection;
    expect(text).toBe("Fix first second");

    // User inserts manual prefix before dictation
    text = `Urgent: ${text}`;
    const cancelled = cancelMobileLiveDictation(state, text, sel);
    expect(cancelled.nextText).toBe("Urgent: Fix @index.ts");
    expect(cancelled.nextSelection).toEqual({ start: 12, end: 21 });
  });
});
