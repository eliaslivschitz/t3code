// "פסיק" becomes a comma at a pause, unless the words before it wait for a noun. In the middle of a
// phrase what follows must begin a clause or make a list, which what describes a noun ("בחוזה",
// "was noted") never does. It reads words only, so it decides the same after every recognizer.
import type { Word } from "./types.ts";

/** One written word, with the marks around it. */
export interface Piece {
  readonly text: string;
  /** The line breaks before it. */
  readonly lead: string;
  readonly word?: Word | undefined;
  /** It ends in a mark that was said, which nothing takes off again. */
  readonly spoken?: true;
  /** The name of a mark that stayed a word. */
  readonly named?: true;
}
export interface Phrase {
  readonly pieces: readonly Piece[];
  /** Line breaks that were said after the last word. */
  readonly gap: string;
}
type Gender = "m" | "f";
interface Command {
  readonly words: readonly string[];
  readonly writes: string;
  /** "פסיק הוא" is about the comma, and "נקודה הוא" starts a sentence about somebody. */
  readonly gender?: Gender | undefined;
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/));
const command = (words: string, writes: string, gender?: Gender): Command => ({
  words: words.split(" "),
  writes,
  gender,
});
/** Also a part of the body, so it is a mark only after a word that announces something. */
const COLON = command("colon", ":");
const COMMANDS: readonly Command[] = [
  command("פסיק", ",", "m"),
  command("נקודה", ".", "f"),
  command("נקודתיים", ":"),
  command("נקודותיים", ":"),
  command("סימן שאלה", "?", "m"),
  command("סימן קריאה", "!", "m"),
  command("שורה חדשה", "\n", "f"),
  command("פסקה חדשה", "\n\n", "f"),
  command("comma", ","),
  command("period", "."),
  command("full stop", "."),
  COLON,
  command("question mark", "?"),
  command("exclamation mark", "!"),
  command("exclamation point", "!"),
  command("new line", "\n"),
  command("newline", "\n"),
  command("new paragraph", "\n\n"),
];
const isLine = ({ writes }: Command) => writes.startsWith("\n");
const ANNOUNCES = set(
  "things items steps question questions reasons ingredients follows tasks topics",
);

