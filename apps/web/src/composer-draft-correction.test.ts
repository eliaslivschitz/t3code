import { describe, expect, it } from "vite-plus/test";
import { history, undo } from "@tiptap/pm/history";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";

import {
  applyDraftCorrection,
  armDraftCorrection,
  createDraftCorrectionPlugin,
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
  let state = EditorState.create({
    doc,
    plugins: [history(), createDraftCorrectionPlugin()],
  });
  let composing = false;
  const target: CorrectionTarget = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
    get composing() {
      return composing;
    },
  };
  const end = 1 + text.length;
  target.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, end)));
  return {
    target,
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
});
