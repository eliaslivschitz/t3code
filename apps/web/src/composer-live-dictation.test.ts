import { describe, expect, it } from "vite-plus/test";
import { history, redo, undo } from "@tiptap/pm/history";
import { Schema, type Node as PmNode } from "@tiptap/pm/model";
import { EditorState, AllSelection, TextSelection, type Transaction } from "@tiptap/pm/state";

import {
  applyLiveDictationReheard,
  applyLiveDictationUpdate,
  cancelLiveDictation,
  createLiveDictationPlugin,
  finishLiveDictation,
  getLiveDictationState,
  isLiveDictationTransaction,
  prepareLiveDictationForUserTransaction,
  startLiveDictation,
  type LiveDictationTarget,
} from "./composer-live-dictation";
import {
  groupUndoByChangeKind,
  type ComposerChangeKind,
} from "@t3tools/client-runtime/composer-editor/undo-grouping";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    "composer-mention": {
      group: "inline",
      inline: true,
      atom: true,
      selectable: true,
      attrs: { path: { default: "" } },
    },
  },
  marks: {
    bold: {},
  },
});

function serializeDoc(target: LiveDictationTarget): string {
  const paragraphs: string[] = [];
  target.state.doc.forEach((paragraph) => {
    const parts: string[] = [];
    paragraph.forEach((node) => {
      if (node.isText) parts.push(node.text ?? "");
      else if (node.type.name === "composer-mention") parts.push(`@${String(node.attrs.path)}`);
    });
    paragraphs.push(parts.join(""));
  });
  return paragraphs.join("\n");
}

function createTestTargetFromParagraphs(paragraphs: Array<Array<PmNode>>): LiveDictationTarget {
  const doc = schema.node(
    "doc",
    null,
    paragraphs.map((content) => schema.node("paragraph", null, content)),
  );
  let previousKind: ComposerChangeKind | null = null;
  let state = EditorState.create({
    doc,
    plugins: [history({ newGroupDelay: 1000 }), createLiveDictationPlugin()],
  });
  const target: LiveDictationTarget = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      let nextTr = tr;
      if (!isLiveDictationTransaction(nextTr)) {
        nextTr = prepareLiveDictationForUserTransaction(target, nextTr);
        previousKind = groupUndoByChangeKind(nextTr, previousKind);
      }
      state = state.apply(nextTr);
    },
  };
  return target;
}

function createTestTarget(docContent: Array<PmNode>): LiveDictationTarget {
  return createTestTargetFromParagraphs([docContent]);
}

