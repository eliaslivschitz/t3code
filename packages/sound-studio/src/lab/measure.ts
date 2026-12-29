import { compare, wordsOf } from "../score.ts";
import { FRAME_MS, QUIET_DB } from "./run.ts";
import type { Case, Heard, Measures, MetricId, Reading, Source, Span } from "./types.ts";

export interface Metric {
  readonly label: string;
  readonly unit: "%" | "ms" | "words" | "x";
  readonly better: "lower" | "higher";
  /** How several recordings make one number. */
  readonly over: "average" | "sum" | "most";
  /** A smaller difference than this is none. */
  readonly step: number;
  readonly means: string;
}
export const METRICS: Readonly<Record<MetricId, Metric>> = {
  wer: {
    label: "שגיאות מילים (WER)",
    unit: "%",
    better: "lower",
    over: "average",
    step: 0.01,
    means: "מילים שהושמטו, נוספו או הוחלפו, מתוך מילות הייחוס",
  },
  letters: {
    label: "דיוק אותיות",
    unit: "%",
    better: "higher",
    over: "average",
    step: 0.01,
    means: "אותיות נכונות לפי הסדר מתוך הייחוס, בלי רווחים",
  },
  matched: {
    label: "מילים תואמות לפי סדר",
    unit: "words",
    better: "higher",
    over: "sum",
    step: 1,
    means: "מילות ייחוס שיצאו נכון ובמקומן",
  },
  leakedShare: {
    label: "שמע זר שהגיע לתמלול",
    unit: "%",
    better: "lower",
    over: "average",
    step: 0.05,
    means: "חלק הדיבור בקטעים הזרים המסומנים שהגיע למתמלל",
  },
  leakedWords: {
    label: "מילים זרות בטקסט",
    unit: "words",
    better: "lower",
    over: "sum",
    step: 1,
    means: "מילים שלא בייחוס ונאמרו בזמן קטע זר",
  },
  longestCut: {
    label: "הקטיעה הארוכה ביותר",
    unit: "ms",
    better: "lower",
    over: "most",
    step: 250,
    means: "רצף שקט שהמתמלל קיבל בזמן שבמקור היה דיבור",
  },
  blockedShare: {
    label: "דיבור שנחסם בשער",
    unit: "%",
    better: "lower",
    over: "average",
    step: 0.05,
    means: "מסגרות דיבור במקור שהשער היה סגור בהן",
  },
  edgeMisses: {
    label: "מילים חסרות בקצות משפט",
    unit: "words",
    better: "lower",
    over: "sum",
    step: 1,
    means: "מילות ייחוס שחסרות לפני או אחרי משפט שיצא",
  },
  firstTentative: {
    label: "עד טקסט זמני ראשון",
    unit: "ms",
    better: "lower",
    over: "average",
    step: 200,
    means: "מתחילת הדיבור, כולל זמן החישוב במחשב הזה, כאילו מדברים עכשיו",
  },
  firstFinal: {
    label: "עד משפט סופי ראשון",
    unit: "ms",
    better: "lower",
    over: "average",
    step: 200,
    means: "מתחילת הדיבור, כולל זמן החישוב במחשב הזה, כאילו מדברים עכשיו",
  },
  largestGap: {
    label: "ההפסקה הארוכה בין עדכונים",
    unit: "ms",
    better: "lower",
    over: "most",
    step: 200,
    means: "בין שני שינויים של הטקסט, כולל זמן החישוב במחשב הזה",
  },
  endToFinal: {
    label: "מסוף הדיבור לטקסט סופי",
    unit: "ms",
    better: "lower",
    over: "average",
    step: 200,
    means: "מסוף הדיבור, כולל זמן החישוב במחשב הזה, כאילו מדברים עכשיו",
  },
  compute: {
    label: "חישוב",
    unit: "ms",
    better: "lower",
    over: "sum",
    step: 1000,
    means: "כל העבודה של המסלול, בלי טעינת מודלים",
  },
  rtf: {
    label: "עומס (RTF)",
    unit: "x",
    better: "lower",
    over: "average",
    step: 0.02,
    means: "שניות חישוב לכל שנייה של שמע",
  },
  load: {
    label: "טעינת מודלים",
    unit: "ms",
    better: "lower",
    over: "most",
    step: 1000,
    means: "פעם אחת, במסלול הראשון שהשתמש בהם",
  },
};
export const METRIC_IDS = Object.keys(METRICS) as readonly MetricId[];

const NO_REFERENCE = "אין תמליל ייחוס",
  NO_LABELS = "לא סומנו קטעים של דובר אחר",
  NO_INPUT = "הכניסה למתמלל לא ידועה במסלול הזה",
  NO_SPEECH = "לא נמצא דיבור בהקלטה";
/** The recognizer writes a word a little after its end. */
const LATE_MS = 300;
/** Silence in the recording itself, up to this long, does not end a cut that goes on after it. */
const BREATH = Math.ceil(1000 / FRAME_MS);

