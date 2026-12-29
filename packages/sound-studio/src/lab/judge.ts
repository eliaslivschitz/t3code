import { checksOf, gateOf, hash } from "./grid.ts";
import { measure, METRIC_IDS, METRICS, STRETCH } from "./measure.ts";
import { distinct, FRAME_MS, keyOf } from "./run.ts";
import { surenessOf } from "./sure.ts";
import type {
  Case,
  Combo,
  Delta,
  Heard,
  LabRun,
  Matrix,
  Measures,
  MetricId,
  Reading,
  Row,
  Source,
  Verdict,
} from "./types.ts";

/** Fewer than this say little about a voice, however clear their numbers are. */
const ENOUGH_RECORDINGS = 3,
  ENOUGH_WORDS = 150,
  /** Up to a hundred are compared at once, so the usual 2 would call a winner by chance. */
  ENOUGH_SIGMAS = 3,
  /** Twenty decisions of a voice check, which hears half a second at a time. */
  ENOUGH_FOREIGN_S = 10;

function together(id: MetricId, readings: readonly Reading[]): Reading {
  const known = readings.filter((r) => r.value !== null),
    weight = known.reduce((n, r) => n + r.weight, 0),
    { over } = METRICS[id];
  if (!known.length) return { value: null, weight: 0, why: readings[0]?.why ?? "אין הקלטות" };
  const values = known.map((r) => r.value!);
  return {
    weight,
    value:
      over === "sum"
        ? values.reduce((a, b) => a + b, 0)
        : over === "most"
          ? Math.max(...values)
          : known.reduce((n, r) => n + r.value! * r.weight, 0) / weight,
  };
}
const pooled = (each: readonly Measures[]) =>
  Object.fromEntries(
    METRIC_IDS.map((id) => [
      id,
      together(
        id,
        each.map((m) => m.metrics[id]),
      ),
    ]),
  ) as Record<MetricId, Reading>;

/** Accuracy, then foreign words, then cuts, then speed. */
const ORDER = [
  "wer",
  "leakedWords",
  "leakedShare",
  "blockedShare",
  "longestCut",
  "edgeMisses",
  "endToFinal",
  "firstTentative",
  "rtf",
] as const satisfies readonly MetricId[];
/** In whole steps, because a comparison with "about the same" in it has no order. */
const steps = (id: MetricId, { value }: Reading) =>
  value === null ? Infinity : Math.round(value / METRICS[id].step + 1e-9);
function rank(a: Row, b: Row) {
  if (!a.failed !== !b.failed) return a.failed ? 1 : -1;
  for (const id of ORDER) {
    const x = steps(id, a.metrics[id]),
      y = steps(id, b.metrics[id]);
    if (x !== y) return METRICS[id].better === "lower" ? x - y : y - x;
  }
  return a.cards - b.cards;
}

const LEAKS = ["leakedShare", "leakedWords"] as const satisfies readonly MetricId[];
/** Seconds of somebody else's speech in which it is known what came through, as sound and as words. */
const leakSeconds = ({ metrics }: Row) =>
  LEAKS.some((id) => metrics[id].value === null)
    ? 0
    : (metrics.leakedShare.weight * FRAME_MS) / 1000;
const UNKNOWN = "הסינון שונה, ולא נמדד כמה מקולות אחרים נכנס";
/** Why a way may let in more of the others than the saved one, which lets in only its owner. */
function riskOf(row: Row, baseline: Row, steps: Combo["steps"], saved: Combo["steps"]) {
  if (!checksOf(saved) || row.combo === baseline.combo) return undefined;
  if (checksOf(steps) !== checksOf(saved)) return "בלי בדיקת הקול של המסלול השמור";
  if (Math.min(leakSeconds(row), leakSeconds(baseline)) < ENOUGH_FOREIGN_S)
    return gateOf(steps) === gateOf(saved) ? undefined : UNKNOWN;
  return LEAKS.some(
    (id) => row.metrics[id].value! - baseline.metrics[id].value! >= METRICS[id].step - 1e-9,
  )
    ? "נכנס יותר מקולות אחרים"
    : undefined;
}

