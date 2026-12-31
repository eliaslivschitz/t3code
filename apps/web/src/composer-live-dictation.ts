import { onlyPlace, reheardPlaces } from "@t3tools/client-runtime/voice-input/rehearing";
import type { SpeechReheard } from "@t3tools/contracts/speech";
import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Step, StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface LiveDictationTarget {
  readonly state: import("@tiptap/pm/state").EditorState;
  readonly dispatch: (tr: Transaction) => void;
}

export type DictationSpan = { readonly from: number; readonly to: number };

export interface LiveDictationPluginState {
  readonly active: boolean;
  /** Position where new dictated text is inserted when there is no active tentative span. */
  readonly anchorPos: number;
  /** Saved slice of the initial selection if dictation replaced it; restored on cancel or undo. */
  readonly replacedSlice: Slice | null;
  /** Initial selection range not yet replaced because no non-empty text has arrived yet. */
  readonly pendingSelection: DictationSpan | null;
  /** Ranges of finalized dictated text still owned by this dictation (unmodified by the user). */
  readonly committedSpans: ReadonlyArray<DictationSpan>;
  /** Active revisable phrase range, decorated distinctly from committed text. */
  readonly tentativeSpan: DictationSpan | null;
  /**
   * True when the user edited the active tentative phrase; late updates to it are dropped until
   * `add`, or until the phrase is `unsaid`.
   */
  readonly editedCurrentPhrase: boolean;
}

type LiveDictationMeta =
  | {
      readonly kind: "start";
      readonly anchorPos: number;
      readonly pendingSelection: DictationSpan | null;
      readonly replacedSlice: Slice | null;
    }
  | {
      readonly kind: "update";
      readonly anchorPos: number;
      readonly pendingSelection: DictationSpan | null;
      readonly replacedSlice: Slice | null;
      readonly committedSpans: ReadonlyArray<DictationSpan>;
      readonly tentativeSpan: DictationSpan | null;
      readonly editedCurrentPhrase: boolean;
    }
  | { readonly kind: "finalize-strip" }
  | { readonly kind: "finalize-commit" }
  | { readonly kind: "finalize-close" }
  | { readonly kind: "cancel" }
  | { readonly kind: "clear" };

const LIVE_DICTATION_META = "composerLiveDictation";
const LIVE_DICTATION_PLUGIN_KEY = new PluginKey<LiveDictationPluginState>(
  "composer-live-dictation",
);

const IDLE_PLUGIN_STATE: LiveDictationPluginState = {
  active: false,
  anchorPos: 0,
  replacedSlice: null,
  pendingSelection: null,
  committedSpans: [],
  tentativeSpan: null,
  editedCurrentPhrase: false,
};

export function isLiveDictationTransaction(tr: Transaction): boolean {
  return tr.getMeta(LIVE_DICTATION_META) != null;
}

export function isLiveDictationIntermediateTransaction(tr: Transaction): boolean {
  const meta = tr.getMeta(LIVE_DICTATION_META) as LiveDictationMeta | undefined;
  return meta?.kind === "finalize-strip";
}

