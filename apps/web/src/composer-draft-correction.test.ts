import { describe, expect, it } from "vite-plus/test";
import { history, undo } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";

import {
  applyDraftCorrection,
  armDraftCorrection,
  createDraftCorrectionPlugin,
  undoAppliedDraftCorrection,
  type CorrectionTarget,
} from "./composer-draft-correction";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
  },
});

function createTarget(text: string) {
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text)])]);
  const plugin = createDraftCorrectionPlugin();
  let state = EditorState.create({
    doc,
    plugins: [history(), plugin],
  });
  let composing = false;
  const fakeView = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      const previous = state;
      state = state.apply(tr);
      pluginView?.update?.(fakeView as never, previous);
    },
    get composing() {
      return composing;
    },
    isDestroyed: false,
    dom: {
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  };
  const pluginView = plugin.spec.view?.(fakeView as never);
  const target: CorrectionTarget = fakeView;
  const end = 1 + text.length;
  target.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, end)));
  return {
    target,
    destroy: () => {
      fakeView.isDestroyed = true;
      pluginView?.destroy?.();
    },
    setComposing(next: boolean) {
      composing = next;
    },
  };
}

function flashCount(view: CorrectionTarget): number {
  let count = 0;
  for (const plugin of view.state.plugins) {
    const decorate = plugin.spec.props?.decorations;
    if (!decorate) continue;
    const decorations = decorate.call(plugin, view.state);
    if (decorations instanceof DecorationSet) count += decorations.find().length;
  }
  return count;
}

