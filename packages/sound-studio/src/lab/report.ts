import { DEFS } from "../registry.ts";
import { METRIC_IDS, METRICS } from "./measure.ts";
import type { Delta, LabRun, Matrix, MetricId, Reading } from "./types.ts";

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
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui;margin:auto;max-width:1200px;padding:16px}h1,h2{line-height:1.2}.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:6px 8px;text-align:start;border-bottom:1px solid #8884;white-space:nowrap}th{font-size:12px}td:nth-child(2){white-space:normal;min-width:180px}small{display:block;color:#b45}.base{background:#8882}.win{background:#0a82}.better td:last-child{color:#0a7d4a}.worse td:last-child{color:#c33}.dim{color:#888}</style>
<h1>${VERDICTS[verdict.kind]}</h1><p>מקום ראשון בטבלה: <strong>${safe(winner.title)}</strong></p>
${verdict.reasons.length ? `<ul>${verdict.reasons.map((r) => `<li>${safe(r)}`).join("")}</ul>` : ""}
${verdict.deltas.length ? `<h2>מול המסלול השמור</h2><div class="wide"><table><thead><tr><th>מדד<th>שמור<th>ראשון<th>ההפרש</thead>${verdict.deltas.map(change).join("")}</table></div>` : ""}
${run.regressions.length ? `<h2>גרוע יותר מההרצה הקודמת</h2><div class="wide"><table><thead><tr><th>מסלול<th>מדד<th>קודם<th>עכשיו</thead>${run.regressions.map((r) => `<tr class="worse"><td>${safe(r.title)}<td>${METRICS[r.metric].label}<td>${say(r.metric, { value: r.before })}<td>${say(r.metric, { value: r.after })}`).join("")}</table></div>` : ""}
<h2>כל המסלולים</h2>${table(rows)}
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