function normalizeSpans(spans: ReadonlyArray<DictationSpan>): ReadonlyArray<DictationSpan> {
  const nonEmpty = spans
    .filter((span) => span.to > span.from)
    .toSorted((a, b) => a.from - b.from || a.to - b.to);
  const merged: Array<DictationSpan> = [];
  for (const span of nonEmpty) {
    const prev = merged.at(-1);
    if (prev && span.from <= prev.to) {
      merged[merged.length - 1] = { from: prev.from, to: Math.max(prev.to, span.to) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

function stepRanges(
  map: StepMap,
  step?: Step,
): Array<{
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
}> {
  const ranges: Array<{
    readonly oldStart: number;
    readonly oldEnd: number;
    readonly newStart: number;
    readonly newEnd: number;
  }> = [];
  map.forEach((oldStart, oldEnd, newStart, newEnd) => {
    ranges.push({ oldStart, oldEnd, newStart, newEnd });
  });
  if (ranges.length === 0 && step) {
    // Mark-only steps (AddMarkStep / RemoveMarkStep) have empty StepMaps but carry from/to.
    const maybe = step as { readonly from?: unknown; readonly to?: unknown };
    if (typeof maybe.from === "number" && typeof maybe.to === "number" && maybe.to > maybe.from) {
      ranges.push({
        oldStart: maybe.from,
        oldEnd: maybe.to,
        newStart: maybe.from,
        newEnd: maybe.to,
      });
    }
  }
  return ranges;
}

function editTouchesSpan(
  span: DictationSpan,
  range: { readonly oldStart: number; readonly oldEnd: number },
): boolean {
  if (range.oldStart === range.oldEnd) {
    // Pure insertion strictly inside the span transfers ownership of the touched segment.
    return range.oldStart > span.from && range.oldStart < span.to;
  }
  // Deletion or replacement overlapping any part of the span.
  return range.oldEnd > span.from && range.oldStart < span.to;
}

function mapStateThroughUserStep(
  state: LiveDictationPluginState,
  map: StepMap,
  step?: Step,
): LiveDictationPluginState {
  const ranges = stepRanges(map, step);
  if (ranges.length === 0) return state;

  let anchorPos = map.map(state.anchorPos, 1);
  let pendingSelection = state.pendingSelection;
  let replacedSlice = state.replacedSlice;
  let tentativeSpan = state.tentativeSpan;
  let editedCurrentPhrase = state.editedCurrentPhrase;

  if (pendingSelection) {
    if (ranges.some((range) => editTouchesSpan(pendingSelection!, range))) {
      pendingSelection = null;
      replacedSlice = null;
    } else {
      pendingSelection = {
        from: map.map(pendingSelection.from, 1),
        to: map.map(pendingSelection.to, -1),
      };
      if (pendingSelection.to <= pendingSelection.from) {
        pendingSelection = null;
        replacedSlice = null;
      }
    }
  }

  if (tentativeSpan) {
    if (ranges.some((range) => editTouchesSpan(tentativeSpan!, range))) {
      // User edited inside or across the tentative phrase: hand ownership to the user.
      anchorPos = map.map(tentativeSpan.to, 1);
      tentativeSpan = null;
      editedCurrentPhrase = true;
    } else {
      const from = map.map(tentativeSpan.from, 1);
      const to = map.map(tentativeSpan.to, -1);
      tentativeSpan = to > from ? { from, to } : null;
    }
  }

  const nextCommitted: Array<DictationSpan> = [];
  for (const span of state.committedSpans) {
    let pieces: Array<DictationSpan> = [span];
    for (const range of ranges) {
      const split: Array<DictationSpan> = [];
      for (const piece of pieces) {
        if (!editTouchesSpan(piece, range)) {
          split.push(piece);
          continue;
        }
        if (range.oldStart > piece.from) {
          split.push({ from: piece.from, to: Math.min(piece.to, range.oldStart) });
        }
        if (range.oldEnd < piece.to) {
          split.push({ from: Math.max(piece.from, range.oldEnd), to: piece.to });
        }
      }
      pieces = split;
    }
    for (const piece of pieces) {
      const from = map.map(piece.from, 1);
      const to = map.map(piece.to, -1);
      if (to > from) nextCommitted.push({ from, to });
    }
  }

  return {
    ...state,
    anchorPos,
    pendingSelection,
    replacedSlice,
    committedSpans: normalizeSpans(nextCommitted),
    tentativeSpan,
    editedCurrentPhrase,
  };
}

export function createLiveDictationPlugin(): Plugin<LiveDictationPluginState> {
  return new Plugin<LiveDictationPluginState>({
    key: LIVE_DICTATION_PLUGIN_KEY,
    state: {
      init: () => IDLE_PLUGIN_STATE,
      apply(tr, value) {
        const meta = tr.getMeta(LIVE_DICTATION_META) as LiveDictationMeta | undefined;
        if (meta) {
          switch (meta.kind) {
            case "start":
              return {
                active: true,
                anchorPos: meta.anchorPos,
                pendingSelection: meta.pendingSelection,
                replacedSlice: meta.replacedSlice,
                committedSpans: [],
                tentativeSpan: null,
                editedCurrentPhrase: false,
              };
            case "update":
              return {
                active: true,
                anchorPos: meta.anchorPos,
                pendingSelection: meta.pendingSelection,
                replacedSlice: meta.replacedSlice,
                committedSpans: normalizeSpans(meta.committedSpans),
                tentativeSpan: meta.tentativeSpan,
                editedCurrentPhrase: meta.editedCurrentPhrase,
              };
            case "finalize-strip":
              return value;
            case "finalize-commit":
            case "finalize-close":
            case "cancel":
            case "clear":
              return IDLE_PLUGIN_STATE;
          }
        }
        if (!value.active || !tr.docChanged) return value;
        let next = value;
        for (let i = 0; i < tr.mapping.maps.length; i += 1) {
          next = mapStateThroughUserStep(next, tr.mapping.maps[i]!, tr.steps[i]);
        }
        return next;
      },
    },
    props: {
      decorations(state) {
        const pluginState = LIVE_DICTATION_PLUGIN_KEY.getState(state);
        if (!pluginState?.active || !pluginState.tentativeSpan) return DecorationSet.empty;
        const { from, to } = pluginState.tentativeSpan;
        if (to <= from || to > state.doc.content.size) return DecorationSet.empty;
        return DecorationSet.create(state.doc, [
          Decoration.inline(from, to, {
            class:
              "text-muted-foreground/80 underline decoration-dotted decoration-muted-foreground/40 underline-offset-4",
            "data-live-dictation-tentative": "true",
          }),
        ]);
      },
    },
  });
}

export const ComposerLiveDictationExtension = Extension.create({
  name: "composer-live-dictation",
  addProseMirrorPlugins() {
    return [createLiveDictationPlugin()];
  },
});

export function getLiveDictationState(view: LiveDictationTarget): LiveDictationPluginState {
  return LIVE_DICTATION_PLUGIN_KEY.getState(view.state) ?? IDLE_PLUGIN_STATE;
}

export function startLiveDictation(view: LiveDictationTarget): void {
  let { from, to } = view.state.selection;
  if (to > from) {
    // Normalize block-boundary selections (such as AllSelection 0..doc.content.size) to valid inline
    // positions so inserted text, span tracking, and Undo/Cancel restoration align with ProseMirror.
    if (!view.state.doc.resolve(from).parent.inlineContent) {
      from = TextSelection.near(view.state.doc.resolve(from), 1).from;
    }
    if (!view.state.doc.resolve(to).parent.inlineContent) {
      to = TextSelection.near(view.state.doc.resolve(to), -1).to;
    }
    if (to < from) to = from;
  }
  const hasSelection = to > from;
  const tr = view.state.tr.setMeta("addToHistory", false).setMeta(LIVE_DICTATION_META, {
    kind: "start",
    anchorPos: from,
    pendingSelection: hasSelection ? { from, to } : null,
    replacedSlice: hasSelection ? view.state.doc.slice(from, to) : null,
  } satisfies LiveDictationMeta);
  view.dispatch(tr);
}

function charBeforeInBlock(
  view: LiveDictationTarget,
  pos: number,
): { readonly char: string; readonly isAtom: boolean } {
  const $pos = view.state.doc.resolve(pos);
  const nodeBefore = $pos.nodeBefore;
  if (!nodeBefore) return { char: "", isAtom: false };
  if (nodeBefore.isText) {
    const text = nodeBefore.text ?? "";
    return { char: text.at(-1) ?? "", isAtom: false };
  }
  return { char: "", isAtom: nodeBefore.isInline && nodeBefore.isAtom };
}

function charAfterInBlock(
  view: LiveDictationTarget,
  pos: number,
): { readonly char: string; readonly isAtom: boolean } {
  const $pos = view.state.doc.resolve(pos);
  const nodeAfter = $pos.nodeAfter;
  if (!nodeAfter) return { char: "", isAtom: false };
  if (nodeAfter.isText) {
    const text = nodeAfter.text ?? "";
    return { char: text[0] ?? "", isAtom: false };
  }
  return { char: "", isAtom: nodeAfter.isInline && nodeAfter.isAtom };
}

function needsLeadingSpace(
  before: { readonly char: string; readonly isAtom: boolean },
  incoming: string,
): boolean {
  if (!incoming || /^\s/.test(incoming)) return false;
  if (before.isAtom) return true;
  if (!before.char || /\s/.test(before.char)) return false;
  return !/^[.,!?;:)\]}]/.test(incoming);
}

function needsTrailingSpace(
  outgoing: string,
  after: { readonly char: string; readonly isAtom: boolean },
): boolean {
  if (!outgoing || /\s$/.test(outgoing)) return false;
  if (after.isAtom) return true;
  if (!after.char || /\s/.test(after.char)) return false;
  return !/^[.,!?;:)\]}]/.test(after.char);
}