export function deltas(
  before: Row["metrics"],
  after: Row["metrics"],
  noise: LabRun["noise"] = {},
): Delta[] {
  return METRIC_IDS.flatMap((metric): Delta[] => {
    const a = before[metric].value,
      b = after[metric].value,
      { better, step } = METRICS[metric];
    // Whoever runs first opens the models for all the others.
    if (a === null || b === null || metric === "load") return [];
    const far = Math.abs(b - a) >= Math.max(step, 2 * (noise[metric] ?? 0)) - 1e-9;
    return [
      {
        metric,
        before: a,
        after: b,
        change: !far ? "same" : b < a === (better === "lower") ? "better" : "worse",
      },
    ];
  });
}

/** How far what `b` won is from chance, by the stretches in which it and `a` are not the same. */
function sigmas(a: readonly Measures[], b: readonly Measures[]) {
  let sum = 0,
    squares = 0;
  a.forEach(({ right = [] }, i) => {
    for (let at = 0; at < right.length; at += STRETCH) {
      let won = 0;
      for (let word = at; word < Math.min(right.length, at + STRETCH); word++)
        won += Number(b[i]!.right?.[word] ?? false) - Number(right[word]);
      sum += won;
      squares += won * won;
    }
  });
  return squares ? sum / Math.sqrt(squares) : 0;
}

function judge(
  rows: readonly Row[],
  baseline: Row,
  measured: ReadonlyMap<string, readonly Measures[]>,
  cases: readonly Case[],
  noise: LabRun["noise"],
  guarded: boolean,
): Verdict {
  const winner = rows[0]!,
    changes = deltas(baseline.metrics, winner.metrics, noise),
    withWords = cases.filter((c) => c.reference?.trim()).length,
    words = baseline.metrics.wer.weight,
    reasons: string[] = [];
  if (baseline.failed) reasons.push(`המסלול השמור לא עבד כאן: ${baseline.failed}`);
  if (!withWords) reasons.push("אין תמליל ייחוס, אז אי אפשר לדעת מה מדויק יותר");
  else {
    if (withWords < ENOUGH_RECORDINGS)
      reasons.push(`הקלטות עם תמליל ייחוס: ${withWords}, צריך לפחות ${ENOUGH_RECORDINGS}`);
    if (words < ENOUGH_WORDS) reasons.push(`מילות ייחוס: ${words}, צריך לפחות ${ENOUGH_WORDS}`);
  }
  const same = winner.combo === baseline.combo,
    better = changes.filter((d) => d.change === "better"),
    unknown = rows.filter((r) => r.risk === UNKNOWN),
    leak = Math.min(...[winner, baseline, ...unknown].map(leakSeconds));
  // What stands before the voice check changes what it hears, also where the check is the same.
  if (unknown.length || (guarded && !same && leak < ENOUGH_FOREIGN_S))
    reasons.push(
      `לא נמדד כמה מקולות אחרים נכנס: סומנו ${Math.round(leak)} שניות דיבור של אחרים בהקלטות עם תמליל, צריך לפחות ${ENOUGH_FOREIGN_S}`,
    );
  if (!same && !baseline.failed) {
    if (better.some((d) => ["wer", "matched", "letters", "edgeMisses"].includes(d.metric))) {
      const sure = sigmas(measured.get(baseline.combo)!, measured.get(winner.combo)!);
      if (sure < ENOUGH_SIGMAS)
        reasons.push(
          `ההפרש במילים יכול להיות מקרי: ${sure.toFixed(1)} סטיות תקן, וצריך ${ENOUGH_SIGMAS}`,
        );
    } else if (!better.length) reasons.push("ההפרש קטן מההבדל בין שתי הרצות זהות");
  }
  return {
    kind: reasons.length ? "thin" : same ? "keep" : "change",
    winner: winner.combo,
    reasons,
    deltas: same ? [] : changes,
  };
}