/** One bad moment spoils the words around it too, so words this near are one piece of evidence. */
export const STRETCH = 10;
const within = (ms: number, spans: readonly Span[], late = 0) =>
  spans.some(([a, b]) => ms >= a * 1000 && ms < b * 1000 + late);

/** Judges what was heard. It runs no model, so new marks on a recording need no new run. */
export function measure(one: Case, source: Source, heard: Heard): Measures {
  const { reference, foreign } = one,
    middle = (i: number) => (i + 0.5) * FRAME_MS,
    strange = source.speech.map((on, i) => on && within(middle(i), foreign ?? [])),
    own = source.speech.map((on, i) => on && !strange[i]),
    ownFrames = own.filter(Boolean).length,
    strangeFrames = strange.filter(Boolean).length,
    // Cleaning makes everything quieter, so what is lost is quiet and also far below the source.
    lost =
      heard.levels &&
      source.levels.map((db, i) => {
        const level = heard.levels![i] ?? -100;
        return level < QUIET_DB && level < db - 20;
      }),
    first = own.indexOf(true) * FRAME_MS,
    last = (own.lastIndexOf(true) + 1) * FRAME_MS,
    text = heard.phrases.map((p) => p.text).join(" "),
    words = wordsOf(reference ?? "").length,
    score = words ? compare(reference!, text) : undefined;
  const no = (why: string): Reading => ({ value: null, why, weight: 0 }),
    yes = (value: number, weight = 1): Reading => ({ value, weight }),
    since = (ms: number | null | undefined, why: string) =>
      ms === null || ms === undefined
        ? no(why)
        : ownFrames
          ? yes(Math.max(0, Math.round(ms - first)))
          : no(NO_SPEECH);

  let cut = 0;
  if (lost)
    for (let i = 0, from = -1, to = -1; i <= own.length; i++) {
      if (own[i] && lost[i]) {
        if (from < 0) from = i;
        to = i;
      } else if (from >= 0 && (i === own.length || own[i] || i - to > BREATH)) {
        cut = Math.max(cut, to + 1 - from);
        from = -1;
      }
    }

  let leaked = 0,
    edges = 0;
  const right: boolean[] = [];
  if (score) {
    const starts = new Set([0]);
    let n = 0;
    for (const phrase of heard.phrases) starts.add((n += wordsOf(phrase.text).length));
    let at = 0,
      missing = 0;
    for (const { kind } of score.marks) {
      if (kind === "miss") {
        right.push(false);
        missing++;
        continue;
      }
      if (kind === "same") right.push(true);
      else {
        // A missing word right before an extra one was replaced by it.
        if (missing) missing--;
        const said = heard.times[at];
        if (said !== undefined && within(said, foreign ?? [], LATE_MS)) leaked++;
      }
      if (starts.has(at)) edges += missing;
      missing = 0;
      at++;
    }
    edges += missing;
  }
  const audioMs = heard.seconds * 1000,
    gaps = heard.updates.slice(1).map((ms, i) => ms - heard.updates[i]!);
  return {
    ...(score && { right }),
    metrics: {
      wer: words ? yes(score!.errors / words, words) : no(NO_REFERENCE),
      letters: words ? yes(score!.letters, words) : no(NO_REFERENCE),
      matched: words ? yes(right.filter(Boolean).length) : no(NO_REFERENCE),
      leakedShare: !foreign
        ? no(NO_LABELS)
        : !lost
          ? no(NO_INPUT)
          : strangeFrames
            ? yes(strange.filter((on, i) => on && !lost[i]).length / strangeFrames, strangeFrames)
            : no("אין דיבור בקטעים שסומנו"),
      leakedWords: !foreign ? no(NO_LABELS) : words ? yes(leaked) : no(NO_REFERENCE),
      longestCut: !lost
        ? no(NO_INPUT)
        : ownFrames
          ? yes(Math.round(cut * FRAME_MS))
          : no(NO_SPEECH),
      blockedShare: ownFrames
        ? yes(
            own.filter(
              (on, i) => on && heard.blocked.some(([a, b]) => middle(i) >= a && middle(i) < b),
            ).length / ownFrames,
            ownFrames,
          )
        : no(NO_SPEECH),
      edgeMisses: words ? yes(edges) : no(NO_REFERENCE),
      firstTentative: since(heard.firstTentative, "לא היה טקסט זמני"),
      firstFinal: since(heard.phrases[0]?.at, "לא יצא טקסט"),
      largestGap: gaps.length ? yes(Math.max(...gaps)) : no("הטקסט השתנה פחות מפעמיים"),
      endToFinal: !heard.phrases.length
        ? no("לא יצא טקסט")
        : ownFrames
          ? yes(Math.max(0, Math.round(heard.phrases.at(-1)!.at - last)))
          : no(NO_SPEECH),
      compute: yes(heard.computeMs),
      rtf: yes(heard.computeMs / audioMs, audioMs),
      load: yes(heard.loadMs),
    },
  };
}
