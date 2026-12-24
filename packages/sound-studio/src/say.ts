import { english } from "./english.ts";
import { i64, type NodeContext, type Tensor } from "./types.ts";
import {
  closed,
  endsSmall,
  HEBREW,
  LATIN,
  LATIN_RUN,
  pointed,
  prepare,
  type Rules,
} from "./written.ts";

export type Lang = "he" | "en";

const SOUNDS = " b v d h z χ t j k l m n s f p ts tʃ w ʔ ɡ ʁ ʃ ʒ dʒ".split(" "),
  VOWELS = " a e i o u".split(" "),
  /** What each letter may sound like, the empty one meaning silent. */
  LETTERS: Readonly<Record<string, readonly string[]>> = {
    א: ["ʔ", ""],
    ב: ["b", "v"],
    ג: ["ɡ", "dʒ"],
    ד: ["d"],
    ה: ["h", ""],
    ו: ["v", "w", ""],
    ז: ["z", "ʒ"],
    ח: ["χ"],
    ט: ["t"],
    י: ["j", ""],
    כ: ["k", "χ"],
    ך: ["k", "χ"],
    ל: ["l", ""],
    מ: ["m"],
    ם: ["m"],
    נ: ["n"],
    ן: ["n"],
    ס: ["s"],
    ע: ["ʔ", ""],
    פ: ["p", "f"],
    ף: ["p", "f"],
    צ: ["ts", "tʃ"],
    ץ: ["ts", "tʃ"],
    ק: ["k"],
    ר: ["ʁ"],
    ש: ["ʃ", "s", ""],
    ת: ["t"],
  },
  /** With a geresh right after it: צ׳יפס, ג׳ירפה, ז׳קט. */
  GERESH: Readonly<Record<string, string>> = { ג: "dʒ", ז: "ʒ", צ: "tʃ", ץ: "tʃ" };

// The model's own weights: how a consonant bends the vowel after it, and how both bend the stress.
// prettier-ignore
const VOWEL_AFTER_SOUND = [
    [2.0559, -1.5661, -1.847, -1.505, -1.0221, -0.0485], [-0.3862, 0.0517, 0.1253, -0.0288, 0.0416, -0.065],
    [-0.7434, 0.0119, 1.0905, 0.1119, -0.0552, -1.0776], [-0.0529, 0.0322, -0.0205, 0.0802, 0.0177, -0.0049],
    [-2.1482, 1.3922, 0.0763, 0.1298, -0.0262, 0.4572], [0.0875, 0.023, -0.0113, 0.0106, 0.0315, -0.2091],
    [-0.0525, 0.0207, 0.0169, -0.042, 0.1164, -0.1331], [0.0939, 0.0361, -0.1385, 0.047, 0.1718, -0.169],
    [-1.1793, 0.264, 0.2155, 0.5476, 0.2502, 0.0958], [-0.0441, 0.0389, -0.0306, -0.0206, 0.1134, -0.1453],
    [-0.2084, 0.0117, 0.1278, -0.048, 0.0193, 0.1283], [-0.1858, -0.0271, 0.0942, 0.0306, -0.1218, 0.1508],
    [-0.3686, -0.0112, 0.172, 0.0519, 0.0813, -0.0132], [0.043, 0.073, -0.2087, 0.093, 0.0469, -0.0926],
    [0.1223, -0.0725, -0.085, 0.0132, -0.0349, 0.0839], [-0.05, 0.06, -0.0196, 0.0207, 0.0398, -0.0435],
    [0.1164, 0.0745, -0.1305, 0.004, -0.0542, 0.0611], [-0.1972, -0.035, 0.0617, -0.0159, -0.0276, 0.0592],
    // oxlint-disable-next-line oxc/approx-constant -- 0.434 is a weight and not a logarithm.
    [-0.3348, 0.2271, -0.2008, 0.0359, -0.0112, -0.2504], [-1.9449, 0.6892, 0.2454, 0.3311, 0.1541, 0.434],
    [0.0548, 0.0195, -0.0598, 0.0345, -0.1937, 0.1768], [-0.0378, 0.0123, 0.033, -0.0146, -0.0514, 0.0335],
    [-0.0607, -0.0449, 0.0527, -0.017, -0.099, 0.0627], [0.0762, -0.0292, -0.0628, -0.0537, -0.0774, -0.0851],
    [-0.0465, -0.0973, 0.0008, 0.003, 0.0499, 0.0488],
  ],
  STRESS_AFTER_SOUND = [
    [1.0992, -1.1209], [-0.0375, 0.0812], [-0.1135, 0.0665], [-0.1101, 0.0652], [-0.0529, 0.0105],
    [-0.0767, 0.0968], [-0.1597, 0.14], [0.1298, -0.1308], [-0.1014, 0.1374], [-0.0001, 0.0161],
    [-0.096, 0.0645], [0.0536, -0.0483], [-0.0351, 0.0169], [-0.0331, 0.022], [-0.1123, 0.0979],
    [-0.1418, 0.1537], [-0.0474, 0.0752], [-0.0076, -0.0172], [-0.3893, 0.4134], [-0.1711, 0.1651],
    [0.0128, 0.0017], [-0.0078, 0.0226], [-0.024, -0.0014], [0.0147, -0.0509], [-0.1129, 0.1155],
  ],
  STRESS_AFTER_VOWEL = [
    [2.0348, -2.0361], [-0.5543, 0.5653], [-0.4846, 0.5172], [-0.1857, 0.1937], [-0.5075, 0.5045],
    [-0.1646, 0.1485],
  ];