/** They tie a noun to the sentence: after the name of a mark they go on about it. */
const TIES = set(`
  בגלל בזכות עבור מאשר של עם בלי ללא על אל עד מן בין לפני אחרי כמו תחת מול ליד מעל מתחת דרך בתוך מתוך לפי כולל במקום
  חוץ אצל נגד סביב לגבי
  of for in on at by from to into onto after before about than during per under over above below near
  beside within without behind across through off inside outside around against except like via with
  between as
`);
/** After one of these a noun must come, so the name of a mark is that noun. */
const BEFORE_NOUN = set(`
  את או רק עוד כל שום איזה איזו איזשהו איזשהי
  אותו אותה בתור המילה מילה הסימן הסימנים סימן שתי שני הוא היא
  a an the and or nor plus my your our their its his each every any another some
  missing trailing leading extra single double first second third last next previous final whole entire
  same serial oxford semi optional unnecessary word symbol sign character key called named
`);
/** The same, unless the sentence already said what it is about: "מה לשים", "what do I need". */
const TAKES_NOUN = set(`
  יש אין היה הייתה היתה יהיה תהיה נשאר נשארה חסר חסרה צריך צריכה צריכים צריכות
  שים שימי שימו תשים תשימי תשימו לשים שמתי שמנו שמה נשים תוסיף תוסיפי תוסיפו להוסיף הוסף הוסיפי
  הוספתי הוספת הוספנו הוסיף הוסיפה מוסיף מוסיפה נוסיף נוסף נוספה כתוב כתבי תכתוב תכתבי תכתבו לכתוב
  כתבתי כתבת כתבנו כתב כתבה כותב כותבת כותבים תוריד תורידי להוריד הורדתי תמחק תמחקי למחוק מחקתי
  תחליף להחליף תקליד תקלידי להקליד הקלד הקלדתי תסמן לסמן סימנתי תעשה תעשי לעשות עשיתי עשית
  פתח תפתח תפתחי לפתוח פתחתי תתחיל תתחילי להתחיל התחלתי התחל רואה ראיתי לראות אומר אומרת אומרים
  אמרת להגיד תגיד תגידי נקרא נקראת תן תני תנו לתת נתן נתנה נתתי נתנו קיבל קיבלה קיבלתי קיבלת
  קיבלנו קיבלו לקבל מקבל מקבלים העלה העלתה העליתי העלית העלינו להעלות מעלה הרוויח הרווחתי הפסיד
  הפסדתי צבר צברתי קלע קלעה קלענו מצא מצאתי מצאנו למצוא תביא להביא הבאתי שכחתי שכחת שכח מזיז
  הוריד הורידה הורידו מוריד מורידה מורידים הוסיפו מוסיפים פתחנו פתחה פתחו פותח פותחת פותחים
  מחק מחקה מחקו מחקנו מוחק מוחקת כתבו החליף החליפה החליפו מחליף מחליפה סימן סימנה סימנו מסמן מסמנת
  העלו מעלים הרוויחה הרוויחו הרווחנו הפסידה הפסידו הפסדנו מצאה מצאו מוצא
  is are was were be been being has have had having need needs needed want wants wanted
  put puts putting add adds added adding insert inserts inserted inserting type types typed typing
  write writes writing wrote place places placed remove removes removed removing delete deletes deleted
  deleting use uses used using see sees saw got get gets getting miss forgot forget start starts
  started starting make makes made say says saying include includes replace replaced
`);
/** They stand between a verb and its noun, or say nothing about either. */
const LOOK_THROUGH = set("לי לך לו לה לנו לכם לכן להם להן פה שם כאן גם שוב כבר בסוף");
/** Said about how a sentence goes on, not about how it ends. */
const ADVERBS = set("עכשיו כרגע מיד שוב כאן פה שם קודם כבר גם now again here there then");
const THIS = set("זה זו זאת this that these those");
/** "את זה" is whole without a noun; "זה" alone waits for one. */
const HOLDS_THIS = set("את על עם של כמו אחרי לפני בלי כל מה מי איך למה בגלל לגבי אל איפה");
const OBJECT_ASKED = set("מה מי what what's whats who who's whose whom which");

/** What can only be said about the mark itself. */
const AFTER_NAME = set(`
  אחד אחת גדול גדולה קטן קטנה מיותר מיותרת נוסף נוספת אחר אחרת חסר חסרה כזה כזאת כזו הזה הזאת
  הזו ההוא ההיא ראשון ראשונה שני שנייה אחרון אחרונה ריק ריקה מפריד מפרידה עליון
  separated separator separators delimited delimiter splice splices key keys placement usage
  button icon emoji symbol character characters char chars item items break breaks sign
  cancer cancers cancerous screening screenings surgery polyp polyps cleanse biopsy infection
  means mean itself
`);
/** What begins a clause, and cannot describe the name of a mark. */
const STARTS_CLAUSE = set(`
  אני אתה את אנחנו אתם אתן יש אין אז אבל כן בוא בואי בואו תודה שלום אפשר צריך צריכה מה מי למה
  איך איפה מתי האם כי אולי אם כאשר למרות אלא למשל כלומר לכן גם
  i i'm i'll i've i'd we we're we'll we've you you're you'll he he's she she's it's they they're
  then so but thanks thank there's what what's why how who let's let maybe however because if when
  although since which where the a an my your our his her their this these those yes ok okay
`);
/** They begin a question only with somebody after them: "can you", but "a comma can help". */
const AUXILIARY = set("can could would will should do don't did does are is was were have has");
const PRONOUNS = set("i you we they he she it there");
const NOT_A_START = set(`
  הכי הזה הזו הזאת הזאתי היום הבוקר הערב הלילה השבוע החודש השנה הפעם הפוך הרוס הולם
  לנו שלנו אצלנו בינינו ממנו עלינו אלינו איתנו
`);
/** After these a mark can stand before anything: "שלום פסיק דנה". */
const GREETINGS = set(`
  שלום היי הי אהלן תודה כן בוקר ערב סליחה טוב אוקיי יופי
  hello hi hey dear thanks yes ok okay sure sorry great
`);
/** The word that says which period of time it is. */
const PERIOD_OF = set(`
  time trial grace billing waiting notice rest long longer short shorter brief extended current free test
  testing reporting transition probation probationary class menstrual ice sample review evaluation
  accounting fiscal payment retention cooling holding training adjustment pay warranty contract early
  late study school lunch game service subscription renewal cooling-off limited fixed given set certain
  one two three four five six ten month year week day hour hours days weeks months years quiet dry
  busy difficult hard good bad new old historical jurassic victorian medieval colonial
`);
const NUMBER_WORDS = set(`
  אפס אחת שתיים שתים שלוש ארבע חמש שש שבע שמונה תשע עשר אחד שניים שלושה ארבעה חמישה שישה שבעה
  תשעה עשרה עשרים שלושים ארבעים חמישים שישים שבעים שמונים תשעים מאה
  zero one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty
`);
const SIZES = set("big huge large giant small little tiny bold red blinking");
const JOINERS = set("או and or nor versus vs");

