import type {
  DictationPerf,
  PerfPlace,
  PerfPower,
  PerfWords,
} from "@t3tools/client-runtime/voice-input";
import { button, clock, complain, fill, h } from "../dom.ts";
import { MODELS } from "../models.ts";
import { clearPerf, keptPerf } from "../perf.ts";
import type { Store } from "../store.ts";

const seconds = (ms: number | null) =>
  ms === null ? "-" : `${(Math.max(0, ms) / 1000).toFixed(1)} שנ׳`;
const between = (from: number | null, to: number | null) =>
  from === null || to === null ? null : to - from;
/** Of the time that the sound took. Over 100% the text falls behind whoever speaks. */
const work = ({ audioMs, models }: DictationPerf) =>
  audioMs ? `${Math.round((100 * models.reduce((sum, m) => sum + m.totalMs, 0)) / audioMs)}%` : "-";
const PLACES: Readonly<Record<PerfPlace, string>> = {
  page: "CPU בתוך הדף",
  cpu: "CPU",
  gpu: "GPU",
  npu: "NPU",
};
const placesOf = (perf: Pick<DictationPerf["models"][number], "on" | "partial">) =>
  (["npu", "gpu", "cpu", "page"] as const)
    .filter((place) => perf.on[place])
    .map((place) => PLACES[place])
    .join(" + ") + (perf.partial ? " · חלקי" : "");
const HEAT = ["קר", "חמים", "חם", "חם מאוד", "קריטי", "חירום", "כיבוי"];
const phoneOf = ({
  thermalStatus,
  batteryPercent,
  batteryTempDeciC,
  batteryCurrentMicroAmps,
  charging,
}: PerfPower) =>
  [
    thermalStatus !== undefined && `הטלפון ${HEAT[thermalStatus] ?? thermalStatus}`,
    batteryTempDeciC !== undefined && `סוללה \u2066${(batteryTempDeciC / 10).toFixed(1)}°C\u2069`,
    batteryPercent !== undefined && `${batteryPercent}%`,
    batteryCurrentMicroAmps !== undefined &&
      `\u2066${Math.round(Math.abs(batteryCurrentMicroAmps) / 1000)} mA\u2069`,
    charging && "בטעינה",
  ]
    .filter(Boolean)
    .join(" · ");

/** A phone shows one line while somebody speaks, so this is all that fits there. */
export function perfLine(perf: DictationPerf) {
  const first = between(perf.speechMs, perf.tentativeMs ?? perf.finalMs);
  return [first !== null && `מילה אחרי ${seconds(first)}`, `חישוב ${work(perf)}`]
    .filter(Boolean)
    .join(" · ");
}
/** How the recognizer scored its own words. The scores are raw, so none of this is a share of errors. */
function wordScores({ scored, unscored, below, doubt, bins, draft }: PerfWords) {
  if (!scored) return h("small", {}, `${unscored} מילים · אין ציונים מהמנוע`);
  const most = Math.max(...bins),
    under = (count: number) => doubt > 0 && `${count} מתחת ל־${(doubt / 100).toFixed(2)}`;
  return h(
    "div",
    { class: "word-scores" },
    h(
      "span",
      {},
      [`ציון גולמי ל־${scored} מילים`, unscored > 0 && `${unscored} בלי ציון`, under(below)]
        .filter(Boolean)
        .join(" · "),
    ),
    h(
      "div",
      {
        class: "bins",
        role: "img",
        "aria-label": bins
          .flatMap((n, i) => (n ? [`מ־${i / 10} עד ${(i + 1) / 10}: ${n} מילים`] : []))
          .join(", "),
      },
      bins.map((n) => h("i", { style: `transform: scaleY(${(n / most).toFixed(3)})` })),
    ),
    h("small", { class: "num", dir: "ltr" }, h("span", {}, "0"), h("span", {}, "1")),
    draft &&
      draft.scored + draft.unscored > 0 &&
      h(
        "small",
        {},
        [
          `טיוטה: ${draft.scored + draft.unscored} מילים`,
          `${draft.replaced} הוחלפו או נעלמו`,
          draft.scored > 0 && under(draft.below),
        ]
          .filter(Boolean)
          .join(" · "),
      ),
  );
}
export function perfTable(perf: DictationPerf) {
  const total = perf.models.reduce((sum, m) => sum + m.totalMs, 0),
    late = perf.soundMs !== null && perf.soundMs < -500 ? -perf.soundMs : null;
  const facts: readonly (readonly [string, string])[] = [
    ["מילה ראשונה", seconds(between(perf.speechMs, perf.tentativeMs ?? perf.finalMs))],
    ["משפט ראשון", seconds(between(perf.speechMs, perf.finalMs))],
    ["הפער הגדול", seconds(perf.gapMs)],
    ["אחרי העצירה", seconds(perf.endMs)],
    ["תור מרבי", seconds(perf.queuedMs)],
    ["חישוב", work(perf)],
  ];
  return h(
    "div",
    { class: "perf" },
    h(
      "dl",
      {},
      facts.map(([name, value]) =>
        h("div", {}, h("dt", {}, name), h("dd", { class: "num" }, value)),
      ),
    ),
    // The small parts of a recognizer have its name too, and take next to nothing.
    perf.models
      .filter((m) => m.totalMs >= total / 20)
      .map((m) =>
        h(
          "div",
          { class: "model-perf" },
          h("span", {}, `${MODELS[m.model]?.label ?? m.model} · ${placesOf(m)}`),
          h(
            "span",
            { class: "num", dir: "ltr" },
            `${m.p50Ms} / ${m.p95Ms} ms × ${m.runs}`,
            m.loadMs !== undefined && ` · load ${(m.loadMs / 1000).toFixed(1)} s`,
          ),
          h(
            "div",
            { class: "meter" },
            h("i", { style: `transform: scaleX(${(m.totalMs / Math.max(1, total)).toFixed(3)})` }),
          ),
        ),
      ),
    perf.words && wordScores(perf.words),
    late !== null && h("small", {}, `${seconds(late)} של קול חיכו שהמודלים ייפתחו`),
    perf.power && h("small", {}, phoneOf(perf.power)),
  );
}

const ENDED = { finished: "", failed: "נכשלה", cancelled: "בוטלה" };
const WHEN = new Intl.DateTimeFormat("he", { dateStyle: "short", timeStyle: "short" });
/** The last real dictations of this device, which its dictation page keeps by itself. */
export function lastDictations(store: Store) {
  const list = h("div", { class: "story" }),
    el = h("div", {}, list);
  const load = async () => {
    const all = await keptPerf(store);
    fill(
      list,
      !all.length &&
        h(
          "small",
          {},
          store.lasting
            ? "אחרי ההכתבה הבאה במכשיר הזה יופיעו כאן המספרים שלה. מילים וקול לא נשמרים."
            : "בחלון הזה אי אפשר לראות הכתבות קודמות.",
        ),
      all.map((perf) =>
        h(
          "details",
          {},
          h(
            "summary",
            {},
            [
              WHEN.format(perf.at),
              clock(perf.audioMs / 1000),
              perfLine(perf),
              perf.ended && ENDED[perf.ended],
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          perfTable(perf),
        ),
      ),
      all.length > 0 &&
        h(
          "div",
          { class: "actions" },
          button("ניקוי הרשימה", "trash", () => void clearPerf(store).then(load, complain), {
            class: "b",
          }),
        ),
    );
  };
  return { el, load: () => void load().catch(complain) };
}