/** The vowels each point allows: a sheva may be silent, and a qamats is sometimes an "o". */
const POINTS: Readonly<Record<string, readonly string[]>> = {
  "\u05B0": ["", "e"],
  "\u05B1": ["e"],
  "\u05B2": ["a"],
  "\u05B3": ["o"],
  "\u05B4": ["i"],
  "\u05B5": ["e"],
  "\u05B6": ["e"],
  "\u05B7": ["a"],
  "\u05B8": ["a", "o"],
  "\u05B9": ["o"],
  "\u05BA": ["o"],
  "\u05BB": ["u"],
  "\u05C7": ["o"],
};
interface Fixed {
  sounds?: readonly string[];
  vowels?: readonly string[];
}
/** Vowel points are read as orders, so a word that is said wrong can be corrected in the text. */
export function readPoints(text: string) {
  const fixed: Fixed[] = [];
  let bare = "";
  for (const [, letter = "", marks = ""] of text.matchAll(
    /([^\u05B0-\u05C7])([\u05B0-\u05C7]*)/g,
  )) {
    const at = bare.length,
      vowels = [...marks].map((m) => POINTS[m]).find(Boolean),
      dot = marks.includes("\u05BC"),
      before = LETTERS[bare.at(-1) ?? ""] && fixed[at - 1],
      own: Fixed = vowels ? { vowels } : {},
      /** A vav that only carries a vowel, which the model counts to the letter before it. */
      carried =
        letter !== "ו"
          ? undefined
          : dot && !vowels
            ? ["u"]
            : vowels?.[0] === "o" && !dot
              ? vowels
              : undefined;
    if (carried && before && !before.vowels) {
      before.vowels = carried;
      Object.assign(own, { sounds: [""], vowels: [""] });
    } else if (carried) Object.assign(own, { sounds: [dot ? "" : "v"], vowels: carried });
    else if (letter === "ש" && /[\u05C1\u05C2]/.test(marks))
      own.sounds = [marks.includes("\u05C1") ? "ʃ" : "s"];
    else if ("בכךפף".includes(letter) && marks) own.sounds = [LETTERS[letter]![dot ? 0 : 1]!];
    else if (letter === "ה" && dot) own.sounds = ["h"];
    else if (letter === "י" && marks.includes("\u05B0")) own.sounds = ["j"];
    else if (letter === "י" && !marks && /^[ie]$/.test(before?.vowels?.join() ?? ""))
      Object.assign(own, { sounds: [""], vowels: [""] });
    bare += letter;
    fixed[at] = own;
  }
  return { bare, fixed };
}

const softmax = (x: readonly number[]) => {
  const top = Math.max(...x),
    e = x.map((v) => Math.exp(v - top)),
    sum = e.reduce((a, b) => a + b);
  return e.map((v) => v / sum);
};
const row = (t: Tensor, i: number) => {
  const n = t.dims.at(-1)!;
  return Array.from((t.data as Float32Array).subarray(i * n, (i + 1) * n));
};
/** What an answer already holds of the choice before it, weighed by how sure that choice was. */
const taken = (p: readonly number[], table: readonly (readonly number[])[], k: number) =>
  p.reduce((sum, v, i) => sum + v * table[i]![k]!, 0);
/**
 * The most likely sounds of every letter with exactly one stressed vowel in a word. The model answers
 * consonant, vowel and stress one after the other, so they are chosen together and not one by one.
 */
