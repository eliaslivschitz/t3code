import { kindOfStop, wiresOf } from "./board.ts";
import type { Params } from "./types.ts";

/** Both canvases use the same path up to transcription. The speaker timeline is local to Sound. */
export function focusWay(full: boolean) {
  const source = full ? "isolate" : "gtcrn";
  const cards: Record<string, Params> = {
    gtcrn: { adaptive: true, strength: 1 },
    voiceprint: { model: "spk-base", threshold: full ? 0.39 : 0.46, span: 1.5, verify: true },
    "voiceprint-2": { model: "spk-v2", threshold: 0.5, span: 1.5, verify: true },
    vad: { level: 0.45, hang: 0.2 },
    logic: { mode: "and" },
    "logic-2": { mode: "and" },
    "gate-audio": { before: 0, invert: false },
  };
  return {
    title: full ? "אירוע · בידוד ואימות כפול" : "אירוע · סינון מהיר",
    note: full
      ? "ניקוי רעש, בידוד הקול השמור ושתי בדיקות קול לפני תמלול בעברית. ניסוי כבד"
      : "ניקוי רעש, זיהוי דיבור ובדיקת קול אחת לפני תמלול בעברית",
    cards,
    way: [
      `mic > gtcrn > ${full ? "isolate > " : ""}gate-audio > zipformer`,
      `${source} > vad > a/logic`,
      "gtcrn > voiceprint > b/logic",
      ...(full
        ? ["logic > a/logic-2", "isolate > voiceprint-2 > b/logic-2", "logic-2 > gate/gate-audio"]
        : ["logic > gate/gate-audio"]),
    ],
  };
}

export function focusNodes(full: boolean) {
  const { way, cards } = focusWay(full);
  const wires = wiresOf(full ? [...way, "mic > diarize"] : way);
  const ids = new Set(wires.flatMap((w) => [w.from, w.to]));
  return {
    wires,
    nodes: [...ids].map((id) => ({ id, type: kindOfStop(id), params: cards[id] ?? {} })),
  };
}

/** The runtime selects the backend per model, including CPU fallback. */
export function npuDefaultWay() {
  const base = focusWay(false);
  return {
    ...base,
    title: "רק הקול שלי · עברית חיה עם ניקוי רעש",
    note: "אחרי ניקוי רעש, דיבור שמתאים לקול השמור עובר לתמלול. הסינון עלול לפספס מילים או להעביר דיבור ברקע.",
    cards: {
      ...base.cards,
      voiceprint: { ...base.cards.voiceprint, learn: true },
    },
  };
}

export type DualSpeakerMode = "split-first" | "transcribe-first";

/** Experimental pipelines that keep the owner's speech in the draft and transcribe other voices separately. */
export function dualSpeakerWay(mode: DualSpeakerMode) {
  const voiceprint = { model: "spk-base", threshold: 0.45, span: 1.5, verify: false };
  if (mode === "split-first") {
    return {
      title: "ניסוי · פיצול קולות ואז תמלול (אני + אחרים)",
      note: "מחלק קודם את הקול שלך מול קולות אחרים ב־NPU, ומתמלל כל ערוץ בנפרד",
      cards: {
        gtcrn: { adaptive: true, strength: 1 },
        voiceprint,
        "gate-audio": { before: 0.25, invert: false },
        "gate-audio-2": { before: 0.25, invert: true },
      } as Record<string, Params>,
      way: [
        "mic > gtcrn > gate-audio > zipformer",
        "gtcrn > gate-audio-2 > zipformer-2 > other-voices",
        "gtcrn > voiceprint > gate/gate-audio",
        "voiceprint > gate/gate-audio-2",
      ],
      finalNode: "zipformer",
    };
  }
  return {
    title: "ניסוי · תמלול הכול ואז פיצול (אני + אחרים)",
    note: "מתמלל את כל השיחה ביחד ואז מפצל ב־NPU בין הטקסט שלך לקולות אחרים",
    cards: {
      gtcrn: { adaptive: true, strength: 1 },
      voiceprint,
      "gate-text": { before: 0.2, invert: false },
      "gate-text-2": { before: 0.2, invert: true },
    } as Record<string, Params>,
    way: [
      "mic > gtcrn > zipformer > gate-text",
      "zipformer > gate-text-2 > other-voices",
      "gtcrn > voiceprint > gate/gate-text",
      "voiceprint > gate/gate-text-2",
    ],
    finalNode: "gate-text",
  };
}

export function dualSpeakerNodes(mode: DualSpeakerMode) {
  const { way, cards } = dualSpeakerWay(mode);
  const wires = wiresOf(way);
  const ids = new Set(wires.flatMap((w) => [w.from, w.to]));
  return {
    wires,
    nodes: [...ids].map((id) => ({ id, type: kindOfStop(id), params: cards[id] ?? {} })),
  };
}

/** A named reference wins over list order. Never guess between different people. */
export function personalVoice(voices: readonly (readonly [string, string])[]) {
  const mine = voices.filter(([, name]) => name.trim() === "אני");
  return (mine.length === 1 ? mine[0] : voices.length === 1 ? voices[0] : undefined)?.[0];
}
