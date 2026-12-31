import { onlyPlace, reheardPlaces } from "@t3tools/client-runtime/voice-input/rehearing";
import type { SpeechReheard } from "@t3tools/contracts/speech";

export type TextSpan = {
  readonly start: number;
  readonly end: number;
};

export type MobileLiveDictationState = {
  readonly active: boolean;
  readonly anchorPos: number;
  readonly pendingSelection: TextSpan | null;
  readonly replacedText: string | null;
  readonly committedSpans: ReadonlyArray<TextSpan>;
  readonly tentativeSpan: TextSpan | null;
  readonly editedCurrentPhrase: boolean;
  readonly lastText: string;
};

function normalizeSpans(spans: ReadonlyArray<TextSpan>): ReadonlyArray<TextSpan> {
  const nonEmpty = spans
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<TextSpan> = [];
  for (const span of nonEmpty) {
    const prev = merged.at(-1);
    if (prev && span.start <= prev.end) {
      merged[merged.length - 1] = { start: prev.start, end: Math.max(prev.end, span.end) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

function diffStrings(
  prev: string,
  next: string,
): { readonly oldStart: number; readonly oldEnd: number; readonly newEnd: number } | null {
  if (prev === next) return null;
  let prefix = 0;
  const minLen = Math.min(prev.length, next.length);
  while (prefix < minLen && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return { oldStart: prefix, oldEnd: prevEnd, newEnd: nextEnd };
}

function editTouchesSpan(
  span: TextSpan,
  diff: { readonly oldStart: number; readonly oldEnd: number },
): boolean {
  if (diff.oldStart === diff.oldEnd) {
    return diff.oldStart > span.start && diff.oldStart < span.end;
  }
  return diff.oldEnd > span.start && diff.oldStart < span.end;
}

function mapPosition(
  pos: number,
  diff: { readonly oldStart: number; readonly oldEnd: number; readonly newEnd: number },
  bias: -1 | 1,
): number {
  const delta = diff.newEnd - diff.oldEnd;
  if (pos < diff.oldStart) return pos;
  if (pos > diff.oldEnd) return pos + delta;
  if (diff.oldStart === diff.oldEnd) {
    return bias > 0 ? diff.newEnd : diff.oldStart;
  }
  return bias > 0 ? diff.newEnd : diff.oldStart;
}

function needsLeadingSpace(charBefore: string, incoming: string): boolean {
  if (!incoming || /^\s/.test(incoming)) return false;
  if (!charBefore || /\s/.test(charBefore)) return false;
  // A picture's `![name](…)` is no exclamation mark.
  return !/^(?!!\[)[.,!?;:)\]}]/.test(incoming);
}

function needsTrailingSpace(outgoing: string, charAfter: string): boolean {
  if (!outgoing || /\s$/.test(outgoing)) return false;
  if (!charAfter || /\s/.test(charAfter)) return false;
  return !/^[.,!?;:)\]}]/.test(charAfter);
}

export function createMobileLiveDictationState(
  text: string,
  selection: TextSpan,
): MobileLiveDictationState {
  const start = Math.max(0, Math.min(selection.start, text.length));
  const end = Math.max(start, Math.min(selection.end, text.length));
  const hasSelection = end > start;
  return {
    active: true,
    anchorPos: start,
    pendingSelection: hasSelection ? { start, end } : null,
    replacedText: hasSelection ? text.slice(start, end) : null,
    committedSpans: [],
    tentativeSpan: null,
    editedCurrentPhrase: false,
    lastText: text,
  };
}

