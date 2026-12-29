import { DEFS } from "../registry.ts";
import { METRIC_IDS, METRICS } from "./measure.ts";
import { FEW, toImprove } from "./sure.ts";
import type { Delta, LabRun, Matrix, MetricId, Reading, Scored, Sureness } from "./types.ts";

/** Numbers and their units stay in this order inside Hebrew. */
export const say = (id: MetricId, reading: Pick<Reading, "value">) =>
  `\u2066${plain(id, reading)}\u2069`;
function plain(id: MetricId, { value }: Pick<Reading, "value">) {
  if (value === null) return "-";
  switch (METRICS[id].unit) {
    case "%":
      return `${(100 * value).toFixed(1)}%`;
    case "ms":
      return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
    case "x":
      return value.toFixed(3);
    default:
      return String(Math.round(value));
  }
}
/** The cards that were not tried, together where the reason is the same. */
export function leftOut(skipped: Matrix["skipped"]) {
  const why = new Map<string, string[]>();
  for (const s of skipped)
    why.set(s.why, [...(why.get(s.why) ?? []), DEFS.get(s.card)?.title ?? s.card]);
  return [...why].map(([reason, cards]) => `${reason}: ${cards.join(", ")}`);
}
export const VERDICTS: Readonly<Record<LabRun["verdict"]["kind"], string>> = {
  change: "יש מסלול טוב יותר",
  keep: "המסלול השמור הוא הטוב ביותר",
  thin: "אין מספיק ראיות להחליף מסלול",
};

const percent = (share: number) => `${Math.round(100 * share)}%`,
  /** Both numbers always, and a share only of enough words. */
  part = (some: number, of: number) =>
    `${some} מתוך ${of}` + (of < FEW ? " · מעט מדי לאחוז" : ` · ${percent(some / of)}`),
  range = ({ from, to }: Scored) => `\u2066${from.toFixed(1)}–${to.toFixed(1)}\u2069`,
  under = ({ to }: Scored) => `\u2066< ${to.toFixed(2)}\u2069`;
export interface Table {
  readonly title: string;
  readonly note?: string;
  readonly head: readonly string[];
  readonly rows: readonly (readonly string[])[];
}
/** What the scores of one combination are worth, for a page and for a file alike. */
export function sureTables(one: Sureness): {
  readonly facts: readonly string[];
  readonly tables: readonly Table[];
} {
  const { final, draft, recordings, reference } = one,
    written = final.wrong + final.wrongUnscored,
    all = written + final.omitted,
    replaced = draft.wrong + draft.wrongUnscored;
  return {
    facts: [
      toImprove(one),
      ...(recordings
        ? [
            `${recordings} הקלטות עם תמליל, ${reference} מילות ייחוס. נכתבו ${final.scored} מילים עם ציון ו־${final.unscored} בלי ציון.`,
            `שגיאות: ${final.substituted} מילים הוחלפו, ${final.inserted} נוספו ו־${final.omitted} לא נכתבו.`,
          ]
        : []),
      ...(final.scored && all
        ? [`לכל היותר אפשר לסמן לפי הציון ${final.wrong} מתוך ${all} השגיאות.`]
        : []),
      ...(final.apart
        ? [
            `מילה שגויה קיבלה ציון נמוך ממילה נכונה ב־${percent(final.apart.share)} מהזוגות. 50% זה מקרי, והגבול התחתון כאן ${percent(final.apart.low)}.`,
          ]
        : []),
    ],
    tables: [
      ...(final.scored
        ? [
            {
              title: "ציון גולמי מול טעויות",
              note: "הציון כמו שהמנוע נתן אותו. הוא לא אומר מה הסיכוי שהמילה נכונה.",
              head: ["ציון גולמי", "מילים", "שגויות"],
              rows: final.bins.map((b) => [
                range(b),
                String(b.words),
                b.words ? part(b.wrong, b.words) : "-",
              ]),
            },
            {
              title: "מה סימון היה מוצא",
              note: "בעמודה האחרונה נספרות גם מילים שלא נכתבו. אותן שום סף לא מוצא.",
              head: ["סף", "מסומנות", "מהן שגויות", "מהשגויות שנכתבו", "מכל השגיאות"],
              rows: final.marks.map((m) => [
                under(m),
                String(m.words),
                m.words ? part(m.wrong, m.words) : "-",
                written ? part(m.wrong, written) : "-",
                all ? part(m.wrong, all) : "-",
              ]),
            },
            {
              title: "שיעור הטעויות שנמדד בהקלטות האלה",
              note: final.measured.length
                ? `הערכה מכוילת מ־${recordings} הקלטות בלבד, נפרדת מהציון הגולמי. שום סימון לא משתמש בה.`
                : `צריך לפחות ${FEW} מילים עם ציון כדי להעריך.`,
              head: ["ציון גולמי", "מילים", "שיעור שגויות", "טווח של 95%"],
              rows: final.measured.map((m) => [
                range(m),
                String(m.words),
                percent(m.wrong / m.words),
                `\u2066${percent(m.low)}–${percent(m.high)}\u2069`,
              ]),
            },
          ]
        : []),
      ...(draft.scored
        ? [
            {
              title: "טיוטה מול הטקסט הסופי",
              note: `${draft.scored} מילות טיוטה עם ציון ו־${draft.unscored} בלי ציון, לפי הציון שבו כל אחת הופיעה לראשונה. ${replaced} מהן הוחלפו או נעלמו.`,
              head: ["ציון גולמי", "מילות טיוטה", "הוחלפו או נעלמו"],
              rows: draft.bins.map((b) => [
                range(b),
                String(b.words),
                b.words ? part(b.wrong, b.words) : "-",
              ]),
            },
            {
              title: "מה סימון בטיוטה היה מוצא",
              head: ["סף", "מסומנות", "מהן הוחלפו או נעלמו", "מכל אלה שהוחלפו או נעלמו"],
              rows: draft.marks.map((m) => [
                under(m),
                String(m.words),
                m.words ? part(m.wrong, m.words) : "-",
                replaced ? part(m.wrong, replaced) : "-",
              ]),
            },
          ]
        : []),
    ],
  };
}