/** The open phrase, without the space that then parts the final words from the text behind them. */
export function openPhraseSpan(view: LiveDictationTarget): DictationSpan | null {
  const { tentativeSpan: span, committedSpans } = getLiveDictationState(view);
  if (!span || !committedSpans.some((committed) => committed.to === span.from)) return span;
  const textAt = (from: number) => view.state.doc.textBetween(from, from + 1);
  const parts =
    /^\s/.test(textAt(span.from)) &&
    needsTrailingSpace(textAt(span.from - 1), charAfterInBlock(view, span.to));
  return parts ? { from: span.from + 1, to: span.to } : span;
}

export function applyLiveDictationUpdate(
  view: LiveDictationTarget,
  update: { readonly add: string; readonly tentative: string; readonly unsaid?: boolean },
): boolean {
  const pluginState = getLiveDictationState(view);
  if (!pluginState.active) return false;

  const trimmedAdd = update.add.trim();
  const trimmedTentative = update.tentative.trim();

  // The phrase the user edited ended without words, so what comes now is another one.
  let nextEdited = pluginState.editedCurrentPhrase && !update.unsaid;
  const fixed = nextEdited ? "" : trimmedAdd;
  const live = nextEdited && !trimmedAdd ? "" : trimmedTentative;
  if (trimmedAdd) nextEdited = false;

  // Nothing to write and no tentative span to clear.
  if (!fixed && !live && !pluginState.tentativeSpan) {
    if (nextEdited !== pluginState.editedCurrentPhrase) {
      view.dispatch(
        view.state.tr.setMeta("addToHistory", false).setMeta(LIVE_DICTATION_META, {
          kind: "update",
          anchorPos: pluginState.anchorPos,
          pendingSelection: pluginState.pendingSelection,
          replacedSlice: pluginState.replacedSlice,
          committedSpans: pluginState.committedSpans,
          tentativeSpan: pluginState.tentativeSpan,
          editedCurrentPhrase: nextEdited,
        } satisfies LiveDictationMeta),
      );
    }
    return true;
  }

  let replaceFrom: number;
  let replaceTo: number;
  let pendingSelection = pluginState.pendingSelection;

  if (pluginState.tentativeSpan) {
    replaceFrom = (fixed || live ? pluginState.tentativeSpan : openPhraseSpan(view)!).from;
    replaceTo = pluginState.tentativeSpan.to;
  } else if (pendingSelection && (fixed || live)) {
    replaceFrom = pendingSelection.from;
    replaceTo = pendingSelection.to;
    pendingSelection = null;
  } else {
    replaceFrom = Math.min(pluginState.anchorPos, view.state.doc.content.size);
    replaceTo = replaceFrom;
  }

  const before = charBeforeInBlock(view, replaceFrom);
  const after = charAfterInBlock(view, replaceTo);

  const committedPrefix = fixed && needsLeadingSpace(before, fixed) ? " " : "";
  const committedText = fixed ? `${committedPrefix}${fixed}` : "";

  const beforeLive = committedText ? { char: committedText.at(-1) ?? "", isAtom: false } : before;
  const livePrefix = live && needsLeadingSpace(beforeLive, live) ? " " : "";
  const liveText = live ? `${livePrefix}${live}` : "";

  let replacement = `${committedText}${liveText}`;
  const trailingSpace = replacement && needsTrailingSpace(replacement, after) ? " " : "";
  if (trailingSpace) replacement += trailingSpace;

  const currentSliceText = view.state.doc.textBetween(replaceFrom, replaceTo, "\n");
  if (
    replacement === currentSliceText &&
    !fixed &&
    nextEdited === pluginState.editedCurrentPhrase &&
    pendingSelection === pluginState.pendingSelection
  ) {
    return true;
  }

  const sel = view.state.selection;
  const caretFollowedDictation =
    sel.empty && (sel.from === replaceTo || sel.from === pluginState.anchorPos);

  const tr = view.state.tr.setMeta("addToHistory", false);
  if (replacement.length > 0) {
    tr.insertText(replacement, replaceFrom, replaceTo);
  } else if (replaceTo > replaceFrom) {
    tr.delete(replaceFrom, replaceTo);
  }

  const clampedStart = Math.min(replaceFrom, tr.doc.content.size);
  const insertedFrom = tr.doc.resolve(clampedStart).parent.inlineContent
    ? clampedStart
    : TextSelection.near(tr.doc.resolve(clampedStart), 1).from;

  const mappedCommitted = pluginState.committedSpans.map((span) => ({
    from: tr.mapping.map(span.from, 1),
    to: tr.mapping.map(span.to, -1),
  }));

  const committedEnd = insertedFrom + committedText.length + (!liveText ? trailingSpace.length : 0);
  if (committedText.length > 0) {
    mappedCommitted.push({ from: insertedFrom, to: committedEnd });
  }

  if (pluginState.tentativeSpan && pluginState.tentativeSpan.from < replaceFrom)
    mappedCommitted.push({ from: pluginState.tentativeSpan.from, to: replaceFrom });

  const tentativeStart = insertedFrom + committedText.length;
  const tentativeEnd = insertedFrom + replacement.length;
  const nextTentativeSpan = liveText.length > 0 ? { from: tentativeStart, to: tentativeEnd } : null;
  const nextAnchorPos = nextTentativeSpan ? nextTentativeSpan.to : committedEnd;

  if (caretFollowedDictation) {
    const caretPos = Math.min(nextAnchorPos, tr.doc.content.size);
    tr.setSelection(TextSelection.create(tr.doc, caretPos));
    tr.scrollIntoView();
  }

  tr.setMeta(LIVE_DICTATION_META, {
    kind: "update",
    anchorPos: nextAnchorPos,
    pendingSelection,
    replacedSlice: pluginState.replacedSlice,
    committedSpans: normalizeSpans(mappedCommitted),
    tentativeSpan: nextTentativeSpan,
    editedCurrentPhrase: nextEdited,
  } satisfies LiveDictationMeta);

  view.dispatch(tr);
  return true;
}

