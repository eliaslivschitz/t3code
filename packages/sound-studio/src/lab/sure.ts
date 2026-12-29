import { compare, wordsOf } from "../score.ts";
import { STRETCH } from "./measure.ts";
import type { Case, Combo, Heard, Scored, ScoreTable, Sureness } from "./types.ts";

/** Fewer words than this give counts and no share. */
export const FEW = 30;
/** Fewer wrong words than this, or fewer right ones, do not tell whether a score separates them. */
const LEAST = 10;
const TENTHS = Array.from({ length: 10 }, (_, i) => i / 10),
  MARKS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95],
  /** 95 of 100. */
  Z = 1.96;

interface Judged {
  readonly sure: number | null;
  readonly wrong: boolean;
  /** Words that were written near each other, which go wrong together. */
  readonly stretch: string;
}
type Known = Judged & { readonly sure: number };

/** Wilson's interval, for as many words as they are worth when those of one stretch are alike. */
function around(words: readonly Known[]) {
  const n = words.length,
    share = words.filter((w) => w.wrong).length / n,
    stretches = new Map<string, number>();
  for (const { stretch, wrong } of words)
    stretches.set(stretch, (stretches.get(stretch) ?? 0) + Number(wrong) - share);
  const alone = share * (1 - share) * n,
    together = [...stretches.values()].reduce((sum, r) => sum + r * r, 0),
    worth = alone ? n / Math.max(1, together / alone) : n,
    middle = share + (Z * Z) / (2 * worth),
    half = Z * Math.sqrt((share * (1 - share)) / worth + (Z * Z) / (4 * worth * worth)),
    whole = 1 + (Z * Z) / worth;
  return { low: Math.max(0, (middle - half) / whole), high: Math.min(1, (middle + half) / whole) };
}

/**
 * How well the score tells wrong words from right ones, by every pair of them. The lower end is the
 * lowest true share that this one could still come from (Newcombe's fifth method), so that a perfect
 * separation is not a certain one.
 */
function apartOf(words: readonly Known[]): ScoreTable["apart"] {
  const wrong = words.filter((w) => w.wrong),
    right = words.filter((w) => !w.wrong);
  if (wrong.length < LEAST || right.length < LEAST) return null;
  let sum = 0;
  for (const a of wrong)
    for (const b of right) sum += a.sure < b.sure ? 1 : a.sure === b.sure ? 0.5 : 0;
  const pairs = wrong.length * right.length,
    share = sum / pairs,
    more = (wrong.length + right.length) / 2 - 1,
    spread = (p: number) =>
      Math.sqrt((p * (1 - p) * (1 + (more * (1 - p)) / (2 - p) + (more * p) / (1 + p))) / pairs);
  let low = 0;
  for (let step = share / 2; step > 1e-6; step /= 2)
    if (share - (low + step) > Z * spread(low + step)) low += step;
  return { share, low };
}

function tableOf(words: readonly Judged[]): ScoreTable {
  const known = words.filter((w): w is Known => w.sure !== null),
    wrongOf = (list: readonly Judged[]) => list.filter((w) => w.wrong).length,
    within = (from: number, to: number) =>
      known.filter(({ sure }) => sure >= from && (sure < to || to === 1)),
    scored = (from: number, to: number): Scored => {
      const list = within(from, to);
      return { from, to, words: list.length, wrong: wrongOf(list) };
    },
    bins = TENTHS.map((from, i) => scored(from, TENTHS[i + 1] ?? 1));
  // Neighbours go together until there are enough words to speak of, and what is left goes with the last.
  const edges = [0];
  for (const { to } of bins)
    if (within(edges.at(-1)!, to).length >= FEW && (to === 1 || within(to, 1).length >= FEW))
      edges.push(to);
  return {
    scored: known.length,
    unscored: words.length - known.length,
    wrong: wrongOf(known),
    wrongUnscored: wrongOf(words) - wrongOf(known),
    bins,
    marks: MARKS.map((to) => scored(0, to)),
    measured: edges.slice(1).map((to, i) => ({
      ...scored(edges[i]!, to),
      ...around(within(edges[i]!, to)),
    })),
    apart: apartOf(known),
  };
}

/** Puts every written word against what was said, and every draft word against what stayed. */
export function surenessOf(
  { id, title }: Pick<Combo, "id" | "title">,
  cases: readonly Case[],
  heard: readonly Heard[],
): Sureness {
  const written: Judged[] = [],
    draft: Judged[] = [];
  let recordings = 0,
    reference = 0,
    substituted = 0,
    omitted = 0;
  cases.forEach((one, at) => {
    const { phrases, sure, names, drafts } = heard[at]!,
      named = new Set(names),
      scores = sure.filter((_, i) => !named.has(i)),
      stretchOf = (i: number) => `${at}:${Math.floor(i / STRETCH)}`;
    drafts.forEach(({ sure, kept }, i) =>
      draft.push({ sure, wrong: !kept, stretch: stretchOf(i) }),
    );
    if (!one.reference?.trim()) return;
    recordings++;
    let missing = 0,
      word = 0;
    const text = wordsOf(phrases.map((p) => p.text).join(" "))
      .filter((_, i) => !named.has(i))
      .join(" ");
    for (const { kind } of compare(one.reference, text).marks) {
      if (kind !== "extra") reference++;
      if (kind === "miss") {
        missing++;
        continue;
      }
      // A missing word right before an extra one was replaced by it.
      if (kind === "extra" && missing) {
        missing--;
        substituted++;
      }
      written.push({
        sure: scores[word] ?? null,
        wrong: kind === "extra",
        stretch: stretchOf(word++),
      });
      omitted += missing;
      missing = 0;
    }
    omitted += missing;
  });
  const final = tableOf(written);
  return {
    combo: id,
    title,
    recordings,
    reference,
    final: {
      ...final,
      substituted,
      inserted: final.wrong + final.wrongUnscored - substituted,
      omitted,
    },
    draft: tableOf(draft),
  };
}

/** What the numbers say to do next, and no more than they say. */
export function toImprove({ recordings, final }: Sureness) {
  const { scored, wrong, wrongUnscored, omitted, apart, marks } = final,
    all = wrong + wrongUnscored + omitted;
  if (!recordings) return "אין תמליל ייחוס, אז אי אפשר לדעת אילו מילים שגויות.";
  if (!scored) return "המנוע לא נותן ציונים, אז אין מה לסמן לפיהם.";
  if (!all) return "לא נמצאו שגיאות בהקלטות האלה.";
  const missing =
    omitted > all / 2
      ? `רוב השגיאות, ${omitted} מתוך ${all}, הן מילים שלא נכתבו. הציון לא יכול למצוא אותן. `
      : "";
  if (!apart)
    return `${missing}קיבלו ציון ${wrong} מילים שגויות ו־${scored - wrong} נכונות. צריך לפחות ${LEAST} מכל סוג כדי לדעת אם סימון עוזר.`;
  if (apart.low <= 0.5)
    return `${missing}הציון לא מפריד כאן בין מילים שגויות לנכונות, אז סימון לפיו לא ימצא דווקא את השגיאות.`;
  const half = marks.find((m) => m.wrong >= wrong / 2);
  return half
    ? `${missing}${half.wrong} מתוך ${wrong + wrongUnscored} המילים השגויות שנכתבו קיבלו ציון מתחת ל־${half.to.toFixed(2)}. סימון שם מסמן גם ${half.words - half.wrong} מילים נכונות.`
    : `${missing}רוב המילים השגויות קיבלו ציון מעל ${marks.at(-1)!.to.toFixed(2)}, אז סימון ימצא רק את מיעוטן.`;
}
