import { expect, it } from "vite-plus/test";
import { Drafts, matched, pieces } from "./score.ts";

const joined = (all: ReturnType<typeof pieces>) => all.map((piece) => piece.text).join("");

it("marks doubtful words and leaves the text as it is", () => {
  const text = " שלום,  עולם -\n\u2066ok\u2069 סוף ",
    sure = [0.2, 0.7, 0.1, null, 0.69],
    marked = pieces(text, sure, 70);
  expect(joined(marked)).toBe(text);
  // At the mark itself nothing is in doubt, and a dash is not a word.
  expect(marked.filter((piece) => piece.doubtful).map((piece) => piece.text)).toEqual([
    "שלום,",
    "סוף",
  ]);
  expect(pieces(text, sure, 0).some((piece) => piece.doubtful)).toBe(false);
  // Scores of another text.
  const other = pieces(text, sure.slice(1), 100);
  expect(joined(other)).toBe(text);
  expect(other.some((piece) => piece.doubtful)).toBe(false);
});

const own = (text: string) =>
  text.split(" ").map((text, i) => ({ text, t0: i, t1: i + 1, sure: 0.5 }));

it("takes a name for a name only where a card writes them", () => {
  const scored = (text: string, words: string, named: boolean) =>
    matched(text, own(words), named).map((one) => (one.name ? "name" : one.word?.sure));
  const both = "דובר 1: שלום דובר 2: היי";
  expect(scored(both, "שלום היי", true)).toEqual(["name", "name", 0.5, "name", "name", 0.5]);
  expect(scored(both, both, false)).toEqual(Array.from({ length: 6 }, () => 0.5));
  // The same speaker goes on without a new name, and says one.
  expect(scored(both, both, true)).toEqual(Array.from({ length: 6 }, () => 0.5));
  expect(scored("דובר 1: דובר 2: היי", "דובר 2: היי", true)).toEqual([
    "name",
    "name",
    0.5,
    0.5,
    0.5,
  ]);
});

it("follows a draft by its words, from where it changed", () => {
  const drafts = new Drafts(),
    next = (add: string, tentative: string) =>
      drafts.next({
        add,
        tentative,
        ...(add && { said: own(add) }),
        ...(tentative && { saying: own(tentative) }),
      });
  expect(next("", "a b c")).toEqual([]);
  expect(next("", "a b d e").map((one) => one.kept)).toEqual([false]);
  expect(next("a b", "x e").map((one) => one.kept)).toEqual([true, true, false]);
  expect(next("x e", "").map((one) => one.kept)).toEqual([true, true]);
});
