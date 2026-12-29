import { button, h, fill, megabytes } from "../dom.ts";
import { MODELS } from "../models.ts";
import { phone } from "../native.ts";
import {
  checkBlocked,
  checkNpu,
  isFaster,
  PIECE_SECONDS,
  type NpuReport,
  type Sustained,
  type Timing,
} from "../npu.ts";

const ENCODER = "asr-enc",
  SECONDS = 60;
const HEAT = ["רגיל", "קל", "בינוני", "חמור", "קריטי", "חירום", "לפני כיבוי"];

/** One comparison at a time, also when another card shows it. */
let running: { readonly stop: AbortController; step: string; loading: string } | undefined,
  problem = "",
  panel: HTMLElement | undefined,
  /** Bytes on the phone. They stay when a check was stopped or an update made it count no more. */
  stored = 0,
  again = () => {},
  example: (() => Promise<Float32Array>) | undefined;

/** Numbers keep their order inside a line of Hebrew. */
const ltr = (text: string) => `\u2066${text}\u2069`;
const ms = (value: number) =>
  ltr(value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value.toFixed(1)} ms`);

type Row = readonly [title: string, npu: string | undefined, cpu: string | undefined];
const timed = (npu: Timing, cpu: Timing): Row[] => [
  ["זמן לקטע, חציון", ms(npu.p50), ms(cpu.p50)],
  ["זמן לקטע, p95", ms(npu.p95), ms(cpu.p95)],
  ["פתיחת המודל", ms(npu.loadMs - npu.compileMs), ms(cpu.loadMs)],
  ["הידור, פעם אחת", npu.compileMs ? ms(npu.compileMs) : "היה מוכן", "אין"],
];
/** What a minute without a break did to the phone, in its own numbers. */
function worked({ chunks, seconds, power }: Sustained) {
  const first = power[0],
    last = power.at(-1),
    known = <K extends keyof (typeof power)[number]>(key: K) =>
      power.flatMap((p) => (p[key] === undefined ? [] : [Number(p[key])])),
    // The first reading is from before the work began.
    currents = known("batteryCurrentMicroAmps").slice(1),
    heat = known("thermalStatus"),
    headroom = known("thermalHeadroom"),
    change = (
      key: "batteryTempDeciC" | "chargeCounterMicroAmpHours",
      show: (v: number) => string,
    ) =>
      first?.[key] === undefined || last?.[key] === undefined
        ? undefined
        : ltr(`${show(first[key])} → ${show(last[key])}`);
  return {
    chunks: ltr(`${chunks} / ${Math.round(seconds)} s`),
    current: currents.length
      ? ltr(
          `${Math.round(currents.reduce((a, b) => a + b, 0) / currents.length).toLocaleString("en")} µA`,
        )
      : undefined,
    charge: change("chargeCounterMicroAmpHours", (v) => `${v.toLocaleString("en")} µAh`),
    battery: change("batteryTempDeciC", (v) => `${(v / 10).toFixed(1)}°C`),
    heat: heat.length ? (HEAT[Math.max(...heat)] ?? String(Math.max(...heat))) : undefined,
    headroom: headroom.length ? ltr(Math.max(...headroom).toFixed(2)) : undefined,
  };
}
function table(rows: readonly Row[]) {
  const cell =
    "padding-block: 4px; padding-inline-end: 8px; text-align: start; vertical-align: top; font-weight: normal";
  return h(
    "table",
    { style: "width: 100%; border-spacing: 0" },
    h(
      "tr",
      {},
      ["", "NPU", "CPU"].map((name) => h("th", { scope: "col", style: cell }, name)),
    ),
    rows.map(([title, npu, cpu]) =>
      h(
        "tr",
        {},
        h("th", { scope: "row", style: cell }, title),
        [npu, cpu].map((v) => h("td", { style: cell }, v ?? "הטלפון לא מדווח")),
      ),
    ),
  );
}
function results(report: NpuReport) {
  const { npu, cpu, long } = report,
    rows = npu && cpu ? timed(npu, cpu) : [],
    charging = long && [...long.npu.power, ...long.cpu.power].some((p) => p.charging);
  if (long) {
    const a = worked(long.npu),
      b = worked(long.cpu);
    rows.push(
      ["קטעים בעומס רצוף", a.chunks, b.chunks],
      ["חום הסוללה", a.battery, b.battery],
      ["דרגת חום גבוהה ביותר", a.heat, b.heat],
      ["עומס חום צפוי, מתוך 1", a.headroom, b.headroom],
      ["זרם סוללה ממוצע", a.current, b.current],
      ["מטען הסוללה", a.charge, b.charge],
    );
  }
  return [
    h(
      "small",
      {},
      `אותו מודל על שני המעבדים: דמיון ${ltr(report.cosine.toFixed(6))}, הפרש גדול ביותר ${ltr(report.maxAbs.toFixed(4))}, ${report.tokens} חלקי מילים. ${report.sameAsToday ? "המילים זהות גם למודל של היום." : "במודל של היום יוצאות מילים קצת אחרות."}`,
    ),
    rows.length > 0 && table(rows),
    npu &&
      cpu &&
      h(
        "p",
        { class: isFaster(report) ? "said" : "said warn" },
        isFaster(report)
          ? "בבדיקה הזאת ה־NPU היה מהיר יותר מה־CPU."
          : "בבדיקה הזאת ה־NPU לא היה מהיר יותר מה־CPU, ולכן לא כדאי לבחור בו.",
      ),
    charging &&
      h(
        "p",
        { class: "said warn" },
        "הטלפון היה מחובר למטען. אי אפשר להשוות את זרם הסוללה ואת המטען.",
      ),
    rows.length > 0 &&
      h(
        "small",
        {},
        `כל קטע הוא ${PIECE_SECONDS} שניות של דיבור. ה־CPU נמדד במנוע של הטלפון. הכתבה בלי אימות קול מריצה אותו בתוך הדף, והזמן שלה לא נמדד כאן.`,
      ),
    long &&
      h(
        "small",
        {},
        "ה־CPU עבד ראשון, ולכן ה־NPU התחיל בטלפון חם יותר. הזרם כולל גם את המסך. מדקה של עומס אי אפשר לדעת כמה זמן הסוללה תחזיק.",
      ),
  ];
}

async function weigh() {
  stored = (await phone?.stored(ENCODER).catch(() => 0)) ?? 0;
  again();
}
async function start() {
  const line = phone!,
    before = line.onLoad,
    mine = (running = { stop: new AbortController(), step: "", loading: "" });
  problem = "";
  line.onLoad = (label, got, total) => {
    before?.(label, got, total);
    mine.loading = got < total ? `${label} · ${Math.round((100 * got) / total)}%` : "";
    draw();
  };
  try {
    await checkNpu(line, await example!(), {
      signal: mine.stop.signal,
      seconds: SECONDS,
      tell: (step) => {
        mine.step = step;
        draw();
      },
    });
  } catch (e) {
    problem = mine.stop.signal.aborted
      ? "הבדיקה הופסקה, ולא נשמרה ממנה תוצאה."
      : `הבדיקה לא הסתיימה: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (before) line.onLoad = before;
    running = undefined;
    again();
    void weigh();
  }
}