/** Reconciles any user typing/pasting/deletion that occurred between Hex updates. */
export function reconcileMobileUserEdit(
  state: MobileLiveDictationState,
  currentText: string,
): MobileLiveDictationState {
  if (!state.active) return state;
  const diff = diffStrings(state.lastText, currentText);
  if (!diff) return state;

  let anchorPos = mapPosition(state.anchorPos, diff, 1);
  let pendingSelection = state.pendingSelection;
  let replacedText = state.replacedText;
  let tentativeSpan = state.tentativeSpan;
  let editedCurrentPhrase = state.editedCurrentPhrase;

  if (pendingSelection) {
    if (editTouchesSpan(pendingSelection, diff)) {
      pendingSelection = null;
      replacedText = null;
    } else {
      const nextStart = mapPosition(pendingSelection.start, diff, 1);
      const nextEnd = mapPosition(pendingSelection.end, diff, -1);
      pendingSelection = nextEnd > nextStart ? { start: nextStart, end: nextEnd } : null;
      if (!pendingSelection) replacedText = null;
    }
  }

  if (tentativeSpan) {
    if (editTouchesSpan(tentativeSpan, diff)) {
      // User edited inside the tentative phrase: hand ownership to the user and ignore late revisions.
      editedCurrentPhrase = true;
      anchorPos = Math.max(mapPosition(tentativeSpan.end, diff, 1), diff.newEnd);
      tentativeSpan = null;
    } else {
      const nextStart = mapPosition(tentativeSpan.start, diff, 1);
      const nextEnd = mapPosition(tentativeSpan.end, diff, -1);
      tentativeSpan = nextEnd > nextStart ? { start: nextStart, end: nextEnd } : null;
    }
  }

  const nextCommitted: Array<TextSpan> = [];
  for (const span of state.committedSpans) {
    if (editTouchesSpan(span, diff)) {
      continue;
    }
    const nextStart = mapPosition(span.start, diff, 1);
    const nextEnd = mapPosition(span.end, diff, -1);
    if (nextEnd > nextStart) {
      nextCommitted.push({ start: nextStart, end: nextEnd });
    }
  }

  return {
    ...state,
    anchorPos: Math.max(0, Math.min(anchorPos, currentText.length)),
    pendingSelection,
    replacedText,
    committedSpans: normalizeSpans(nextCommitted),
    tentativeSpan,
    editedCurrentPhrase,
    lastText: currentText,
  };
}