describe("composer draft correction", () => {
  const phrase = "תבדוק עם ה־CI";

  it("replaces an armed span, marks it, and undoes as its own step", () => {
    const { target } = createTarget(phrase);
    const id = armDraftCorrection(target, { from: 1, to: 1 + phrase.length });
    expect(id).not.toBeNull();
    expect(applyDraftCorrection(target, id!, "תבדוק אם ה־CI")).toBe(true);
    expect(target.state.doc.textContent).toBe("תבדוק אם ה־CI");
    expect(flashCount(target)).toBe(1);
    expect(undo(target.state, target.dispatch)).toBe(true);
    expect(target.state.doc.textContent).toBe(phrase);
  });

  it("drops the correction when the span changed or the editor is composing", () => {
    const edited = createTarget(phrase);
    const editedId = armDraftCorrection(edited.target, { from: 1, to: 1 + phrase.length });
    edited.target.dispatch(edited.target.state.tr.insertText("x", 3, 3));
    expect(applyDraftCorrection(edited.target, editedId!, "תבדוק אם ה־CI")).toBe(false);
    expect(edited.target.state.doc.textContent).toBe(`${phrase.slice(0, 2)}x${phrase.slice(2)}`);

    const composing = createTarget(phrase);
    const composingId = armDraftCorrection(composing.target, { from: 1, to: 1 + phrase.length });
    composing.setComposing(true);
    expect(applyDraftCorrection(composing.target, composingId!, "תבדוק אם ה־CI")).toBe(false);
    expect(composing.target.state.doc.textContent).toBe(phrase);
  });

  it("maps undo across non-overlapping edits and ignores flash cleanup", () => {
    const duplicate = "תבדוק עם ה־CI וגם תבדוק עם ה־CI";
    const secondStart = duplicate.lastIndexOf(phrase);
    const { target } = createTarget(duplicate);
    const id = armDraftCorrection(target, {
      from: 1 + secondStart,
      to: 1 + secondStart + phrase.length,
    });
    expect(id).not.toBeNull();
    expect(applyDraftCorrection(target, id!, "תבדוק אם ה־CI", "corr-1")).toBe(true);
    expect(target.state.doc.textContent).toBe("תבדוק עם ה־CI וגם תבדוק אם ה־CI");

    target.dispatch(
      target.state.tr
        .setMeta("addToHistory", false)
        .setMeta("composerDraftCorrection", { kind: "clear", id }),
    );
    expect(flashCount(target)).toBe(0);

    target.dispatch(target.state.tr.insertText("היי ", 1, 1));
    target.dispatch(
      target.state.tr.insertText(
        "!",
        target.state.doc.content.size - 1,
        target.state.doc.content.size - 1,
      ),
    );
    expect(undoAppliedDraftCorrection(target, "wrong-id")).toBe(false);
    expect(undoAppliedDraftCorrection(target, "corr-1")).toBe(true);
    expect(target.state.doc.textContent).toBe("היי תבדוק עם ה־CI וגם תבדוק עם ה־CI!");
    expect(undoAppliedDraftCorrection(target, "corr-1")).toBe(false);
  });

  it("invalidates undo on overlapping edit, history undo, new dictation, or newer correction", () => {
    const overlapping = createTarget(phrase);
    let overlappingInvalidated = 0;
    const overlappingId = armDraftCorrection(overlapping.target, {
      from: 1,
      to: 1 + phrase.length,
    });
    expect(
      applyDraftCorrection(overlapping.target, overlappingId!, "תבדוק אם ה־CI", "c-ov", () => {
        overlappingInvalidated += 1;
      }),
    ).toBe(true);
    expect(overlappingInvalidated).toBe(0);
    overlapping.target.dispatch(overlapping.target.state.tr.insertText("x", 3, 3));
    expect(overlappingInvalidated).toBe(1);
    expect(undoAppliedDraftCorrection(overlapping.target, "c-ov")).toBe(false);
    overlapping.destroy();

    const historyCase = createTarget(phrase);
    let historyInvalidated = 0;
    const historyId = armDraftCorrection(historyCase.target, {
      from: 1,
      to: 1 + phrase.length,
    });
    expect(
      applyDraftCorrection(historyCase.target, historyId!, "תבדוק אם ה־CI", "c-hi", () => {
        historyInvalidated += 1;
      }),
    ).toBe(true);
    // Undoing unrelated later typing keeps the correction undo alive; undoing the correction clears it.
    historyCase.target.dispatch(
      historyCase.target.state.tr.insertText("!", historyCase.target.state.doc.content.size - 1),
    );
    expect(undo(historyCase.target.state, historyCase.target.dispatch)).toBe(true);
    expect(historyCase.target.state.doc.textContent).toBe("תבדוק אם ה־CI");
    expect(historyInvalidated).toBe(0);
    expect(undo(historyCase.target.state, historyCase.target.dispatch)).toBe(true);
    expect(historyCase.target.state.doc.textContent).toBe(phrase);
    expect(historyInvalidated).toBe(1);
    expect(undoAppliedDraftCorrection(historyCase.target, "c-hi")).toBe(false);
    historyCase.destroy();

    const dictationCase = createTarget(phrase);
    const dictationId = armDraftCorrection(dictationCase.target, {
      from: 1,
      to: 1 + phrase.length,
    });
    expect(applyDraftCorrection(dictationCase.target, dictationId!, "תבדוק אם ה־CI", "c-di")).toBe(
      true,
    );
    dictationCase.target.dispatch(
      dictationCase.target.state.tr.setMeta("composerLiveDictation", { kind: "start" }),
    );
    expect(undoAppliedDraftCorrection(dictationCase.target, "c-di")).toBe(false);

    const rapid = createTarget(`${phrase} ועוד ${phrase}`);
    const firstId = armDraftCorrection(rapid.target, { from: 1, to: 1 + phrase.length });
    expect(applyDraftCorrection(rapid.target, firstId!, "תבדוק אם ה־CI", "c-1")).toBe(true);
    const secondStart = rapid.target.state.doc.textContent.lastIndexOf(phrase);
    const secondId = armDraftCorrection(rapid.target, {
      from: 1 + secondStart,
      to: 1 + secondStart + phrase.length,
    });
    expect(applyDraftCorrection(rapid.target, secondId!, "תבדוק האם ה־CI", "c-2")).toBe(true);
    expect(undoAppliedDraftCorrection(rapid.target, "c-1")).toBe(false);
    expect(undoAppliedDraftCorrection(rapid.target, "c-2")).toBe(true);
    expect(rapid.target.state.doc.textContent).toBe(`תבדוק אם ה־CI ועוד ${phrase}`);
  });
});