/** Where these words stand in what the dictation still owns, when that is one place. */
function reheardPlace(view: LiveDictationTarget, words: SpeechReheard) {
  const places = getLiveDictationState(view).committedSpans.flatMap((span) => {
    const $from = view.state.doc.resolve(span.from);
    const start = $from.start();
    // One character for every position, a chip's too.
    const text = $from.parent.textBetween(0, $from.parent.content.size, undefined, "\uFFFC");
    if (text.length !== $from.parent.content.size) return [];
    const dictated = { start: span.from - start, end: span.to - start };
    return reheardPlaces(text, words, [dictated]).map((place) => ({
      ...place,
      from: start + place.start,
      to: start + place.end,
    }));
  });
  return onlyPlace(places);
}

/**
 * Puts words that a computer heard again over the ones this dictation wrote. Gives back those
 * without a place, and those the user stands in: that place may be free once they are done.
 */
export function applyLiveDictationReheard(
  view: LiveDictationTarget,
  words: ReadonlyArray<SpeechReheard>,
): ReadonlyArray<SpeechReheard> {
  return words.filter((each) => {
    const place = reheardPlace(view, each);
    const { selection } = view.state;
    if (!place || (selection.from < place.to && selection.to > place.from)) return true;
    const { active: _, ...state } = getLiveDictationState(view);
    const tr = view.state.tr
      .setMeta("addToHistory", false)
      .insertText(place.text, place.from, place.to);
    const moved = ({ from, to }: DictationSpan): DictationSpan => ({
      from: tr.mapping.map(from, 1),
      to: tr.mapping.map(to, -1),
    });
    view.dispatch(
      tr.setMeta(LIVE_DICTATION_META, {
        kind: "update",
        ...state,
        anchorPos: tr.mapping.map(state.anchorPos),
        pendingSelection: state.pendingSelection && moved(state.pendingSelection),
        committedSpans: state.committedSpans.map(moved),
        tentativeSpan: state.tentativeSpan && moved(state.tentativeSpan),
      } satisfies LiveDictationMeta),
    );
    return false;
  });
}