export const setOf = (cases: readonly Case[]) =>
  hash(
    JSON.stringify(
      distinct(cases)
        .map(({ id, reference = "", foreign = null }) => [id, reference.trim(), foreign])
        .toSorted(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    ),
  );

/** Everything that was run so far as one table, best first, and what it is enough to say. */
export function summarize({
  cases: given,
  matrix: { combos, dropped, skipped },
  sources,
  heard,
  code,
  machine,
  at,
  previous,
}: {
  readonly cases: readonly Case[];
  readonly matrix: Matrix;
  readonly sources: ReadonlyMap<string, Source>;
  readonly heard: ReadonlyMap<string, Heard>;
  readonly code: string;
  readonly machine: string;
  readonly at: number;
  /** The last run of the same recordings, to tell what got worse since. */
  readonly previous?: LabRun | undefined;
}): LabRun {
  const cases = distinct(given),
    measured = new Map<string, readonly Measures[]>(),
    each: LabRun["each"][number][] = [];
  const allOf = (combo: Pick<Matrix["combos"][number], "id">, again = false) => {
    const got = cases.map((one) => heard.get(keyOf(code, one, combo, again)));
    return got.every((h) => h !== undefined) ? got : undefined;
  };
  const measureAll = (got: readonly Heard[]) =>
    cases.map((one, i) => measure(one, sources.get(one.id)!, got[i]!));
  const rows = combos.flatMap((combo): Row[] => {
    // A combination that has not met every recording cannot be compared with the others.
    const got = allOf(combo);
    if (!got) return [];
    const measures = measureAll(got),
      about = { combo: combo.id, title: combo.title, cards: combo.cards },
      failed = got.find((h) => h.failed)?.failed;
    measured.set(combo.id, measures);
    measures.forEach((m, i) =>
      each.push({
        ...about,
        case: cases[i]!.id,
        ...(got[i]!.failed && { failed: got[i]!.failed }),
        metrics: m.metrics,
      }),
    );
    return [{ ...about, ...(failed && { failed }), metrics: pooled(measures) }];
  });
  const baseline = rows.find((r) => r.combo === combos[0]!.id);
  if (!baseline) throw new Error("המסלול השמור עוד לא עבר על כל ההקלטות");
  const again = allOf(combos[0]!, true),
    second = again && pooled(measureAll(again)),
    noise = Object.fromEntries(
      METRIC_IDS.flatMap((id) => {
        const a = baseline.metrics[id].value,
          b = second?.[id].value;
        // The models are loaded once, so a second run says nothing about loading.
        return id === "load" || a === null || b === null || b === undefined
          ? []
          : [[id, Math.abs(a - b)]];
      }),
    ) as LabRun["noise"],
    ways = new Map(combos.map((c) => [c.id, c.steps])),
    saved = combos[0]!.steps,
    listed = rows.toSorted(rank).map((row): Row => {
      const risk = riskOf(row, baseline, ways.get(row.combo)!, saved);
      return risk ? { ...row, risk } : row;
    }),
    top = listed.findIndex((r) => r.combo === baseline.combo),
    // Below the saved way, but still in order there.
    ranked = [
      ...listed.slice(0, top).filter((r) => !r.risk),
      listed[top]!,
      ...listed.filter((r, i) => i > top || (i < top && r.risk)),
    ],
    set = setOf(cases);
  return {
    v: 1,
    at,
    machine,
    code,
    set,
    cases: cases.map((c, i) => ({
      id: c.id,
      name: c.name,
      seconds: c.samples.length / 16_000,
      words: measured.get(baseline.combo)![i]!.metrics.wer.weight,
      foreign: !!c.foreign,
    })),
    rows: ranked,
    baseline: baseline.combo,
    each,
    noise,
    dropped,
    skipped,
    verdict: judge(ranked, baseline, measured, cases, noise, checksOf(saved) !== ""),
    sure: ranked.flatMap(({ combo, title, failed }) =>
      failed ? [] : [surenessOf({ id: combo, title }, cases, allOf({ id: combo })!)],
    ),
    regressions:
      previous?.set === set
        ? ranked.flatMap((row) => {
            const old = previous.rows.find((r) => r.combo === row.combo);
            if (!old || old.failed || row.failed) return [];
            const change = deltas(old.metrics, row.metrics, noise).filter(
              (d) => d.change === "worse" && d.metric !== "load",
            );
            return change.map((d) => ({ ...d, combo: row.combo, title: row.title }));
          })
        : [],
  };
}
