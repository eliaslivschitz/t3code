import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { SpeechCustomWords } from "@t3tools/contracts/speech";

export const WORDS = "speechProjectCustomWords";
const wordsIn = (saved: Json) => (saved ?? []) as unknown as SpeechCustomWords;

const lineOf = ({ term, aliases }: SpeechCustomWords[number]) =>
  aliases.length ? `${term}: ${aliases.join(", ")}` : term;
/** The vocabulary as lines: a word, and after a colon the ways it comes out wrong. */
export const linesOf = (saved: Json): Json => wordsIn(saved).map(lineOf).join("\n");
/** The words of the lines. One that nobody touched stays as it was saved, whatever signs it has. */
export const wordsOf = (shown: Json, saved: Json) =>
  String(shown ?? "")
    .split("\n")
    .flatMap((line) => {
      const same = wordsIn(saved).find((word) => lineOf(word) === line);
      if (same) return [same];
      const [term, ...wrong] = line.split(":").map((part) => part.trim());
      return term
        ? [
            {
              term,
              aliases: wrong
                .join(":")
                .split(",")
                .map((w) => w.trim())
                .filter(Boolean),
            },
          ]
        : [];
    }) as unknown as Json;

/** Why the vocabulary cannot be saved, by the rules that the settings have for it. */
export function wordProblem(saved: Json) {
  const words = wordsIn(saved),
    all = words.flatMap(({ term, aliases }) => [term, ...aliases]),
    keys = all.map((w) => w.normalize("NFC").toLocaleLowerCase()),
    long = all.find((w) => w.length > 50),
    twice = all.find((_, i) => keys.indexOf(keys[i]!) !== i);
  if (words.length > 100) return "אפשר עד 100 מילים";
  if (words.some((w) => w.aliases.length > 8)) return "אפשר עד 8 טעויות לכל מילה";
  if (long) return `"${long.slice(0, 20)}" ארוך מדי. אפשר עד 50 אותיות`;
  return twice ? `"${twice}" מופיע פעמיים ברשימת המילים` : undefined;
}