/** The marks a recognizer writes by itself. */
const OWN_MARKS = /[.,;:!?…،؛؟]+$/u;
const CLOSERS = /["'”’»)\]}]*$/u;
const coreOf = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u0591-\u05C7]/gu, "")
    .replaceAll("’", "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .toLowerCase();
/** "ושל" and "באותה" are "של" and "אותה" with a letter that Hebrew writes together with them. */
const has = (words: ReadonlySet<string>, core: string) =>
  words.has(core) ||
  [/^[ובלמכש]/, /^[וש][בלמכ]|^[בלמכ]ש/].some((prefix) => {
    const bare = core.replace(prefix, "");
    return bare !== core && bare.length > 1 && words.has(bare);
  });
/** "משלוש פסיק חמש" and "ב-3 נקודה 5" are numbers too. */
const isNumber = (core: string) =>
  /^(?:[ובלמכש]{1,2}[-־]?)?\d/u.test(core) || has(NUMBER_WORDS, core);
/** "בתו", but not "מאות", which only looks like "מ" and "אות". */
const KEY_NAME = /^[ובלכה]?(?:תו|מקש|אות)$/;
/** "שינינו", "לשנות" and "תשאיר" can all be waiting for what they change. */
const looksLikeVerb = (core: string) => /^\p{L}{2,}(?:תי|נו)$|^[לת]\p{L}{3,}$/u.test(core);
/** Also "מדביק", "עוברים", "הדביקה" and "נוצרת", and nouns that look the same. */
const couldBeVerb = (core: string) =>
  looksLikeVerb(core) ||
  /^מ\p{L}{3,}$|^\p{L}ו\p{L}{2}(?:ים|ות|ת)?$|^ה\p{L}{2}י\p{L}[הו]?$|^נ\p{L}{3,}ת$/u.test(core);
const endsPart = ({ text, spoken }: Piece) =>
  spoken === true || OWN_MARKS.test(text.replace(CLOSERS, ""));

function startsClause(core: string, { gender }: Command): boolean {
  if (core === "הוא") return gender === "f";
  if (core === "היא") return gender === "m";
  if (core === "הם" || core === "הן") return gender !== undefined;
  if (STARTS_CLAUSE.has(core)) return true;
  if (NOT_A_START.has(core)) return false;
  if (core.startsWith("ו")) return core === "ואז" || STARTS_CLAUSE.has(core.slice(1));
  return (
    // "קניתי", "הלכנו", "תבדוק" and "הילדים" cannot describe a noun that has no "ה".
    /^[^ש]\p{L}{2,}(?:תי|נו)$/u.test(core) ||
    /^ת\p{L}{2,}[^התין]$/u.test(core) ||
    (/^ה\p{L}{2,}[^י]$/u.test(core) && (gender !== "f" || !/[הת]$/.test(core)))
  );
}

/** These last words can still turn out to be a command. */
const becomesCommand = (rest: readonly string[]) =>
  COMMANDS.some(
    ({ words }) =>
      rest.length <= words.length &&
      rest.every((core, k) =>
        k === rest.length - 1 ? core && words[k]!.startsWith(core) : core === words[k],
      ),
  );

class Reader {
  private readonly tokens: readonly Piece[];
  private readonly cores: readonly string[];
  private readonly open: boolean;
  constructor(tokens: readonly Piece[], open: boolean) {
    this.tokens = tokens;
    this.cores = tokens.map((t) => coreOf(t.text));
    this.open = open;
  }

  at(i: number): Command | undefined {
    return COMMANDS.find(({ words }) =>
      words.every((word, k) => {
        const token = this.tokens[i + k];
        return (
          token !== undefined &&
          this.cores[i + k] === word &&
          // A quoted name is a name, and marks or a break in the middle mean two things were said.
          !/^["'“‘«([{]/u.test(token.text) &&
          (k === 0 || !token.lead) &&
          (k === words.length - 1 || !OWN_MARKS.test(token.text))
        );
      }),
    );
  }

  /** More words can still come and change what is here. */
  undecided(i: number): boolean {
    if (!this.open || i >= this.tokens.length) return false;
    if (becomesCommand(this.cores.slice(i))) return true;
    const found = this.at(i);
    return found !== undefined && this.after(i, found) === "wait";
  }

  /**
   * What comes after the command: a pause, a new clause, a word that could be the next of a list,
   * or something that goes on about the mark. "repeats" when the same mark follows that word.
   */
  after(i: number, found: Command): "pause" | "clause" | "repeats" | "word" | "name" | "wait" {
    const next = i + found.words.length,
      last = this.tokens.length - 1,
      core = this.cores[next];
    if (core === undefined) return this.open ? "wait" : "pause";
    const rest = this.cores.slice(next);
    // The last word may not be whole yet.
    if (
      this.open &&
      (next >= last ||
        becomesCommand(rest) ||
        (JOINERS.has(core) && (next + 1 >= last || becomesCommand(rest.slice(1)))) ||
        (core.startsWith("ו") && becomesCommand([core.slice(1), ...rest.slice(1)])))
    )
      return "wait";
    // "פסיק, נקודה וסימן שאלה" is a list of names.
    if (this.listed(next)) return "name";
    const second = this.at(next);
    if (second) {
      if (
        isLine(second) ||
        second.writes === found.writes ||
        /^[?!]{2}$/.test(found.writes + second.writes)
      )
        return "pause";
      if (isLine(found)) return "name";
      const then = this.after(next, second);
      if (then === "wait") return "wait";
      const past = next + second.words.length;
      return (then !== "name" && then !== "word") || this.at(past) || this.listed(past)
        ? "name"
        : "word";
    }
    if (this.tokens[next]!.lead || /[^\p{L}\p{N}]$/u.test(this.tokens[next - 1]!.text))
      return "pause";
    if (AFTER_NAME.has(core) || TIES.has(core)) return "name";
    if (AUXILIARY.has(core) || core === "and" || core === "or") {
      if (this.open && next + 1 >= last) return "wait";
      const then = this.cores[next + 1] ?? "";
      return (
        core === "and"
          ? startsClause(then, found)
          : core === "or"
            ? then === "not"
            : PRONOUNS.has(then)
      )
        ? "clause"
        : "name";
    }
    if (startsClause(core, found)) return "clause";
    // "חלב פסיק לחם פסיק": one word that may be tied to the mark ("בחוזה"), or up to three.
    const longest = /^[ובלמכש]/.test(core) ? 1 : 3;
    for (let k = next + 1; k <= next + longest; k++) {
      if (this.open && becomesCommand(this.cores.slice(k))) return "wait";
      const again = this.at(k);
      if (again) {
        const waits = has(BEFORE_NOUN, this.cores[k - 1]!) || has(TAKES_NOUN, this.cores[k - 1]!);
        const list = again.writes === found.writes || found.writes + again.writes === ":,";
        return list && !waits ? "repeats" : "word";
      }
      if (k >= this.tokens.length) return this.open ? "wait" : "word";
    }
    return "word";
  }
  private listed(i: number) {
    const core = this.cores[i];
    if (core === undefined) return false;
    if (JOINERS.has(core)) return this.at(i + 1) !== undefined;
    return (
      core.startsWith("ו") &&
      COMMANDS.some(({ words }) =>
        words.every((word, k) => this.cores[i + k] === (k ? word : `ו${word}`)),
      )
    );
  }
  core(i: number) {
    return this.cores[i];
  }
}

/** Whether the words before the command are waiting for a noun. */
function waitsForNoun(before: readonly Piece[], found: Command, clause: boolean, alone: boolean) {
  const cores = before.map((p) => coreOf(p.text));
  let from = before.length;
  // The sentence so far: marks and line breaks cut it.
  while (from > 0 && !endsPart(before[from - 1]!) && !(before[from]?.lead ?? "")) from--;
  const sentence = cores.slice(from);
  let at = sentence.length - 1;
  if (at < 0) return false;
  const last = sentence[at]!;
  const asks = /[?!]/.test(found.writes);
  if (THIS.has(last)) {
    const holder = sentence[at - 1]?.replace(/^ו/, "");
    // "מה זה פסיק" asks about the comma.
    if (OBJECT_ASKED.has(holder ?? "")) return !asks;
    if (/[a-z]/.test(last)) return !asked(sentence, at);
    return holder === undefined || !HOLDS_THIS.has(holder);
  }
  if (last === "no") return at > 0;
  const before1 = sentence[at - 1] ?? "",
    risky = found.writes === ".";
  if (risky && PERIOD_OF.has(last)) return true;
  if (
    /^(?:a|an|the|this|that|my|your|our|their|his|her)$/.test(before1) &&
    (SIZES.has(last) || /(?:ing|ion|al|ic|an|ary|ment|ed|ive|ance|ous)$/.test(last))
  )
    return risky || SIZES.has(last) || !clause;
  if (
    risky &&
    /(?:ful|ular|ous|al|ic|ive|less|vy)$/.test(last) &&
    !/^(?:is|are|was|were|be|very|so|too|it's|that's|i'm)$/.test(before1)
  )
    return true;
  // A line break takes words away and leaves no sign of them, so it is the strictest. Said by
  // itself, between two pauses, it cannot be what a verb is about.
  if (isLine(found) && !alone && (ADVERBS.has(last) || couldBeVerb(last))) return true;
  while (at > 0 && LOOK_THROUGH.has(sentence[at]!)) at--;
  const seen = sentence[at]!;
  if (seen === "her") return risky;
  if (at === sentence.length - 1) {
    if (has(BEFORE_NOUN, seen) || KEY_NAME.test(seen)) return true;
    if (has(TIES, seen)) return !asked(sentence, at);
    if (looksLikeVerb(seen) && found.writes === "," && !clause) return true;
  }
  if (!has(TAKES_NOUN, seen)) return false;
  // "what is comma" asks about the word.
  return !asked(sentence, at) || (!asks && /^(?:is|are|was|were)$/.test(seen));
}
/** "מה לעשות" and "what are you looking for" have their noun at the start. */
const asked = (sentence: readonly string[], verb: number) =>
  sentence.slice(0, verb).some((core) => {
    const bare = core.replace(/^ו/, "");
    return (
      OBJECT_ASKED.has(bare) ||
      (/^where/.test(bare) && TIES.has(sentence[verb]!)) ||
      (bare === "how" && THIS.has(sentence[verb]!))
    );
  });

const ELLIPSIS = /(?:\.{2,}|…)$/u;
function mark(out: Piece[], writes: string, closing: string) {
  // A recognizer can write its own mark apart from the word.
  while (
    out.length > 1 &&
    !out.at(-1)!.spoken &&
    !out.at(-1)!.text.replace(OWN_MARKS, "") &&
    !ELLIPSIS.test(out.at(-1)!.text)
  ) {
    const { lead } = out.pop()!;
    if (lead) break;
  }
  const last = out.pop()!,
    closers = CLOSERS.exec(last.text)![0],
    inside = last.text.slice(0, last.text.length - closers.length);
  // A quote that ends in this mark has it already, and only "!!" and "??" are said twice on purpose.
  const twice = inside.endsWith(writes) && !(last.spoken && /[?!]/.test(writes)),
    done = twice || (writes === "." && ELLIPSIS.test(inside)),
    own = last.spoken || ELLIPSIS.test(inside) ? inside : inside.replace(OWN_MARKS, ""),
    text = (done ? last.text : own + closers + writes) + closing;
  out.push({ ...last, text, spoken: true, ...(last.word && { word: { ...last.word, text } }) });
}

/** Cuts a text into words. The recognizer's own go along while they fit it. */
export function piecesOf(text: string, words?: readonly Word[]): Piece[] {
  const found = [...text.matchAll(/(\s*)(\S+)/gu)],
    fits = words?.length === found.length;
  return found.map(([, space = "", text = ""], i) => ({
    text,
    lead: i ? "\n".repeat(Math.min(2, space.split("\n").length - 1)) : "",
    ...(fits && { word: words[i]! }),
  }));
}
/** The first word is a command, or could still become one. */
export function beginsWithMark(tokens: readonly Piece[], open: boolean) {
  const reader = new Reader(tokens, open);
  return reader.at(0) !== undefined || reader.undecided(0);
}

/**
 * Writes the marks that were said. `before` is the phrase that these words go on from, and comes
 * back with a mark that belongs to it. With `open`, words that may still become a mark, or stop
 * being one, are left out, so nothing that is shown changes its mind.
 */
export function punctuated(
  tokens: readonly Piece[],
  before: Phrase = { pieces: [], gap: "" },
  open = false,
): { readonly head: readonly Piece[]; readonly own: readonly Piece[]; readonly gap: string } {
  const reader = new Reader(tokens, open),
    out = [...before.pieces];
  let { gap } = before,
    base = out.length;
  for (let i = 0; i < tokens.length && !reader.undecided(i);) {
    const found = reader.at(i),
      size = found?.words.length ?? 1;
    if (found && writes(found, i)) {
      if (found.writes.startsWith("\n")) gap = (gap + found.writes).slice(0, 2);
      else {
        const said = tokens[i + size - 1]!.text;
        mark(out, found.writes, CLOSERS.exec(said)![0]);
        base = Math.min(base, out.length);
      }
    } else
      for (const token of tokens.slice(i, i + size)) {
        const lead = token.lead || gap;
        out.push({ ...token, lead, ...(found && { named: true as const }) });
        gap = "";
      }
    i += size;
  }
  return { head: out.slice(0, base), own: out.slice(base), gap };

  function writes(found: Command, i: number) {
    const last = out.at(-1),
      line = found.writes.startsWith("\n");
    // With nothing before it, it is more likely what the sentence is about.
    if (!last || (!line && (gap || tokens[i]!.lead)) || (last.named && !endsPart(last)))
      return false;
    const next = reader.after(i, found),
      word = coreOf(last.text);
    if (next === "name" || (found === COLON && !ANNOUNCES.has(word))) return false;
    const after = reader.core(i + found.words.length);
    // "שלוש פסיק חמש" is a number.
    if (/^[.,:]$/.test(found.writes) && after !== undefined)
      if (isNumber(word) && isNumber(after)) return false;
    if (gap) return true;
    if (next === "word" && !anythingCanFollow(found, last)) return false;
    if (next === "repeats" && found.writes === ".") return false;
    // "להביא נקודתיים מים פסיק": the list after it is what the verb waits for.
    if (next === "repeats" && found.writes === ":") return true;
    return !waitsForNoun(out, found, next === "clause", i === 0 && next === "pause");
  }
  /** The mark is one of a list, or comes where a sentence cannot go on. */
  function anythingCanFollow(found: Command, last: Piece) {
    if (found === COLON) return true;
    if (isLine(found)) return last.spoken === true || out.some(({ lead }) => lead);
    if (found.writes !== ",") return false;
    let from = out.length;
    while (from > 0 && !endsPart(out[from - 1]!) && !out[from]?.lead) from--;
    const mark = out[from - 1];
    if (mark?.spoken && /[,:]$/.test(mark.text)) return true;
    return out.length - from <= 3 && GREETINGS.has(coreOf(out[from]?.text ?? ""));
  }
}

export const written = (pieces: readonly Piece[]) =>
  pieces.map(({ text, lead }, i) => (i ? lead || " " : "") + text).join("");
