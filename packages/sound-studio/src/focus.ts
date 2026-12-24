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

/** A named reference wins over list order. Never guess between different people. */
export function personalVoice(voices: readonly (readonly [string, string])[]) {
  const mine = voices.filter(([, name]) => name.trim() === "אני");
  return (mine.length === 1 ? mine[0] : voices.length === 1 ? voices[0] : undefined)?.[0];
}