export function applyMobileLiveUpdate(
  rawState: MobileLiveDictationState,
  update: { readonly add: string; readonly tentative: string; readonly unsaid?: boolean },
  currentText: string,
  currentSelection: TextSpan,
): {
  readonly nextState: MobileLiveDictationState;
  readonly nextText: string;
  readonly nextSelection: TextSpan;
  readonly changed: boolean;
} {
  if (!rawState.active) {
    return {
      nextState: rawState,
      nextText: currentText,
      nextSelection: currentSelection,
      changed: false,
    };
  }
  const state = reconcileMobileUserEdit(rawState, currentText);
  const trimmedAdd = update.add.trim();
  const trimmedTentative = update.tentative.trim();

  // The phrase the user edited ended without words, so what comes now is another one.
  let nextEdited = state.editedCurrentPhrase && !update.unsaid;
  const fixed = nextEdited ? "" : trimmedAdd;
  const live = nextEdited && !trimmedAdd ? "" : trimmedTentative;
  if (trimmedAdd) nextEdited = false;

  const hasIncoming = fixed.length > 0 || live.length > 0;
  let replaceStart: number;
  let replaceEnd: number;
  let pendingSelection = state.pendingSelection;

  if (state.tentativeSpan) {
    replaceStart = state.tentativeSpan.start;
    replaceEnd = state.tentativeSpan.end;
  } else if (pendingSelection && hasIncoming) {
    replaceStart = pendingSelection.start;
    replaceEnd = pendingSelection.end;
    pendingSelection = null;
  } else {
    replaceStart = state.anchorPos;
    replaceEnd = state.anchorPos;
  }

  replaceStart = Math.max(0, Math.min(replaceStart, currentText.length));
  replaceEnd = Math.max(replaceStart, Math.min(replaceEnd, currentText.length));

  const charBefore = replaceStart > 0 ? currentText[replaceStart - 1]! : "";
  const charAfter = replaceEnd < currentText.length ? currentText[replaceEnd]! : "";

  const combinedRaw = fixed && live ? `${fixed} ${live}` : fixed || live;
  const leadingSpace = needsLeadingSpace(charBefore, combinedRaw) ? " " : "";
  const trailingSpace = needsTrailingSpace(combinedRaw, charAfter) ? " " : "";

  const committedText = fixed ? `${leadingSpace}${fixed}` : "";
  const liveText = live ? `${fixed ? " " : leadingSpace}${live}` : "";
  const replacement = `${committedText}${liveText}${combinedRaw ? trailingSpace : ""}`;

  const currentSlice = currentText.slice(replaceStart, replaceEnd);
  if (
    replacement === currentSlice &&
    !fixed &&
    nextEdited === state.editedCurrentPhrase &&
    pendingSelection === state.pendingSelection
  ) {
    return {
      nextState: state,
      nextText: currentText,
      nextSelection: currentSelection,
      changed: false,
    };
  }

  const nextText = `${currentText.slice(0, replaceStart)}${replacement}${currentText.slice(replaceEnd)}`;
  const delta = replacement.length - (replaceEnd - replaceStart);

  const mappedCommitted = state.committedSpans.map((span) => {
    if (span.end <= replaceStart) return span;
    if (span.start >= replaceEnd) {
      return { start: span.start + delta, end: span.end + delta };
    }
    return span;
  });

  const committedEnd = replaceStart + committedText.length + (!liveText ? trailingSpace.length : 0);
  if (committedText.length > 0) {
    mappedCommitted.push({ start: replaceStart, end: committedEnd });
  }

  const tentativeStart = replaceStart + committedText.length;
  const tentativeEnd = replaceStart + replacement.length;
  const nextTentativeSpan =
    liveText.length > 0 ? { start: tentativeStart, end: tentativeEnd } : null;
  const nextAnchorPos = nextTentativeSpan ? nextTentativeSpan.end : committedEnd;

  const caretFollowed =
    currentSelection.start === currentSelection.end &&
    (currentSelection.start === replaceEnd || currentSelection.start === state.anchorPos);
  const diff = {
    oldStart: replaceStart,
    oldEnd: replaceEnd,
    newEnd: replaceStart + replacement.length,
  };
  const nextSelection: TextSpan = caretFollowed
    ? { start: nextAnchorPos, end: nextAnchorPos }
    : {
        start: Math.max(0, Math.min(mapPosition(currentSelection.start, diff, 1), nextText.length)),
        end: Math.max(0, Math.min(mapPosition(currentSelection.end, diff, 1), nextText.length)),
      };

  const nextState: MobileLiveDictationState = {
    active: true,
    anchorPos: nextAnchorPos,
    pendingSelection,
    replacedText: state.replacedText,
    committedSpans: normalizeSpans(mappedCommitted),
    tentativeSpan: nextTentativeSpan,
    editedCurrentPhrase: nextEdited,
    lastText: nextText,
  };

  return { nextState, nextText, nextSelection, changed: true };
}

/** The dictation once `diff` replaced words of it, without giving them to the user. */
function movedState(
  state: MobileLiveDictationState,
  diff: { readonly oldStart: number; readonly oldEnd: number; readonly newEnd: number },
  moved: (span: TextSpan) => TextSpan,
  lastText: string,
): MobileLiveDictationState {
  return {
    ...state,
    anchorPos: mapPosition(state.anchorPos, diff, state.anchorPos <= diff.oldStart ? -1 : 1),
    pendingSelection: state.pendingSelection && moved(state.pendingSelection),
    committedSpans: state.committedSpans.map(moved),
    tentativeSpan: state.tentativeSpan && moved(state.tentativeSpan),
    lastText,
  };
}