function decode(text: string, fixed: readonly Fixed[], out: Record<string, Tensor>) {
  const said = text.split("").map((letter, i) => {
    const may = LETTERS[letter] && (fixed[i]?.sounds ?? LETTERS[letter]),
      open = fixed[i]?.vowels ?? VOWELS;
    if (!may) return undefined;
    const sound = row(out.consonant_logits!, i + 1),
      vowel = row(out.vowel_logits!, i + 1),
      stress = row(out.stress_logits!, i + 1),
      ps = softmax(sound),
      pv = softmax(vowel),
      baseV = vowel.map((x, v) => x - taken(ps, VOWEL_AFTER_SOUND, v)),
      baseS = stress.map(
        (x, k) => x - taken(ps, STRESS_AFTER_SOUND, k) - taken(pv, STRESS_AFTER_VOWEL, k),
      ),
      quiet = { score: -Infinity, sound: may[0]!, vowel: "" },
      loud = { ...quiet };
    for (const name of may) {
      const c = SOUNDS.indexOf(name),
        after = softmax(baseV.map((x, v) => x + VOWEL_AFTER_SOUND[c]![v]!));
      after.forEach((p, v) => {
        if (!open.includes(VOWELS[v]!)) return;
        const [no = 0, yes = 0] = softmax(
            baseS.map((x, k) => x + STRESS_AFTER_SOUND[c]![k]! + STRESS_AFTER_VOWEL[v]![k]!),
          ),
          score = Math.log(ps[c]!) + Math.log(p),
          one = { sound: name, vowel: VOWELS[v] };
        if (score + Math.log(no) > quiet.score)
          Object.assign(quiet, one, { score: score + Math.log(no) });
        if (v && score + Math.log(yes) > loud.score)
          Object.assign(loud, one, { score: score + Math.log(yes) });
      });
    }
    return { quiet, loud };
  });
  let sounds = "";
  for (const { 0: word, index } of text.matchAll(/\s+|\S+/g)) {
    let best = -1;
    for (let i = index; i < index + word.length; i++) {
      const s = said[i],
        b = said[best];
      if (!s?.loud.vowel) continue;
      if (!b || s.loud.score - s.quiet.score > b.loud.score - b.quiet.score) best = i;
    }
    for (let i = index; i < index + word.length; i++) {
      const s = said[i],
        letter = text[i]!,
        mark = i === best ? "ˈ" : "";
      if (!s) {
        if (letter !== "'" && letter !== '"') sounds += letter;
        continue;
      }
      const { sound, vowel } = mark ? s.loud : s.quiet;
      // At the end of a word the "a" of a het is said before it: רוח, לוח.
      if (letter === "ח" && vowel === "a" && !/\p{L}/u.test(text[i + 1] ?? ""))
        sounds += `${mark}aχ`;
      else sounds += ((text[i + 1] === "'" && GERESH[letter]) || sound) + mark + vowel;
    }
  }
  return sounds;
}
/** The model's own numbering of characters: Hebrew, signs and small Latin letters. */
const letterId = (ch: string) => {
  const code = ch.charCodeAt(0);
  if (code >= 0x5d0 && code <= 0x5ea) return code - 0x5d0 + 209;
  if (code >= 32 && code <= 64) return code + 4;
  return code === 10 ? 36 : code >= 97 && code <= 126 ? code - 19 : 0;
};
/** Who speaks and to whom, which changes words that are written the same: רוצה, שלך. */
export interface Who {
  /** 0 when unknown, 1 for a man, 2 for a woman. */
  readonly speaker: number;
  readonly listener: number;
}
type Run = Pick<NodeContext, "run">;
/** The model reads up to 2,046 letters at once. */
const LETTERS_AT_ONCE = 2000;
async function hebrew(c: Run, text: string, who: Who) {
  if (!HEBREW.test(text)) return text;
  const { bare, fixed } = readPoints(text);
  let said = "";
  for (let from = 0, to = 0; from < bare.length; from = to) {
    to = Math.min(bare.length, from + LETTERS_AT_ONCE);
    const space =
      to < bare.length ? Math.max(bare.lastIndexOf(" ", to), bare.lastIndexOf("\n", to)) : 0;
    if (space > from) to = space;
    const part = bare.slice(from, to),
      ids = [1, ...part.split("").map(letterId), 2],
      size = [1, ids.length];
    said += decode(
      part,
      fixed.slice(from, to),
      await c.run("say-he", {
        input_ids: i64(ids, size),
        attention_mask: i64(
          ids.map(() => 1),
          size,
        ),
        speaker: i64([who.speaker], [1]),
        target_speaker: i64([who.listener], [1]),
      }),
    );
  }
  return said;
}

