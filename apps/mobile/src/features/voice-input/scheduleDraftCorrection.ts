import {
  acceptDraftEdits,
  correctEnvironmentDraft,
  replacementForRange,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";

import { replaceComposerRange, setComposerCorrectionUndo } from "./composerRangeReplace";
import { draftCorrectionEnabled } from "./draftCorrectionPreference";
import { runSpeech } from "./voiceDestination";
import type { TextSpan } from "./mobileLiveDictation";

export type DraftCorrectionState = "correcting" | "applied" | "skipped" | "cancelled" | "failed";
export type DraftCorrectionPreview = { readonly before: string; readonly after: string };

export async function scheduleDraftCorrection(input: {
  readonly prepared: PreparedConnection;
  readonly canSend: () => boolean;
  readonly ownerKey: string;
  readonly text: string;
  readonly spans: readonly TextSpan[];
  readonly readText: () => string | null;
  readonly commitText: (text: string) => boolean;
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
    const replacement = replacementForRange(
      span,
      range,
      acceptDraftEdits({ text: span, range, edits: result.edits }),
    );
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
    setComposerCorrectionUndo({
      key: input.ownerKey,
      run: () => {
        void replaceComposerRange(input.ownerKey, {
          start: spanRange.start,
          end: spanRange.start + replacement.length,
          expected: replacement,
          replacement: span,
        });
        setComposerCorrectionUndo(null);
      },
    });
    input.onApplied?.({ before: span, after: replacement });
    return report("applied");
  } catch {
    return report(current() ? "failed" : "cancelled");
  }
}