/** Puts words that a computer heard again where they stand, unless the user is there or was. */
export function applyMobileReheard(
  rawState: MobileLiveDictationState,
  words: readonly SpeechReheard[],
  currentText: string,
  currentSelection: TextSpan,
): {
  readonly nextState: MobileLiveDictationState;
  readonly nextText: string;
  readonly nextSelection: TextSpan;
  readonly changed: boolean;
  /** Some that found no place may find one once the user is done there. */
  readonly missed: readonly SpeechReheard[];
} {
  let state = reconcileMobileUserEdit(rawState, currentText);
  let text = currentText;
  let selection = currentSelection;
  const missed: SpeechReheard[] = [];
  for (const each of rawState.active ? words : []) {
    const place = onlyPlace(reheardPlaces(text, each, state.committedSpans));
    const isInside = (span: TextSpan | null) =>
      place && span && span.start < place.end && span.end > place.start;
    if (!place || isInside(selection) || isInside(state.tentativeSpan)) {
      missed.push(each);
      continue;
    }
    const diff = {
      oldStart: place.start,
      oldEnd: place.end,
      newEnd: place.start + place.text.length,
    };
    const moved = ({ start, end }: TextSpan): TextSpan => ({
      start: mapPosition(start, diff, start < place.end ? -1 : 1),
      end: mapPosition(end, diff, end <= place.start ? -1 : 1),
    });
    text = `${text.slice(0, place.start)}${place.text}${text.slice(place.end)}`;
    selection = moved(selection);
    state = movedState(state, diff, moved, text);
  }
  return {
    nextState: state,
    nextText: text,
    nextSelection: selection,
    changed: text !== currentText,
    missed,
  };
}

export function finishMobileLiveDictation(
  rawState: MobileLiveDictationState,
  finalAdd: string,
  currentText: string,
  currentSelection: TextSpan,
  unsaid = false,
  reheard: readonly SpeechReheard[] = [],
): {
  readonly nextText: string;
  readonly nextSelection: TextSpan;
  readonly changed: boolean;
  readonly ownedSpans: readonly TextSpan[];
} {
  const applied = applyMobileLiveUpdate(
    rawState,
    { add: finalAdd, tentative: "", unsaid },
    currentText,
    currentSelection,
  );
  const again = applyMobileReheard(
    applied.nextState,
    reheard,
    applied.nextText,
    applied.nextSelection,
  );
  return {
    nextText: again.nextText,
    nextSelection: again.nextSelection,
    changed: applied.changed || again.changed,
    ownedSpans: again.nextState.committedSpans,
  };
}

/** Removes only surviving dictation-owned spans and restores any displaced selection without touching user edits. */
export function cancelMobileLiveDictation(
  rawState: MobileLiveDictationState,
  currentText: string,
  currentSelection: TextSpan,
): { readonly nextText: string; readonly nextSelection: TextSpan; readonly changed: boolean } {
  if (!rawState.active) {
    return { nextText: currentText, nextSelection: currentSelection, changed: false };
  }
  const state = reconcileMobileUserEdit(rawState, currentText);
  const owned = normalizeSpans([
    ...state.committedSpans,
    ...(state.tentativeSpan ? [state.tentativeSpan] : []),
  ]);
  if (owned.length === 0) {
    return { nextText: currentText, nextSelection: currentSelection, changed: false };
  }
  const firstStart = owned[0]!.start;
  let nextText = currentText;
  for (let i = owned.length - 1; i >= 0; i -= 1) {
    const span = owned[i]!;
    nextText = `${nextText.slice(0, span.start)}${nextText.slice(span.end)}`;
  }
  if (state.replacedText !== null && state.pendingSelection === null) {
    const restorePos = Math.max(0, Math.min(firstStart, nextText.length));
    nextText = `${nextText.slice(0, restorePos)}${state.replacedText}${nextText.slice(restorePos)}`;
    return {
      nextText,
      nextSelection: { start: restorePos, end: restorePos + state.replacedText.length },
      changed: true,
    };
  }
  const clampedCaret = Math.max(0, Math.min(firstStart, nextText.length));
  return {
    nextText,
    nextSelection: { start: clampedCaret, end: clampedCaret },
    changed: true,
  };
}
