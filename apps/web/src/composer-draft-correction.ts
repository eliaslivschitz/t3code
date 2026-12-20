import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface CorrectionTarget {
  readonly state: EditorState;
  readonly dispatch: (tr: Transaction) => void;
  readonly composing?: boolean;
}

export interface AppliedDraftCorrection {
  readonly id: string;
  readonly before: string;
  readonly after: string;
  readonly from: number;
  readonly to: number;
  readonly onInvalidated?: () => void;
}

interface PendingCorrection {
  readonly id: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

interface FlashRange {
  readonly id: number;
  readonly from: number;
  readonly to: number;
}

interface CorrectionPluginState {
  readonly pending: PendingCorrection | null;
  readonly flashes: readonly FlashRange[];
  readonly applied: AppliedDraftCorrection | null;
}

type CorrectionMeta =
  | { readonly kind: "arm"; readonly pending: PendingCorrection }
  | {
      readonly kind: "applied";
      readonly flash: FlashRange;
      readonly applied: AppliedDraftCorrection;
    }
  | { readonly kind: "clear"; readonly id: number }
  | { readonly kind: "clearApplied"; readonly id?: string }
  | { readonly kind: "close" };

const CORRECTION_META = "composerDraftCorrection";
const CORRECTION_PLUGIN_KEY = new PluginKey<CorrectionPluginState>("composer-draft-correction");
const IDLE: CorrectionPluginState = { pending: null, flashes: [], applied: null };

let nextCorrectionId = 1;

function readMeta(tr: Transaction): CorrectionMeta | undefined {
  return tr.getMeta(CORRECTION_META) as CorrectionMeta | undefined;
}

function touches(span: { readonly from: number; readonly to: number }, map: StepMap): boolean {
  let hit = false;
  map.forEach((oldStart, oldEnd) => {
    if (oldStart === oldEnd) {
      if (oldStart > span.from && oldStart < span.to) hit = true;
    } else if (oldEnd > span.from && oldStart < span.to) hit = true;
  });
  return hit;
}

function mapSpan(
  span: { readonly from: number; readonly to: number },
  map: StepMap,
): { readonly from: number; readonly to: number } | null {
  const from = map.map(span.from, 1);
  const to = map.map(span.to, -1);
  return to > from ? { from, to } : null;
}

function mapState(state: CorrectionPluginState, tr: Transaction): CorrectionPluginState {
  const meta = readMeta(tr);
  if (meta?.kind === "arm") {
    return { pending: meta.pending, flashes: state.flashes, applied: state.applied };
  }
  const liveDictation = tr.getMeta("composerLiveDictation") as
    | { readonly kind?: string }
    | undefined;
  let pending = liveDictation?.kind === "start" ? null : state.pending;
  let flashes = state.flashes;
  let applied = liveDictation?.kind === "start" ? null : state.applied;
  if (meta?.kind === "clear") flashes = flashes.filter((flash) => flash.id !== meta.id);
  if (meta?.kind === "clearApplied" && applied?.id === meta.id) {
    applied = null;
  }
  if (tr.docChanged) {
    for (const map of tr.mapping.maps) {
      if (pending) {
        const mapped = touches(pending, map) ? null : mapSpan(pending, map);
        pending = mapped ? { ...pending, ...mapped } : null;
      }
      if (applied) {
        const mapped = touches(applied, map) ? null : mapSpan(applied, map);
        applied = mapped ? { ...applied, ...mapped } : null;
      }
      flashes = flashes.flatMap((flash) => {
        const mapped = mapSpan(flash, map);
        return mapped ? [{ ...flash, ...mapped }] : [];
      });
    }
    if (pending && tr.doc.textBetween(pending.from, pending.to, "\n") !== pending.text)
      pending = null;
    if (applied && tr.doc.textBetween(applied.from, applied.to, "\n") !== applied.after)
      applied = null;
  }
  if (meta?.kind === "applied") {
    pending = pending?.id === meta.flash.id ? null : pending;
    applied = meta.applied;
    flashes = [...flashes.filter((flash) => flash.id !== meta.flash.id), meta.flash];
  }
  return { pending, flashes, applied };
}

export function createDraftCorrectionPlugin(): Plugin<CorrectionPluginState> {
  return new Plugin({
    key: CORRECTION_PLUGIN_KEY,
    state: {
      init: () => IDLE,
      apply: (tr, pluginState) => mapState(pluginState, tr),
    },
    props: {
      decorations(state) {
        const pluginState = CORRECTION_PLUGIN_KEY.getState(state);
        if (!pluginState || pluginState.flashes.length === 0) return null;
        return DecorationSet.create(
          state.doc,
          pluginState.flashes.map((flash) =>
            Decoration.inline(flash.from, flash.to, {
              class: "composer-correction-flash",
              "data-correction-flash": String(flash.id),
            }),
          ),
        );
      },
    },
    view(editorView) {
      const clear = (id: number) => {
        if (editorView.isDestroyed) return;
        const pluginState = CORRECTION_PLUGIN_KEY.getState(editorView.state);
        if (!pluginState?.flashes.some((flash) => flash.id === id)) return;
        editorView.dispatch(
          editorView.state.tr.setMeta("addToHistory", false).setMeta(CORRECTION_META, {
            kind: "clear",
            id,
          } satisfies CorrectionMeta),
        );
      };
      const onEnd = (event: Event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const id = Number(target.dataset.correctionFlash);
        if (Number.isInteger(id)) clear(id);
      };
      editorView.dom.addEventListener("animationend", onEnd);
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const schedule = () => {
        const flashes = CORRECTION_PLUGIN_KEY.getState(editorView.state)?.flashes ?? [];
        for (const flash of flashes) {
          const timer = setTimeout(() => {
            timers.delete(timer);
            clear(flash.id);
          }, 800);
          timers.add(timer);
        }
      };
      return {
        update: (_view, previous) => {
          const previousState = CORRECTION_PLUGIN_KEY.getState(previous);
          const currentState = CORRECTION_PLUGIN_KEY.getState(editorView.state);
          const before = previousState?.flashes.length ?? 0;
          const after = currentState?.flashes.length ?? 0;
          if (after > before) schedule();
          const previousApplied = previousState?.applied;
          if (previousApplied && previousApplied.id !== currentState?.applied?.id) {
            previousApplied.onInvalidated?.();
          }
        },
        destroy() {
          editorView.dom.removeEventListener("animationend", onEnd);
          for (const timer of timers) clearTimeout(timer);
          CORRECTION_PLUGIN_KEY.getState(editorView.state)?.applied?.onInvalidated?.();
        },
      };
    },
  });
}

export const ComposerDraftCorrectionExtension = Extension.create({
  name: "composer-draft-correction",
  addProseMirrorPlugins() {
    return [createDraftCorrectionPlugin()];
  },
});

function pluginState(view: CorrectionTarget): CorrectionPluginState {
  return CORRECTION_PLUGIN_KEY.getState(view.state) ?? IDLE;
}

export function armDraftCorrection(
  view: CorrectionTarget,
  range: { readonly from: number; readonly to: number },
): number | null {
  if (range.to <= range.from || range.to > view.state.doc.content.size) return null;
  const text = view.state.doc.textBetween(range.from, range.to, "\n");
  if (!text.trim()) return null;
  const id = nextCorrectionId;
  nextCorrectionId += 1;
  view.dispatch(
    view.state.tr.setMeta("addToHistory", false).setMeta(CORRECTION_META, {
      kind: "arm",
      pending: { id, from: range.from, to: range.to, text },
    } satisfies CorrectionMeta),
  );
  return id;
}

export function applyDraftCorrection(
  view: CorrectionTarget,
  id: number,
  replacement: string,
  undoId?: string,
  onInvalidated?: () => void,
): boolean {
  const pending = pluginState(view).pending;
  if (!pending || pending.id !== id || view.composing) return false;
  if (view.state.doc.textBetween(pending.from, pending.to, "\n") !== pending.text) return false;
  if (replacement === pending.text || Math.abs(replacement.length - pending.text.length) > 120) {
    return false;
  }
  const selection = view.state.selection;
  if (selection.from < pending.to && selection.to > pending.from && !selection.empty) return false;
  if (selection.empty && selection.from > pending.from && selection.from < pending.to) return false;
  const from = pending.from;
  const to = from + replacement.length;
  const tr = closeHistory(view.state.tr);
  tr.insertText(replacement, pending.from, pending.to);
  const flash = { id, from, to };
  const applied: AppliedDraftCorrection = {
    id: undoId ?? String(id),
    before: pending.text,
    after: replacement,
    from,
    to,
    ...(onInvalidated ? { onInvalidated } : {}),
  };
  tr.setMeta(CORRECTION_META, { kind: "applied", flash, applied } satisfies CorrectionMeta);
  view.dispatch(tr);
  view.dispatch(
    closeHistory(view.state.tr).setMeta(CORRECTION_META, {
      kind: "close",
    } satisfies CorrectionMeta),
  );
  return true;
}

/** Reverts the stored correction only when its mapped range still holds the exact replacement. */
export function undoAppliedDraftCorrection(view: CorrectionTarget, id: string): boolean {
  const applied = pluginState(view).applied;
  if (!applied || applied.id !== id || view.composing) return false;
  if (applied.from < 0 || applied.to > view.state.doc.content.size || applied.to <= applied.from) {
    return false;
  }
  if (view.state.doc.textBetween(applied.from, applied.to, "\n") !== applied.after) return false;
  const tr = closeHistory(view.state.tr);
  tr.insertText(applied.before, applied.from, applied.to);
  tr.setMeta(CORRECTION_META, { kind: "clearApplied", id } satisfies CorrectionMeta);
  view.dispatch(tr);
  view.dispatch(
    closeHistory(view.state.tr).setMeta(CORRECTION_META, {
      kind: "close",
    } satisfies CorrectionMeta),
  );
  return true;
}