const quoted = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
/** One line for a combination over everything, and one for each recording. Empty means not measured. */
export function csv({ rows, each, cases, baseline }: LabRun) {
  const names = new Map(cases.map((c) => [c.id, c.name])),
    line = (recording: string, rank: number | "", row: LabRun["rows"][number]) =>
      [
        recording,
        rank,
        row.combo,
        row.combo === baseline ? 1 : 0,
        row.title,
        row.cards,
        row.failed ?? "",
        row.risk ?? "",
        ...METRIC_IDS.map((id) => row.metrics[id].value ?? ""),
      ]
        .map(quoted)
        .join(",");
  return [
    [
      "recording",
      "rank",
      "graph",
      "baseline",
      "title",
      "cards",
      "failed",
      "risk",
      ...METRIC_IDS.map((id) => {
        const { unit } = METRICS[id];
        return `${id}_${unit === "%" ? "share" : unit === "x" ? "ratio" : unit}`;
      }),
    ].join(","),
    ...rows.map((row, i) => line("*", i + 1, row)),
    ...each.map((row) => line(names.get(row.case)!, "", row)),
  ].join("\r\n");
}

const safe = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const SHOWN = [
  "wer",
  "matched",
  "leakedShare",
  "leakedWords",
  "blockedShare",
  "longestCut",
  "edgeMisses",
  "firstTentative",
  "firstFinal",
  "largestGap",
  "endToFinal",
  "rtf",
] as const satisfies readonly MetricId[];
function sureHtml(one: Sureness) {
  const { facts, tables } = sureTables(one);
  return `<ul>${facts.map((f) => `<li>${safe(f)}`).join("")}</ul>${tables
    .map(
      ({ title, note, head, rows }) =>
        `<h4>${title}</h4>${note ? `<p class="dim">${safe(note)}</p>` : ""}${
          rows.length
            ? `<div class="wide"><table class="sure"><thead><tr>${head.map((c) => `<th>${c}`).join("")}</thead>${rows.map((r) => `<tr>${r.map((c) => `<td>${safe(c)}`).join("")}`).join("")}</table></div>`
            : ""
        }`,
    )
    .join("")}`;
}
const change = ({ metric, before, after, change }: Delta) =>
  `<tr class="${change}"><td>${METRICS[metric].label}<td>${say(metric, { value: before })}<td>${say(metric, { value: after })}<td>${{ better: "טוב יותר", worse: "גרוע יותר", same: "בתוך הרעש" }[change]}`;

