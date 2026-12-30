/** Room for the last exchange, for how the thread began, and for what matches the question. */
const RECENT_CHARS = 8_000;
const START_CHARS = 2_000;
const RELEVANT_CHARS = 10_000;
const PASSAGE_CHARS = 400;
const GAP = "…";

const HEBREW = /^[\u05d0-\u05ea]+$/u;

/**
 * Forms under which a word is compared, so "ההחלטות" meets "החלטה" and "invoices" meets "invoice".
 * A form too many only costs room; a form too few hides an answer.
 */
function stems(word: string): readonly string[] {
  if (HEBREW.test(word)) {
    const forms = new Set<string>();
    for (let start = 0; start <= 2 && word.length - start >= 3; start += 1) {
      if (start > 0 && !"ובהלמשכ".includes(word[start - 1]!)) break;
      const rest = word.slice(start);
      forms.add(rest);
      const root = rest.replace(/(?:ים|ות|ה|ת|י|ו)$/u, "");
      if (root.length >= 3) forms.add(root);
    }
    return [...forms];
  }
  const root = word.replace(/(?:ing|ed|es|s|e)$/u, "");
  return root.length >= 3 && root !== word ? [word, root] : [word];
}

const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]{2,}/gu) ?? [];

type Passage = {
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly words: ReadonlySet<string>;
};

function passagesOf(lines: readonly string[]): Passage[] {
  return lines.flatMap((text, line) => {
    const passages: Passage[] = [];
    for (let from = 0; from < text.length;) {
      let to = Math.min(text.length, from + PASSAGE_CHARS);
      const space = text.lastIndexOf(" ", to);
      if (to < text.length && space > from + PASSAGE_CHARS / 2) to = space;
      passages.push({
        line,
        from,
        to,
        words: new Set(wordsOf(text.slice(from, to)).flatMap(stems)),
      });
      from = to;
    }
    return passages;
  });
}

/**
 * The part of a long thread that can answer `question`: how it began, its latest words, the passages
 * that share the question's rarest words, and with room left the caller's own lines. They stay in
 * order, with "…" where something is left out.
 * Undefined when the whole thread is no larger than that.
 */
export function relevantThreadLines(
  lines: readonly string[],
  question: string,
): readonly string[] | undefined {
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (total <= RECENT_CHARS + START_CHARS + RELEVANT_CHARS) return undefined;
  const passages = passagesOf(lines);
  const kept = new Set<number>();
  const keep = (order: Iterable<number>, room: number) => {
    let left = room;
    for (const index of order) {
      if (kept.has(index)) continue;
      const { from, to } = passages[index]!;
      if (to - from > left) break;
      left -= to - from;
      kept.add(index);
    }
    return left;
  };
  const newestFirst = passages.map((_, index) => passages.length - 1 - index);
  keep(passages.keys(), START_CHARS);
  keep(newestFirst, RECENT_CHARS);
  const weights = [...new Set(wordsOf(question))].map((word) => {
    const forms = stems(word);
    const holders = new Set<number>();
    passages.forEach(({ words }, index) => {
      if (forms.some((form) => words.has(form))) holders.add(index);
    });
    return { holders, weight: Math.log((passages.length + 1) / (holders.size + 1)) };
  });
  const scored = passages.flatMap((_, index) => {
    const score = weights.reduce(
      (sum, { holders, weight }) => sum + (holders.has(index) ? weight : 0),
      0,
    );
    return score > 0 ? [{ index, score }] : [];
  });
  // Of two equal matches the later one is the newer word on the matter.
  scored.sort((a, b) => b.score - a.score || b.index - a.index);
  const left = keep(
    scored.map(({ index }) => index),
    RELEVANT_CHARS,
  );
  // A question in another language than the thread matches little. The caller's own lines are short
  // and hold the decisions.
  keep(
    newestFirst.filter((index) => lines[passages[index]!.line]!.startsWith("user: ")),
    left,
  );

  const selected: string[] = [];
  let previous = -1;
  for (const index of [...kept].sort((a, b) => a - b)) {
    const { line, from, to } = passages[index]!;
    const text = lines[line]!;
    if (index === previous + 1 && from > 0) selected[selected.length - 1] += text.slice(from, to);
    else {
      if (index !== previous + 1) selected.push(GAP);
      // A passage from inside a message still says who wrote it.
      const speaker = from > 0 ? text.slice(0, text.indexOf(":") + 1) + " " + GAP : "";
      selected.push(speaker + text.slice(from, to));
    }
    previous = index;
  }
  return selected;
}