/** The sounds in the spelling the voice learned. */
export function spell(sounds: string, lang: Lang) {
  let s = sounds
    .normalize("NFD")
    .replace(/[“”]/g, '"')
    .replace(/[‘’´`]/g, "'")
    .replace(/[–‑—]/g, "-")
    .replace(/[_[\]|^$♥☆♡©]/g, " ")
    .replace(/ +(?=[,.!?;:'])/g, "")
    .replace(/(["'])\1+/g, "$1");
  if (lang === "he") s = s.replaceAll("r", "ʁ").replaceAll("g", "ɡ");
  else s = s.replace(/ts(?![\p{L}\p{M}\p{N}])/gu, "ʦ");
  s = s
    .replaceAll("tʃ", "ʧ")
    .replaceAll("dʒ", "ʤ")
    .replaceAll("dz", "ʣ")
    .replace(/\s+/g, " ")
    .trim();
  return /[.!?;:,'"')\]}…]$/.test(s) ? s : `${s}.`;
}

/** The voice reads up to 300 symbols at once, and nine of them name the language. */
const MOST = 291;
function cut(sentence: string, lang: Lang) {
  const out: string[] = [];
  let rest = sentence;
  while (spell(rest, lang).length > MOST) {
    const some = rest.slice(0, MOST - 1),
      mark = Math.max(...[...",;:"].map((m) => some.lastIndexOf(m))),
      space = some.lastIndexOf(" "),
      at = mark >= 24 ? mark + 1 : space > 0 ? space : some.length;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}
/** One sentence at a time. Under three words the voice is unsteady, so those join the next one. */
export function pieces(sounds: string, lang: Lang) {
  const out: string[] = [];
  for (const paragraph of sounds.split(/\n\s*\n/)) {
    let held = "";
    const done = () => {
      if (/\p{L}/u.test(held)) out.push(held);
      held = "";
    };
    for (const sentence of paragraph.trim().split(/(?<=[.!?])\s+/)) {
      const parts = cut(sentence, lang);
      for (const part of parts) {
        const both = held ? `${held} ${part}` : part;
        if (held && spell(both, lang).length > MOST) {
          done();
          held = part;
        } else held = both;
        if (parts.length > 1 || held.split(/\s+/).length >= 3) done();
      }
    }
    done();
  }
  return out;
}

/** The language a text is read in. English words inside a Hebrew one are still read as English. */
export const langOf = (text: string): Lang =>
  LATIN.test(text) && !HEBREW.test(text) ? "en" : "he";

/** A sentence, or 600 letters of a text that has no signs at all. */
const SENTENCE = /[^]{0,600}?(?:[.!?…]\s|\n)|[^]{1,600}(?:\s|$)|[^]{1,600}/g;
/** Whole sentences, a few at a time, so that a long text is heard from its start without a wait. */
export function* blocks(text: string) {
  let block = "",
    words = 0;
  for (const [sentence] of text.matchAll(SENTENCE)) {
    block += sentence;
    words += sentence.match(/\S+/g)?.length ?? 0;
    // It ends only where pieces() ends one too.
    if (words < 3) continue;
    words = 0;
    if (block.length < 160) continue;
    yield block;
    block = "";
  }
  if (block.trim()) yield block;
}
export interface Reader {
  readonly rules: Rules;
  /** The English dictionary, asked for only when a text holds English. */
  readonly dictionary: () => Promise<string>;
}
/** A written text as the sounds to say, whole sentences in the order they are said. */
export async function sounds(c: Run, reader: Reader, text: string, who: Who) {
  const lang = langOf(text);
  if (lang === "en")
    return { lang, parts: pieces(english(closed(text), await reader.dictionary()), lang) };
  const said: string[] = [],
    all = prepare(text, reader.rules).split(LATIN_RUN);
  for (const [i, part] of all.entries()) {
    if (!part.trim()) continue;
    if (LATIN.test(part))
      said.push(spell(english(part, await reader.dictionary()), "en").replace(/\.$/, ""));
    else if (i < all.length - 1 && endsSmall(part)) {
      const small = await hebrew(c, pointed(part).trim(), who);
      // One breath with the word after it. At a stress the voice hesitates.
      said.push(small.replace(/[^\s-]+$/, (w) => w.replaceAll("ˈ", "")));
    } else said.push(await hebrew(c, part.trim(), who));
  }
  return { lang, parts: pieces(said.join(" ").replace(/ +(?=[,.!?;:)…])/g, ""), lang) };
}
/** A piece as the numbers of its symbols, between marks that name its language. */
export function symbols(piece: string, lang: Lang, ids: Readonly<Record<string, number>>) {
  const numbers = (s: string) => [...s].flatMap((ch) => ids[ch] ?? []);
  return [...numbers(`<${lang}>`), ...numbers(spell(piece, lang)), ...numbers(`</${lang}>`)];
}