/**
 * Call inside `dispatchTransaction` BEFORE applying a non-live-dictation user transaction `tr`.
 * If `tr` edits inside or across any dictation-owned span, materializes that touched span into
 * its own ProseMirror history step first so the user's edit applies cleanly on top of it and
 * Undo/Redo walks back through every real document state without dropping steps.
 */
export function prepareLiveDictationForUserTransaction(
  view: LiveDictationTarget,
  tr: Transaction,
): Transaction {
  if (!tr.docChanged || isLiveDictationTransaction(tr)) return tr;
  const pluginState = getLiveDictationState(view);
  if (!pluginState.active) return tr;

  // Inspect ranges touched by `tr` against the pre-transaction document (including mark-only steps).
  const firstStepRanges =
    tr.mapping.maps.length > 0 ? stepRanges(tr.mapping.maps[0]!, tr.steps[0]) : [];
  if (firstStepRanges.length === 0) return tr;

  const touchedTentative =
    pluginState.tentativeSpan !== null &&
    firstStepRanges.some((range) => editTouchesSpan(pluginState.tentativeSpan!, range));
  const touchedCommittedIndices: number[] = [];
  pluginState.committedSpans.forEach((span, index) => {
    if (firstStepRanges.some((range) => editTouchesSpan(span, range))) {
      touchedCommittedIndices.push(index);
    }
  });

  if (!touchedTentative && touchedCommittedIndices.length === 0) return tr;

  // Collect the spans being handed over to history so the user's edit sits cleanly on top.
  const toMaterialize: Array<DictationSpan> = [];
  for (const index of touchedCommittedIndices) {
    toMaterialize.push(pluginState.committedSpans[index]!);
  }
  if (touchedTentative && pluginState.tentativeSpan) {
    toMaterialize.push(pluginState.tentativeSpan);
  }
  const normalizedMaterialize = normalizeSpans(toMaterialize);
  if (normalizedMaterialize.length === 0) return tr;

  const remainingCommitted = pluginState.committedSpans.filter(
    (_, index) => !touchedCommittedIndices.includes(index),
  );
  const nextTentative = touchedTentative ? null : pluginState.tentativeSpan;
  const nextEdited = pluginState.editedCurrentPhrase || touchedTentative;
  const nextAnchorPos =
    touchedTentative && pluginState.tentativeSpan
      ? pluginState.tentativeSpan.to
      : pluginState.anchorPos;

  const captured = normalizedMaterialize.map((span) => ({
    from: span.from,
    to: span.to,
    slice: view.state.doc.slice(span.from, span.to),
  }));

  const replacedInitialSelection =
    pluginState.replacedSlice !== null && pluginState.pendingSelection === null;
  const firstOverallOwned = normalizeSpans([
    ...pluginState.committedSpans,
    ...(pluginState.tentativeSpan ? [pluginState.tentativeSpan] : []),
  ])[0];
  const consumesReplacedSlice =
    replacedInitialSelection &&
    firstOverallOwned !== undefined &&
    captured[0]!.from === firstOverallOwned.from;

  // 1. Strip the touched spans without history (restoring replacedSlice if this is the first span).
  const stripTr = view.state.tr
    .setMeta("addToHistory", false)
    .setMeta(LIVE_DICTATION_META, { kind: "finalize-strip" } satisfies LiveDictationMeta);

  const insertionPoints: Array<{ readonly pos: number; readonly slice: Slice }> = [];
  let delta = 0;
  for (const entry of captured) {
    insertionPoints.push({ pos: entry.from - delta, slice: entry.slice });
    delta += entry.to - entry.from;
  }
  for (let index = captured.length - 1; index >= 0; index -= 1) {
    const entry = captured[index]!;
    stripTr.delete(entry.from, entry.to);
  }

  let restoredRange: DictationSpan | null = null;
  if (consumesReplacedSlice && pluginState.replacedSlice) {
    const restorePos = insertionPoints[0]!.pos;
    const beforeSize = stripTr.doc.content.size;
    stripTr.replace(restorePos, restorePos, pluginState.replacedSlice);
    const addedSize = stripTr.doc.content.size - beforeSize;
    restoredRange = { from: restorePos, to: restorePos + addedSize };
    for (let index = 1; index < insertionPoints.length; index += 1) {
      const point = insertionPoints[index]!;
      insertionPoints[index] = { pos: point.pos + addedSize, slice: point.slice };
    }
  }
  view.dispatch(stripTr);

  // 2. Re-insert the touched spans as their own closed history step while keeping dictation active.
  const commitTr = closeHistory(view.state.tr);
  let cumulativeOffset = 0;
  for (let index = 0; index < insertionPoints.length; index += 1) {
    const point = insertionPoints[index]!;
    const beforeSize = commitTr.doc.content.size;
    if (index === 0 && restoredRange) {
      commitTr.replace(restoredRange.from, restoredRange.to, point.slice);
    } else {
      const pos = point.pos + cumulativeOffset;
      commitTr.replace(pos, pos, point.slice);
    }
    cumulativeOffset += commitTr.doc.content.size - beforeSize;
  }
  commitTr.setMeta(LIVE_DICTATION_META, {
    kind: "update",
    anchorPos: nextAnchorPos,
    pendingSelection: pluginState.pendingSelection,
    replacedSlice: consumesReplacedSlice ? null : pluginState.replacedSlice,
    committedSpans: remainingCommitted,
    tentativeSpan: nextTentative,
    editedCurrentPhrase: nextEdited,
  } satisfies LiveDictationMeta);
  view.dispatch(commitTr);

  // 3. Rebuild the user's transaction against the new (doc-identical, history-updated) state,
  //    starting a fresh undo group so the user's edit is separate from the materialized dictation!
  const rebuilt = closeHistory(view.state.tr);
  for (const step of tr.steps) {
    rebuilt.step(step);
  }
  if (tr.selectionSet) {
    const sel = tr.selection;
    rebuilt.setSelection(
      TextSelection.create(
        rebuilt.doc,
        Math.max(0, Math.min(sel.anchor, rebuilt.doc.content.size)),
        Math.max(0, Math.min(sel.head, rebuilt.doc.content.size)),
      ),
    );
  }
  if (tr.storedMarksSet) {
    rebuilt.setStoredMarks(tr.storedMarks);
  }
  return rebuilt;
}