describe("composer-live-dictation (M0 Undo & range spike)", () => {
  it("replaces an initial selection containing a mention and restores it on a single Undo, then Redo restores dictation", () => {
    const view = createTestTarget([
      schema.text("Check "),
      schema.node("composer-mention", { path: "src/app.ts" }),
      schema.text(" please"),
    ]);
    // Select the mention atom node (positions 7..8 in doc: <p>Check [mention] please</p>)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7, 8)));
    expect(serializeDoc(view)).toBe("Check @src/app.ts please");

    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "", tentative: "שלום" });
    expect(serializeDoc(view)).toBe("Check שלום please");
    expect(getLiveDictationState(view).tentativeSpan).not.toBeNull();

    applyLiveDictationUpdate(view, { add: "שלום עולם", tentative: "בדיקה" });
    expect(serializeDoc(view)).toBe("Check שלום עולם בדיקה please");

    applyLiveDictationUpdate(view, { add: "בדיקה", tentative: "" });
    expect(serializeDoc(view)).toBe("Check שלום עולם בדיקה please");

    const finished = finishLiveDictation(view);
    expect(finished.committed).toBe(true);
    expect(finished.ranges).toHaveLength(1);
    const dictated = finished.ranges[0]!;
    expect(view.state.doc.textBetween(dictated.from, dictated.to, "\n")).toBe("שלום עולם בדיקה");
    expect(getLiveDictationState(view).active).toBe(false);
    expect(serializeDoc(view)).toBe("Check שלום עולם בדיקה please");

    // Single Undo removes the entire dictation and restores the original mention!
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Check @src/app.ts please");

    // Single Redo restores the entire dictation!
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Check שלום עולם בדיקה please");
  });

  it("keeps manual edit BEFORE the dictated range as its own Undo step", () => {
    const view = createTestTarget([schema.text("Start ")]);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));
    startLiveDictation(view);

    applyLiveDictationUpdate(view, { add: "שלום", tentative: "עולם" });
    expect(serializeDoc(view)).toBe("Start שלום עולם");

    // User manually inserts "Note: " at the beginning of the paragraph while dictating.
    view.dispatch(view.state.tr.insertText("Note: ", 1, 1));
    expect(serializeDoc(view)).toBe("Note: Start שלום עולם");

    // Next Hex update continues cleanly at the mapped tentative span!
    applyLiveDictationUpdate(view, { add: "עולם טוב", tentative: "" });
    expect(serializeDoc(view)).toBe("Note: Start שלום עולם טוב");

    finishLiveDictation(view);

    // 1st Undo removes ONLY dictation; manual "Note: " stays!
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Note: Start ");

    // 2nd Undo removes manual "Note: "!
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Start ");

    // Redo brings back manual edit first, then dictation.
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Note: Start ");
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Note: Start שלום עולם טוב");
  });

  it("transfers ownership when user edits inside tentative span, drops late updates for that phrase, and preserves separate Undo steps", () => {
    const view = createTestTarget([
      schema.text("Open "),
      schema.node("composer-mention", { path: "stream.ts" }),
    ]);
    // Caret at end after mention
    const endPos = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, endPos)));
    startLiveDictation(view);

    applyLiveDictationUpdate(view, { add: "", tentative: "תבדוק למה" });
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק למה");

    // User manually edits inside the tentative phrase ("למה" -> "מדוע")
    const fullText = view.state.doc.textBetween(1, view.state.doc.content.size - 1, "", "\uFFFC");
    const targetIdx = fullText.indexOf("למה");
    const from = 1 + targetIdx;
    const to = from + "למה".length;
    view.dispatch(view.state.tr.insertText("מדוע", from, to));
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע");
    expect(getLiveDictationState(view).editedCurrentPhrase).toBe(true);
    expect(getLiveDictationState(view).tentativeSpan).toBeNull();

    // Late Hex update for the same phrase must NOT overwrite the user's edit!
    applyLiveDictationUpdate(view, { add: "", tentative: "תבדוק למה זה" });
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע");

    // When that phrase locks (`add` arrives) and a new phrase begins (`tentative`), new phrase appends cleanly!
    applyLiveDictationUpdate(view, { add: "תבדוק למה זה", tentative: "נתקע" });
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע נתקע");

    applyLiveDictationUpdate(view, { add: "נתקע", tentative: "" });
    finishLiveDictation(view);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע נתקע");

    // 1st Undo removes the dictation-owned phrase (" נתקע"), preserving user's edited phrase!
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע");

    // 2nd Undo reverts user's manual edit ("מדוע" -> "למה").
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק למה");

    // 3rd Undo removes the first dictated phrase cleanly back to the original doc!
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts");

    // Redo walks forward through all 3 states cleanly.
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק למה");
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע");
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("Open @stream.ts תבדוק מדוע נתקע");
  });

  it("writes the next phrase when the one the user edited ended without words", () => {
    const view = createTestTarget([schema.text("Open ")]);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6)));
    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "", tentative: "מחר" });
    // The user changes an early guess, and then the recognizer takes that guess back.
    view.dispatch(view.state.tr.insertText("מהר", 6, 9));
    expect(getLiveDictationState(view).editedCurrentPhrase).toBe(true);
    applyLiveDictationUpdate(view, { add: "", tentative: "", unsaid: true });
    expect(serializeDoc(view)).toBe("Open מהר");
    applyLiveDictationUpdate(view, { add: "", tentative: "נלך" });
    applyLiveDictationUpdate(view, { add: "נלך לים", tentative: "" });
    expect(serializeDoc(view)).toBe("Open מהר נלך לים");
  });

  it("handles user deleting a word inside committed dictated text and keeps Undo/Redo clean", () => {
    const view = createTestTarget([]);
    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "one two three", tentative: "" });
    expect(serializeDoc(view)).toBe("one two three");

    // User deletes "two " (positions 5..9 in <p>one two three</p>)
    view.dispatch(view.state.tr.delete(5, 9));
    expect(serializeDoc(view)).toBe("one three");

    // Dictation continues with another phrase
    applyLiveDictationUpdate(view, { add: "four", tentative: "" });
    expect(serializeDoc(view)).toBe("one three four");

    finishLiveDictation(view);
    expect(serializeDoc(view)).toBe("one three four");

    // 1st Undo removes the post-edit dictated phrase (" four").
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("one three");

    // 2nd Undo reverts the user's deletion -> restores "one two three".
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("one two three");

    // 3rd Undo removes the initial dictated phrase -> "".
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("");

    // Redo walks forward through every exact historical state!
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("one two three");
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("one three");
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("one three four");
  });

  it("replaces only words that still stand as dictated, inside the dictation's own Undo step", () => {
    const view = createTestTarget([schema.text("See ")]);
    const stand = (at: number) =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    stand(5);
    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "we meat at noon.", tentative: "by the" });
    const first = { was: "we meat at noon.", text: "We will meet at noon." };
    const end = view.state.selection.from;
    stand(8);
    expect(applyLiveDictationReheard(view, [first])).toEqual([first]);
    stand(end);
    expect(applyLiveDictationReheard(view, [first])).toEqual([]);
    applyLiveDictationUpdate(view, { add: "by the gait.", tentative: "" });
    const dictated = "See We will meet at noon. by the gait.";
    expect(serializeDoc(view)).toBe(dictated);

    const at = 1 + dictated.indexOf("gait");
    view.dispatch(view.state.tr.insertText("gates", at, at + "gait".length));
    const second = { was: "by the gait.", text: "By the gate." };
    expect(applyLiveDictationReheard(view, [second])).toEqual([second]);
    finishLiveDictation(view);
    expect(serializeDoc(view)).toBe("See We will meet at noon. by the gates.");

    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe(dictated);
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("See ");
  });

  it("cancelLiveDictation removes only dictation-owned text and restores replaced mention without touching manual edits", () => {
    const view = createTestTarget([
      schema.text("Fix "),
      schema.node("composer-mention", { path: "index.ts" }),
    ]);
    // Select the mention
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, 6)));
    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "first", tentative: "second" });
    expect(serializeDoc(view)).toBe("Fix first second");

    // User adds manual prefix before dictation
    view.dispatch(view.state.tr.insertText("Urgent: ", 1, 1));
    expect(serializeDoc(view)).toBe("Urgent: Fix first second");

    cancelLiveDictation(view);
    expect(getLiveDictationState(view).active).toBe(false);
    // Manual prefix stays, dictated text is gone, original mention is restored!
    expect(serializeDoc(view)).toBe("Urgent: Fix @index.ts");
  });

  it("handles AllSelection across multiple paragraphs cleanly for revision, Cancel, and Undo", () => {
    // Cancel path
    const cancelView = createTestTargetFromParagraphs([
      [schema.text("First")],
      [schema.text("Second")],
    ]);
    cancelView.dispatch(cancelView.state.tr.setSelection(new AllSelection(cancelView.state.doc)));
    startLiveDictation(cancelView);
    applyLiveDictationUpdate(cancelView, { add: "", tentative: "Dictated" });
    expect(serializeDoc(cancelView)).toBe("Dictated");
    applyLiveDictationUpdate(cancelView, { add: "", tentative: "Revised" });
    expect(serializeDoc(cancelView)).toBe("Revised");
    cancelLiveDictation(cancelView);
    expect(serializeDoc(cancelView)).toBe("First\nSecond");

    // Finish + Undo + Redo path
    const finishView = createTestTargetFromParagraphs([
      [schema.text("First")],
      [schema.text("Second")],
    ]);
    finishView.dispatch(finishView.state.tr.setSelection(new AllSelection(finishView.state.doc)));
    startLiveDictation(finishView);
    applyLiveDictationUpdate(finishView, { add: "", tentative: "Dictated" });
    applyLiveDictationUpdate(finishView, { add: "Revised", tentative: "" });
    expect(serializeDoc(finishView)).toBe("Revised");
    finishLiveDictation(finishView);
    expect(serializeDoc(finishView)).toBe("Revised");
    expect(undo(finishView.state, finishView.dispatch)).toBe(true);
    expect(serializeDoc(finishView)).toBe("First\nSecond");
    expect(redo(finishView.state, finishView.dispatch)).toBe(true);
    expect(serializeDoc(finishView)).toBe("Revised");
  });

  it("preserves manual formatting marks applied to tentative dictated text on Finish and Undo", () => {
    const view = createTestTarget([]);
    startLiveDictation(view);
    applyLiveDictationUpdate(view, { add: "", tentative: "hello world" });
    expect(serializeDoc(view)).toBe("hello world");

    // User bolds "world" (positions 7..12 inside <p>hello world</p>) while dictating.
    view.dispatch(view.state.tr.addMark(7, 12, schema.marks.bold!.create()));
    finishLiveDictation(view);

    expect(serializeDoc(view)).toBe("hello world");
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.bold!)).toBe(true);

    // 1st Undo removes the bold mark; 2nd Undo removes the dictated text.
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.rangeHasMark(7, 12, schema.marks.bold!)).toBe(false);
    expect(serializeDoc(view)).toBe("hello world");
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(serializeDoc(view)).toBe("");
  });
});
