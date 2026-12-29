import { plain } from "./processors.ts";

export interface Mark {
  readonly kind: "same" | "extra" | "miss";
  readonly text: string;
}
const letters = (a: string, b: string) => {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    row = next;
  }
  return row[b.length]!;
};
export const wordsOf = (text: string) => text.split(/\s+/).filter((w) => plain(w));
/** Compares what was heard with what was really said, word by word and letter by letter. */
export function compare(said: string, heard: string) {
  const a = wordsOf(said),
    b = wordsOf(heard),
    A = a.map(plain),
    B = b.map(plain),
    cost = Array.from({ length: a.length + 1 }, (_, i) =>
      Array.from({ length: b.length + 1 }, (_v, j) => (i ? (j ? 0 : i) : j)),
    );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      cost[i]![j] = Math.min(
        cost[i - 1]![j]! + 1,
        cost[i]![j - 1]! + 1,
        cost[i - 1]![j - 1]! + (A[i - 1] === B[j - 1] ? 0 : 1),
      );
  const marks: Mark[] = [];
  for (let i = a.length, j = b.length; i || j;) {
    if (i && j && cost[i]![j] === cost[i - 1]![j - 1]! + (A[i - 1] === B[j - 1] ? 0 : 1)) {
      if (A[i - 1] === B[j - 1]) marks.push({ kind: "same", text: b[j - 1]! });
      else marks.push({ kind: "extra", text: b[j - 1]! }, { kind: "miss", text: a[i - 1]! });
      i--;
      j--;
    } else if (i && cost[i]![j] === cost[i - 1]![j]! + 1)
      marks.push({ kind: "miss", text: a[--i]! });
    else marks.push({ kind: "extra", text: b[--j]! });
  }
  const x = A.join(""),
    y = B.join("");
  return {
    /** Words that were left out, added or replaced. */
    errors: cost[a.length]![b.length]!,
    words: a.length ? Math.max(0, 1 - cost[a.length]![b.length]! / a.length) : 0,
    letters: x.length ? Math.max(0, 1 - letters(x, y) / x.length) : 0,
    marks: marks.toReversed(),
  };
}