function draw() {
  if (!panel) return;
  const blocked = checkBlocked(phone),
    check = phone?.checks?.get(ENCODER),
    { file } = MODELS[ENCODER]!.checked!,
    remove =
      stored > 0 &&
      !running &&
      button(
        `למחוק את המודל של ה־NPU · ${megabytes(stored)}`,
        "trash",
        () =>
          void phone!
            .judge(ENCODER)
            .catch((e: Error) => (problem = e.message))
            .then(weigh),
        { class: "b quiet" },
      );
  if (blocked)
    return fill(
      panel,
      h("span", { class: "label" }, "NPU"),
      h("small", {}, !example && "t3plusSound" in globalThis ? "מתחבר למנוע של הטלפון." : blocked),
      remove && h("div", { class: "actions" }, remove),
    );
  fill(
    panel,
    h("span", { class: "label" }, "בדיקת NPU מול CPU"),
    running
      ? h("p", { class: "said", role: "status" }, running.loading || running.step || "מתחיל")
      : h(
          "p",
          { class: check && !check.passed ? "said bad" : "said" },
          !check
            ? "המודל הזה עוד לא נבדק על ה־NPU של הטלפון. עד שהבדיקה תעבור הוא ירוץ על ה־CPU, גם אם נבחר NPU."
            : check.passed
              ? `הבדיקה עברה ב־${new Date(check.at).toLocaleString("he-IL")}. אפשר לבחור NPU. עדכון של האפליקציה או של הטלפון ידרוש בדיקה חדשה.`
              : `לא להשתמש ב־NPU בטלפון הזה. ${check.why ?? ""}`,
        ),
    problem && h("p", { class: "said warn" }, problem),
    check?.report && results(check.report),
    !running &&
      h(
        "small",
        {},
        `הבדיקה מורידה ${megabytes(file.bytes + MODELS[ENCODER]!.cpu.bytes)} בפעם הראשונה ונמשכת כמה דקות. כדאי לנתק מהמטען ולהשאיר את המסך דולק. הדיבור הוא דוגמה מובנית, ולא הקלטה שלך.`,
      ),
    h(
      "div",
      { class: "actions" },
      running
        ? button("ביטול", "close", () => running?.stop.abort(), { class: "b" })
        : button("בדיקת NPU מול CPU", "check", () => void start().catch(() => undefined), {
            class: "b main",
          }),
      remove,
    ),
  );
}

/** The page is connected to the phone, if it has one, and this is the speech that it carries. */
export function npuReady(speech: () => Promise<Float32Array>) {
  example = speech;
  draw();
  void weigh();
}
/** The comparison and what came of it, for every card that has this encoder. */
export function npuPanel(refresh: () => void) {
  again = () => {
    draw();
    refresh();
  };
  panel ??= h("div", { class: "field" });
  draw();
  return panel;
}