/**
 * Ends live dictation and collapses all remaining dictation-owned text into a single
 * ProseMirror undo step while preserving any manual edits as separate undo steps and
 * restoring any replaced selection (including mentions) on undo.
 */
export function finishLiveDictation(view: LiveDictationTarget): {
  readonly committed: boolean;
  readonly ranges: readonly DictationSpan[];
} {
  const pluginState = getLiveDictationState(view);
  if (!pluginState.active) return { committed: false, ranges: [] };

  const ownedSpans = normalizeSpans([
    ...pluginState.committedSpans,
    ...(pluginState.tentativeSpan ? [pluginState.tentativeSpan] : []),
  ]);

  const savedAnchor = view.state.selection.anchor;
  const savedHead = view.state.selection.head;

  if (ownedSpans.length === 0) {
    view.dispatch(
      view.state.tr
        .setMeta("addToHistory", false)
        .setMeta(LIVE_DICTATION_META, { kind: "clear" } satisfies LiveDictationMeta),
    );
    return { committed: false, ranges: [] };
  }

  const captured = ownedSpans.map((span) => ({
    from: span.from,
    to: span.to,
    slice: view.state.doc.slice(span.from, span.to),
  }));

  const replacedInitialSelection =
    pluginState.replacedSlice !== null && pluginState.pendingSelection === null;

  // Step 1 (non-history): strip owned dictation spans and restore replacedSlice (if any)
  // so that ProseMirror history is in the exact pre-dictation state (plus any manual edits).
  const stripTr = view.state.tr
    .setMeta("addToHistory", false)
    .setMeta(LIVE_DICTATION_META, { kind: "finalize-strip" } satisfies LiveDictationMeta);

  const insertionPoints: Array<{ readonly pos: number; readonly slice: Slice }> = [];
  let delta = 0;
  for (const entry of captured) {
    insertionPoints.push({ pos: entry.from - delta, slice: entry.slice });
    delta += entry.to - entry.from;
  }

  for (let index = captured.length - 1; index >= 0; index -= 1) {
    const entry = captured[index]!;
    stripTr.delete(entry.from, entry.to);
  }

  let restoredRange: DictationSpan | null = null;
  if (replacedInitialSelection && pluginState.replacedSlice) {
    const restorePos = insertionPoints[0]!.pos;
    const beforeSize = stripTr.doc.content.size;
    stripTr.replace(restorePos, restorePos, pluginState.replacedSlice);
    const addedSize = stripTr.doc.content.size - beforeSize;
    restoredRange = { from: restorePos, to: restorePos + addedSize };
    // Shift subsequent insertion points by the restored slice's size.
    for (let index = 1; index < insertionPoints.length; index += 1) {
      const point = insertionPoints[index]!;
      insertionPoints[index] = { pos: point.pos + addedSize, slice: point.slice };
    }
  }
  view.dispatch(stripTr);

  // Step 2 (single history step): close prior history group, re-insert all owned dictated slices
  // (replacing the restored initial selection if present), and restore caret/selection.
  const commitTr = closeHistory(view.state.tr).setMeta(LIVE_DICTATION_META, {
    kind: "finalize-commit",
  } satisfies LiveDictationMeta);

  let cumulativeOffset = 0;
  const ranges: DictationSpan[] = [];
  for (let index = 0; index < insertionPoints.length; index += 1) {
    const point = insertionPoints[index]!;
    const capturedEntry = captured[index]!;
    const length = capturedEntry.to - capturedEntry.from;
    const beforeSize = commitTr.doc.content.size;
    const from = index === 0 && restoredRange ? restoredRange.from : point.pos + cumulativeOffset;
    if (index === 0 && restoredRange) {
      commitTr.replace(restoredRange.from, restoredRange.to, point.slice);
    } else {
      commitTr.replace(from, from, point.slice);
    }
    cumulativeOffset += commitTr.doc.content.size - beforeSize;
    ranges.push({ from, to: from + length });
  }

  const maxPos = commitTr.doc.content.size;
  commitTr.setSelection(
    TextSelection.between(
      commitTr.doc.resolve(Math.max(0, Math.min(savedAnchor, maxPos))),
      commitTr.doc.resolve(Math.max(0, Math.min(savedHead, maxPos))),
    ),
  );
  view.dispatch(commitTr);

  // Close history after commit so subsequent user typing starts its own undo step.
  view.dispatch(
    closeHistory(view.state.tr).setMeta(LIVE_DICTATION_META, {
      kind: "finalize-close",
    } satisfies LiveDictationMeta),
  );

  return { committed: true, ranges };
}

