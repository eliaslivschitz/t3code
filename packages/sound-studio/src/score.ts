import { plain } from "./processors.ts";
import type { Word } from "./types.ts";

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
const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
export const wordsOf = (text: string) => tokens(text).filter((w) => plain(w));
/** Whether a card on the way writes who speaks into the text, which nobody said. */
export const namesSpeakers = (nodes: readonly { readonly type: string }[]) =>
  nodes.some((n) => n.type === "who-said");
interface Matched {
  readonly text: string;
  /** Part of the name of who speaks. */
  readonly name: boolean;
  readonly word?: Word | undefined;
}
/**
 * Each word of a text with the recognizer's own one, for as long as the text is still what it wrote.
 * Where speakers are `named` ("Speaker 2:"), a name stands where there is more text than words. The
 * text alone cannot tell a name from somebody who says the same.
 */
export function matched(text: string, words?: readonly Word[], named = false): readonly Matched[] {
  const list = tokens(text),
    own = (words ?? []).flatMap((word) => tokens(word.text).map((text) => ({ text, word }))),
    all: Matched[] = [];
  let at = 0,
    fits = words !== undefined;
  for (let i = 0; i < list.length;) {
    if (
      named &&
      (!words || list.length - i > own.length - at) &&
      /^(?:דובר|Speaker) \d+:$/.test(`${list[i]} ${list[i + 1]}`)
    ) {
      all.push({ text: list[i++]!, name: true }, { text: list[i++]!, name: true });
      continue;
    }
    const mine = own[at++],
      text = list[i++]!;
    fits &&= mine?.text === text;
    all.push({ text, name: false, word: mine?.word });
  }
  return fits && at === own.length ? all : all.map(({ text, name }) => ({ text, name }));
}
/** Those of them that `wordsOf` finds too. */
export const matchedWords = (...input: Parameters<typeof matched>) =>
  matched(...input).filter((one) => plain(one.text));
/** Under the mark of its card, which is in percent. */
export const doubtful = (sure: number, doubt: number) => sure < doubt / 100;
/**
 * Cuts a text into its words and what is between them. The pieces make the same text again, letter
 * for letter. Scores that do not fit the text say nothing about it.
 */
export function pieces(text: string, sure: readonly (number | null)[] = [], doubt = 0) {
  const fits = tokens(text).length === sure.length;
  let word = 0;
  return text.split(/(\s+)/).map((text) => {
    const given = fits && text.trim() ? sure[word++]! : null,
      score = plain(text) ? given : null;
    return { text, sure: score, doubtful: score !== null && doubtful(score, doubt) };
  });
}
/** The fewest changes from one list of words to another, in order. A replaced word is missed first. */
function align(a: readonly string[], b: readonly string[]) {
  const cost = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_v, j) => (i ? (j ? 0 : i) : j)),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      cost[i]![j] = Math.min(
        cost[i - 1]![j]! + 1,
        cost[i]![j - 1]! + 1,
        cost[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  const kinds: Mark["kind"][] = [];
  for (let i = a.length, j = b.length; i || j;) {
    const same = a[i - 1] === b[j - 1];
    if (i && j && cost[i]![j] === cost[i - 1]![j - 1]! + (same ? 0 : 1)) {
      if (same) kinds.push("same");
      else kinds.push("extra", "miss");
      i--;
      j--;
    } else if (i && cost[i]![j] === cost[i - 1]![j]! + 1) {
      kinds.push("miss");
      i--;
    } else {
      kinds.push("extra");
      j--;
    }
  }
  return { errors: cost[a.length]![b.length]!, kinds: kinds.toReversed() };
}
/** Compares what was heard with what was really said, word by word and letter by letter. */
export function compare(said: string, heard: string) {
  const a = wordsOf(said),
    b = wordsOf(heard),
    A = a.map(plain),
    B = b.map(plain),
    { errors, kinds } = align(A, B),
    x = A.join(""),
    y = B.join("");
  let was = 0,
    is = 0;
  return {
    /** Words that were left out, added or replaced. */
    errors,
    words: a.length ? Math.max(0, 1 - errors / a.length) : 0,
    letters: x.length ? Math.max(0, 1 - letters(x, y) / x.length) : 0,
    marks: kinds.map((kind): Mark => {
      if (kind === "miss") return { kind, text: a[was++]! };
      if (kind === "same") was++;
      return { kind, text: b[is++]! };
    }),
  };
}

export interface Written {
  readonly add: string;
  readonly tentative: string;
  readonly said?: readonly Word[] | undefined;
  readonly saying?: readonly Word[] | undefined;
}
/** Follows the words of a draft, to see which of them stay. This costs more than counting them. */
export class Drafts {
  private open: readonly { readonly key: string; readonly sure: number | null }[] = [];
  private readonly named: boolean;
  constructor(named = false) {
    this.named = named;
  }
  /** The draft words that ended: kept, or turned into another one or into none. */
  next({ add, tentative, said, saying }: Written) {
    const wordsIn = (text: string, words?: readonly Word[]) =>
        matchedWords(text, words, this.named).flatMap(({ text, name, word }) =>
          name ? [] : [{ key: plain(text), sure: word?.sure ?? null }],
        ),
      stay = wordsIn(add, said),
      now = [...stay, ...wordsIn(tentative, saying)],
      { open } = this,
      ended: { readonly sure: number | null; readonly kept: boolean }[] = [];
    let was = 0,
      is = 0;
    const keep = () => {
      // What counts is the score that it was first shown with.
      const first = open[was++]!;
      if (is < stay.length) ended.push({ sure: first.sure, kept: true });
      else now[is] = first;
      is++;
    };
    while (was < open.length && open[was]!.key === now[was]?.key) keep();
    const { kinds } = align(
      open.slice(was).map((one) => one.key),
      now.slice(is).map((one) => one.key),
    );
    for (const kind of kinds) {
      if (kind === "same") keep();
      else if (kind === "extra") is++;
      else ended.push({ sure: open[was++]!.sure, kept: false });
    }
    this.open = now.slice(stay.length);
    return ended;
  }
}
