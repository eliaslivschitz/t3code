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

export function scheduleDraftCorrection(input: {
  readonly prepared: PreparedConnection;
  readonly canSend: () => boolean;
  readonly ownerKey: string;
  readonly text: string;
  readonly spans: readonly TextSpan[];
  readonly readText: () => string | null;
}): void {
  const spanRange = input.spans.length === 1 ? input.spans[0] : null;
  if (!spanRange || !draftCorrectionEnabled()) return;
  const span = input.text.slice(spanRange.start, spanRange.end);
  if (!span.trim()) return;
  const before = input.text.slice(Math.max(0, spanRange.start - 600), spanRange.start);
  const after = input.text.slice(spanRange.end, spanRange.end + 600);
  void runSpeech(
    correctEnvironmentDraft(
      input.prepared,
      { span: span.slice(0, 4_000), before, after, terms: [] },
      input.canSend,
    ),
  )
    .then(async (result) => {
      const current = input.readText();
      if (current?.slice(spanRange.start, spanRange.end) !== span) return;
      const range = { start: 0, end: span.length };
      const replacement = replacementForRange(
        span,
        range,
        acceptDraftEdits({ text: span, range, edits: result.edits }),
      );
      if (!replacement) return;
      const applied = await replaceComposerRange(input.ownerKey, {
        start: spanRange.start,
        end: spanRange.end,
        expected: span,
        replacement,
      });
      if (!applied.accepted) return;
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
    })
    .catch(() => undefined);
}