/**
 * Cancels live dictation, removing only text still owned by this dictation and restoring
 * any replaced initial selection without deleting manual user edits.
 */
export function cancelLiveDictation(view: LiveDictationTarget): void {
  const pluginState = getLiveDictationState(view);
  if (!pluginState.active) return;

  const ownedSpans = normalizeSpans([
    ...pluginState.committedSpans,
    ...(pluginState.tentativeSpan ? [pluginState.tentativeSpan] : []),
  ]);

  const tr = view.state.tr
    .setMeta("addToHistory", false)
    .setMeta(LIVE_DICTATION_META, { kind: "cancel" } satisfies LiveDictationMeta);

  if (ownedSpans.length > 0) {
    const firstFrom = ownedSpans[0]!.from;
    for (let index = ownedSpans.length - 1; index >= 0; index -= 1) {
      const span = ownedSpans[index]!;
      tr.delete(span.from, span.to);
    }
    if (pluginState.replacedSlice && pluginState.pendingSelection === null) {
      const restorePos = Math.min(firstFrom, tr.doc.content.size);
      const beforeSize = tr.doc.content.size;
      tr.replace(restorePos, restorePos, pluginState.replacedSlice);
      const addedSize = tr.doc.content.size - beforeSize;
      tr.setSelection(
        TextSelection.between(
          tr.doc.resolve(restorePos),
          tr.doc.resolve(Math.min(restorePos + addedSize, tr.doc.content.size)),
        ),
      );
    }
  }

  view.dispatch(tr);
}
