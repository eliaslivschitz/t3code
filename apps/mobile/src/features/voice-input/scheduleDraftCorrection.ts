import {
  acceptDraftEdits,
  correctEnvironmentDraft,
  replacementForRange,
  type DraftCorrectionEdit,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";

import {
  composerCorrectionUndo,
  replaceComposerRange,
  setComposerCorrectionUndo,
} from "./composerRangeReplace";
import { draftCorrectionEnabled } from "./draftCorrectionPreference";
import { runSpeech } from "./voiceDestination";
import type { TextSpan } from "./mobileLiveDictation";

export type DraftCorrectionState = "correcting" | "applied" | "skipped" | "cancelled" | "failed";
export type DraftCorrectionPreview = {
  readonly id: string;
  readonly before: string;
  readonly after: string;
  readonly edits: readonly DraftCorrectionEdit[];
};

let nextCorrectionSeq = 0;

function countOverlapping(haystack: string, needle: string, fromIndex: number): number {
  if (!needle) return 0;
  let count = 0;
  let index = fromIndex;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count += 1;
    index += 1;
  }
  return count;
}

export async function scheduleDraftCorrection(input: {
  readonly prepared: PreparedConnection;
  readonly canSend: () => boolean;
  readonly ownerKey: string;
  readonly resetGeneration?: number;
  readonly readResetGeneration?: () => number;
  readonly text: string;
  readonly spans: readonly TextSpan[];
  readonly readText: () => string | null;
  readonly commitText: (text: string) => boolean;
  readonly commitUndoText?: (text: string) => boolean;
  readonly isCurrent?: () => boolean;
  readonly onState?: (state: DraftCorrectionState) => void;
  readonly onApplied?: (preview: DraftCorrectionPreview) => void;
}): Promise<DraftCorrectionState> {
  const report = (state: DraftCorrectionState) => {
    input.onState?.(state);
    return state;
  };
  const spanRange = input.spans.length === 1 ? input.spans[0] : null;
  if (!spanRange || !draftCorrectionEnabled()) return report("skipped");
  const span = input.text.slice(spanRange.start, spanRange.end);
  if (!span.trim()) return report("skipped");
  const before = input.text.slice(Math.max(0, spanRange.start - 600), spanRange.start);
  const after = input.text.slice(spanRange.end, spanRange.end + 600);
  report("correcting");
  const current = () => input.isCurrent?.() !== false && input.readText() === input.text;
  try {
    const result = await runSpeech(
      correctEnvironmentDraft(
        input.prepared,
        { span: span.slice(0, 4_000), before, after, terms: [] },
        input.canSend,
      ),
    );
    if (!current()) return report("cancelled");
    const range = { start: 0, end: span.length };
    const accepted = acceptDraftEdits({ text: span, range, edits: result.edits });
    const replacement = replacementForRange(span, range, accepted);
    if (!replacement) return report("skipped");
    const applied = await replaceComposerRange(input.ownerKey, {
      start: spanRange.start,
      end: spanRange.end,
      expected: span,
      replacement,
    });
    if (!applied.accepted) return report(current() ? "failed" : "cancelled");
    const expectedText =
      input.text.slice(0, spanRange.start) + replacement + input.text.slice(spanRange.end);
    if (applied.value !== expectedText) return report(current() ? "failed" : "cancelled");
    if (input.isCurrent?.() === false) return report("cancelled");
    const committedText = input.readText();
    if (committedText !== expectedText) {
      if (committedText !== input.text || !input.commitText(expectedText))
        return report(current() ? "failed" : "cancelled");
      if (input.readText() !== expectedText) return report("failed");
    }
    const prefix = input.text.slice(0, spanRange.start);
    const afterSpanStart = spanRange.start + replacement.length;
    const expectedOccurrencesAfter = countOverlapping(
      expectedText,
      replacement,
      spanRange.start + 1,
    );
    const initialResetGen = input.resetGeneration ?? 0;
    const resetUnchanged = () =>
      input.readResetGeneration === undefined || input.readResetGeneration() === initialResetGen;
    const id = `correction-${++nextCorrectionSeq}`;
    setComposerCorrectionUndo({
      ownerKey: input.ownerKey,
      resetGeneration: initialResetGen,
      correctionId: id,
      run: async () => {
        const clearSelf = () => {
          if (composerCorrectionUndo()?.correctionId === id) {
            setComposerCorrectionUndo(null);
          }
        };
        const beforeUndo = input.readText();
        if (
          !resetUnchanged() ||
          beforeUndo === null ||
          !beforeUndo.startsWith(prefix) ||
          beforeUndo.slice(spanRange.start, afterSpanStart) !== replacement ||
          countOverlapping(beforeUndo, replacement, spanRange.start + 1) > expectedOccurrencesAfter
        ) {
          clearSelf();
          return false;
        }
        const reverted = await replaceComposerRange(input.ownerKey, {
          start: spanRange.start,
          end: afterSpanStart,
          expected: replacement,
          replacement: span,
        });
        if (!reverted.accepted || !resetUnchanged()) {
          clearSelf();
          return false;
        }
        const afterUndo = input.readText();
        if (afterUndo === reverted.value) {
          clearSelf();
          return true;
        }
        if (afterUndo === beforeUndo) {
          const committed = input.commitUndoText?.(reverted.value) === true;
          clearSelf();
          return committed && input.readText() === reverted.value;
        }
        // Draft moved during the async native call; keep later user edits instead of overwriting.
        clearSelf();
        return (
          afterUndo !== null &&
          afterUndo.startsWith(prefix) &&
          afterUndo.slice(spanRange.start, spanRange.start + span.length) === span
        );
      },
    });
    input.onApplied?.({ id, before: span, after: replacement, edits: accepted });
    return report("applied");
  } catch {
    return report(current() ? "failed" : "cancelled");
  }
}
