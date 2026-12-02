// Two models and one phrase: which of them writes it.
// Ported verbatim from bb-plugin-hex for exact bilingual phrase routing parity.
import { english } from "./english.ts";

/** Letters that give a language away. A language that shares its alphabet with others cannot be the main model's. */
export const LETTERS: Record<string, RegExp> = { he: /\p{Script=Hebrew}/gu };
/** From this much of a phrase on, the other model's detection is believed over the language spoken last. */
const CHECK_MS = 1_500;
/** When the other model could not place a phrase, it is asked again once there is this much more of it. */
const RECHECK_MS = 1_000;

export type Ears = {
  /** The main model. It writes its own language, whatever was said. */
  own: () => Promise<string>;
  /** The other model. It writes the language it detects. */
  other: () => Promise<string>;
  /** The main model's letters. */
  letters: RegExp;
};

/** What is known about the language of one dictation (or one recording). */
export type Mind = {
  /** What is being said is taken to be in the main model's language. It carries over from one phrase to the next. */
  own: boolean;
  /** The open phrase. */
  phrase: number;
  /** The other model agreed that the open phrase is in the main model's language: it is not asked about it again. */
  sure: boolean;
  /** How much of the open phrase there must be before the other model is asked about it (again). */
  checkAt: number;
};

export const newMind = (own: boolean): Mind => ({
  own,
  phrase: -1,
  sure: false,
  checkAt: CHECK_MS,
});

const count = (text: string, letters: RegExp) => text.match(letters)?.length ?? 0;
const lettersIn = (text: string) => count(text, /\p{L}/gu);
const words = (text: string) => (text.toLowerCase().match(/\p{L}+/gu) ?? []).join(" ");
/** Whether most of the text's letters are these. */
const writtenIn = (letters: RegExp, text: string) => count(text, letters) * 2 > lettersIn(text);

/**
 * The text for the open phrase, from the model whose language it is in. `ms` is how much of the phrase there
 * is, from its first sound to its last. One transcription when nothing is in doubt, and never more than two.
 */
export async function write(
  mind: Mind,
  about: { phrase: number; ms: number },
  ears: Ears,
): Promise<string> {
  if (about.phrase !== mind.phrase) {
    Object.assign(mind, { phrase: about.phrase, sure: false, checkAt: CHECK_MS });
  }
  const mine = (text: string) => writtenIn(ears.letters, text);
  const foreign = (text: string) =>
    lettersIn(text) > count(text, ears.letters) + count(text, /[a-z]/gi) && !english(text);
  if (mind.sure) return ears.own();

  if (!mind.own) {
    const heard = await ears.other();
    if (mine(heard)) {
      mind.own = true;
      const text = await ears.own();
      if (about.ms >= CHECK_MS && mine(text)) mind.sure = true;
      return text;
    }
    if (!foreign(heard)) return heard;
    const text = await ears.own();
    if (mine(text)) mind.own = true;
    return text;
  }

  const text = await ears.own();
  if (!mine(text) && lettersIn(text) > 0) {
    const heard = await ears.other();
    if (mine(heard) || !(english(heard) || words(heard) === words(text))) return text;
    mind.own = false;
    return heard;
  }
  if (about.ms < mind.checkAt) return text;
  const heard = await ears.other();
  if (mine(heard)) {
    mind.sure = true;
    return text;
  }
  if (english(heard)) {
    mind.own = false;
    return heard;
  }
  mind.checkAt = about.ms + RECHECK_MS;
  return text;
}