/** One file with nothing outside it. It has numbers and names, and nothing that anybody said. */
export function html(run: LabRun) {
  const { verdict, rows, baseline, cases, each } = run,
    names = new Map(cases.map((c) => [c.id, c.name])),
    winner = rows.find((r) => r.combo === verdict.winner)!,
    table = (list: readonly (LabRun["rows"][number] & { readonly case?: string })[]) =>
      `<div class="wide"><table><thead><tr><th>#<th>מסלול${SHOWN.map((id) => `<th title="${safe(METRICS[id].means)}">${METRICS[id].label}`).join("")}</thead>${list
        .map(
          (r, i) =>
            `<tr class="${r.combo === baseline ? "base" : r.combo === verdict.winner ? "win" : ""}"><td>${i + 1}<td>${safe(r.title)}${[r.failed, r.risk].map((s) => (s ? `<small>${safe(s)}</small>` : "")).join("")}${SHOWN.map((id) => `<td title="${safe(r.metrics[id].why ?? "")}">${say(id, r.metrics[id])}`).join("")}`,
        )
        .join("")}</table></div>`;
  const unknown = METRIC_IDS.flatMap((id) => {
    const why = rows.find((r) => r.combo === baseline)?.metrics[id].why;
    return why ? [`<li>${METRICS[id].label}: ${safe(why)}`] : [];
  });
  return `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>מעבדת רגרסיה</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui;margin:auto;max-width:1200px;padding:16px}h1,h2{line-height:1.2}.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:6px 8px;text-align:start;border-bottom:1px solid #8884;white-space:nowrap}th{font-size:12px}table:not(.sure) td:nth-child(2){white-space:normal;min-width:180px}small{display:block;color:#b45}.base{background:#8882}.win{background:#0a82}.better td:last-child{color:#0a7d4a}.worse td:last-child{color:#c33}.dim{color:#888}</style>
<h1>${VERDICTS[verdict.kind]}</h1><p>מקום ראשון בטבלה: <strong>${safe(winner.title)}</strong></p>
${verdict.reasons.length ? `<ul>${verdict.reasons.map((r) => `<li>${safe(r)}`).join("")}</ul>` : ""}
${verdict.deltas.length ? `<h2>מול המסלול השמור</h2><div class="wide"><table><thead><tr><th>מדד<th>שמור<th>ראשון<th>ההפרש</thead>${verdict.deltas.map(change).join("")}</table></div>` : ""}
${run.regressions.length ? `<h2>גרוע יותר מההרצה הקודמת</h2><div class="wide"><table><thead><tr><th>מסלול<th>מדד<th>קודם<th>עכשיו</thead>${run.regressions.map((r) => `<tr class="worse"><td>${safe(r.title)}<td>${METRICS[r.metric].label}<td>${say(r.metric, { value: r.before })}<td>${say(r.metric, { value: r.after })}`).join("")}</table></div>` : ""}
<h2>כל המסלולים</h2>${table(rows)}
<h2>כמה המנוע בטוח במילים, במסלול השמור</h2>${run.sure
    .filter((s) => s.combo === baseline)
    .map(sureHtml)
    .join("")}
<details><summary>הציונים בשאר המסלולים</summary>${run.sure
    .filter((s) => s.combo !== baseline)
    .map((s) => `<h3>${safe(s.title)}</h3>${sureHtml(s)}`)
    .join("")}</details>
${unknown.length ? `<h2>לא נמדד</h2><ul>${unknown.join("")}</ul>` : ""}
<details><summary>לפי הקלטה</summary>${cases.map((c) => `<h3>${safe(names.get(c.id)!)} · ${c.seconds.toFixed(1)} s · ${c.words} מילות ייחוס</h3>${table(each.filter((r) => r.case === c.id))}`).join("")}</details>
<p class="dim">${new Date(run.at).toISOString()} · ${safe(run.machine)} · קוד ${safe(run.code)}${run.dropped ? ` · ${run.dropped} צירופים נוספים מעבר למגבלה לא נוסו` : ""}${leftOut(
    run.skipped,
  )
    .map((s) => ` · ${safe(s)}`)
    .join("")}</p></html>`;
}

/** 16-bit samples at 16 kHz. Anything else is refused, because guessing would change what is measured. */
export function wavSamples(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    name = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 44 || name(0) !== "RIFF" || name(8) !== "WAVE")
    throw new Error("not a WAV file");
  let channels = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true),
      body = at + 8;
    if (name(at) === "fmt ") {
      channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true),
        bits = view.getUint16(body + 14, true);
      if (view.getUint16(body, true) !== 1 || bits !== 16 || rate !== 16_000)
        throw new Error(`expected 16-bit PCM at 16000 Hz, got ${bits}-bit at ${rate} Hz`);
    } else if (name(at) === "data") {
      if (!channels) throw new Error("WAV data comes before its format");
      const frames = Math.floor(Math.min(size, bytes.length - body) / (2 * channels));
      return Float32Array.from({ length: frames }, (_, i) => {
        let sum = 0;
        for (let c = 0; c < channels; c++)
          sum += view.getInt16(body + 2 * (i * channels + c), true) / 32768;
        return sum / channels;
      });
    }
    at = body + size + (size % 2);
  }
  throw new Error("WAV has no data");
}
/** "12-18, 1:04-1:10" in seconds or minutes. */
export function parseSpans(text: string) {
  const seconds = (s: string) => s.split(":").reduce((sum, part) => 60 * sum + Number(part), 0);
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [from = NaN, to = NaN] = part.split(/[-–]/).map((s) => seconds(s.trim()));
      if (!(to > from)) throw new Error(`לא הבנתי את הקטע ״${part}״. כותבים כך: 0:12-0:18`);
      return [from, to] as const;
    });
}
