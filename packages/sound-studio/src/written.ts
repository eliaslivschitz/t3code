/** Marks for chanting, for grammar and on Latin letters, which say nothing about the sound. */
const CHANT = /[\u0300-\u036F\u0591-\u05AF\u05BD\u05BF\u05C0\u05C4\u05C5]/g,
  PICTURES = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{1F3FB}-\u{1F3FF}\uFE0F\u20E3]/gu,
  UNSEEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
export const HEBREW = /[א-ת]/,
  LATIN = /[A-Za-z\u00C0-\u024F]/;
const L = "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F",
  LATIN_WORD = `\\d*[${L}][${L}\\d]*(?:['’.\\-/][${L}\\d]+)*`;
/** Words in Latin letters with what is glued to them, and the words and numbers right after them. */
export const LATIN_RUN = new RegExp(
  `(${LATIN_WORD}(?:\\s+(?:${LATIN_WORD}|\\d+(?:[.,]\\d+)*(?![${L}\\d])))*)`,
  "u",
);

export type Rules = (text: string) => string;
/** Numbers, dates, money and abbreviations into Hebrew words, by a small WebAssembly module. */
export async function textRules(bytes: Uint8Array<ArrayBuffer>): Promise<Rules> {
  const module = await WebAssembly.compile(bytes),
    imports: Record<string, Record<string, () => never>> = {};
  // It calls out only to describe its own crash.
  for (const i of WebAssembly.Module.imports(module))
    (imports[i.module] ??= {})[i.name] = () => {
      throw new Error("כללי הטקסט נכשלו");
    };
  const wasm = (await WebAssembly.instantiate(module, imports)).exports as unknown as {
    readonly memory: WebAssembly.Memory;
    normalize(back: number, text: number, size: number, config: number, more: number): void;
    __wbindgen_add_to_stack_pointer(by: number): number;
    __wbindgen_export(at: number, size: number, align: number): void;
    __wbindgen_export2(size: number, align: number): number;
  };
  return (text) => {
    const written = new TextEncoder().encode(text),
      at = wasm.__wbindgen_export2(written.length, 1) >>> 0,
      back = wasm.__wbindgen_add_to_stack_pointer(-16);
    new Uint8Array(wasm.memory.buffer).set(written, at);
    wasm.normalize(back, at, written.length, 0, 0);
    const answer = new Uint32Array(wasm.memory.buffer, back, 2),
      from = answer[0]!,
      size = answer[1]!,
      out = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, from, size));
    wasm.__wbindgen_export(from, size, 1);
    wasm.__wbindgen_add_to_stack_pointer(16);
    return out;
  };
}

/** A small word, said in one breath with the word after it: ב, וה, מה, שב, כשה. Not של, which is a word. */
const SMALL = /^(?!ו?(?:של|כשל)$)ו?(?:ל?כש|ש)?(?:[בכלמ]|מ?ה)?$/,
  /** The Hebrew word that is written as part of the Latin one after it: ב-WhatsApp, מAmazon. */
  GLUED = /(?<![א-ת]["']?)([א-ת]+)["']*$/,
  /** What every letter of a small word says there. Without the words after it the model takes "ל" for "לו" and "מה" for "what". */
  POINTED: Readonly<Record<string, string>> = {
    ו: "וֶ",
    ה: "הַ",
    ב: "בֶּ",
    כ: "כְּ",
    ל: "לֶ",
    מ: "מֵ",
    ש: "שֶׁ",
  };
export const endsSmall = (text: string) => SMALL.test(GLUED.exec(text)?.[1] ?? "?");
export const pointed = (text: string) =>
  text.replace(/[א-ת]+(?=["']*$)/, (word) =>
    [...word]
      .map((letter) => POINTED[letter])
      .join("")
      .replace(/^וֶ(?=[במ])/, "וּ"),
  );

/** After a small word a dash belongs to it, however it was typed: ב- 14:00, ל–Google. After any other word it is only a space: קומה-3, מערכת-AI. */
const dashed = (mark: string) => (all: string, word: string, dash: string) =>
    SMALL.test(word) ? word + mark : dash === "-" ? `${word} ` : all,
  DASH_BEFORE_NUMBER = /([א-ת]+(?:["'][א-ת]+)*)([-–] *)(?=[\d₪$€])/g,
  DASH_BEFORE_LATIN = new RegExp(`([א-ת]+(?:["'][א-ת]+)*)([-–] *)(?=["']?[${L}])`, "g"),
  /** ה-3 is "the third", but not in ה-3.5, ה-3,000, ה-30% and ה-5G. */
  DASH_AFTER_THE = /(?<=ה)-(?=\d+(?:[.,:]\d|%|[A-Za-z])|\d{4})/g,
  DASH_AFTER_LATIN = new RegExp(`(?<=[${L}])-(?=[א-ת])`, "g"),
  /** The end of a Latin word in Hebrew: SMSים, PDF-ים. */
  PLURAL = new RegExp(`(?<=[${L}])-?ים(?![א-ת])`, "g");

/** The first letters by their names. Without points they are "a thousand" and "a house". */
const NAMES = "אַלֶף בֵּית גִימֶל דַלֶת הֵא בַבְ זַיִן חֵית טֵית יוּד".split(" "),
  nameOf = (letter: string) => NAMES["אבגדהוזחטי".indexOf(letter)],
  /** יום א', כיתה ח'2. Not the units in 500 ג' and 5 ד', not ט' באב, which the rules know, and not ה'iPhone'. */
  LETTER = /(?<![א-ת"'׳״’]|\d ?)(?!ט. באב|י. בטבת)([א-י])['׳’](?![א-תA-Za-z]|\d+['׳’])(?:-?(\d))?/g,
  /** דירה 5ב. After a number ג' is a gram. */
  LETTER_AFTER_NUMBER = /(?<=\d)(?:ג|([אבד-י])['׳’]?)(?![א-ת\d"'׳״’])/g,
  /** Here ה' is no letter. */
  GOD = /(?<=(?:בעזרת|ברוך|ירצה|בשם) |(?<![א-ת])[לשבמ])ה['׳’](?![א-תA-Za-z\d])/g;

const MONTHS = "ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר".split(" "),
  PARTS: Readonly<Record<string, string>> = {
    "1/2": "חצי",
    "1/3": "שליש",
    "2/3": "שני שלישים",
    "1/4": "רבע",
    "3/4": "שלושה רבעים",
  },
  SIGNS: Readonly<Record<string, string>> = {
    "+": "פלוס",
    "=": "שווה",
    "×": "כפול",
    "÷": "חלקי",
    "−": "מינוס",
  };
/** A date as the rules read it best. */
const dated = (day: string, month: string) => {
    const name = Number(day) > 0 && Number(day) < 32 && MONTHS[Number(month) - 1];
    return name ? `${day} ב${name}` : undefined;
  },
  FULL_DATE = /(?<=ה-)(\d{1,2})\.(\d{1,2})\.(\d{4}|\d\d)(?!\.?\d)/g,
  /** ה-24.12, but not ה-19.10 ₪ and ה-2.05 אחוז. */
  SHORT_DATE =
    /(?<=ה-)(\d{1,2})\.(0[1-9]|1[0-2])(?!\.?\d|[:/%]|,\d| ?[₪$€]| (?:אחוז|אלף|מילי|שקל|ש["״]ח|דולר|אירו|ק["״]|מטר))/g,
  /** The stroke in רחוב הרצל 12/4, which is no date. */
  IN_A_STREET =
    /(?<=(?:רחוב|רח['׳’]|שדרות|שד['׳’]) (?:[א-ת"'׳״’-]+ ){1,3}\d{1,3})\/(?=\d{1,3}(?![\d/]))/g;

/** A line that ends without a sign still ends a sentence: a title, an item of a list. */
export const closed = (text: string) => text.replace(/(?<![\s.,!?;:])[ \t\r]*\n\s*/g, ".\n");
/** What the pronunciation model can read: numbers in words, and no pictures or invisible marks. */
export function prepare(text: string, rules: Rules) {
  const plain = closed(text)
    .normalize("NFD")
    .replace(CHANT, "")
    .replace(PICTURES, " ")
    .replace(UNSEEN, "")
    .replaceAll("־", "-")
    // The rest of this list is what the rules read wrong or leave as it is.
    .replace(/https?:\/\/(?:www\.)?|www\.(?=[a-z])/gi, "")
    .replace(/([A-Za-z0-9])@(?=[A-Za-z0-9])/g, "$1 at ")
    .replace(/(\d:\d\d)\s*[-–—]\s*(?=\d)/g, "$1 עד ")
    .replace(/(?<![\d:.,])(\d{1,2}):(\d)(?![\d:])/g, "$1 ל-$2")
    .replace(IN_A_STREET, " דירה ")
    .replace(
      /(?<![\d/.,:])(\d{1,2})\/(\d{1,2})(?![\d/]|[.,]\d)/g,
      (all: string, day: string, month: string) =>
        PARTS[all] ?? dated(day, month) ?? `${day} חלקי ${month}`,
    )
    .replace(DASH_BEFORE_NUMBER, dashed("-"))
    .replace(FULL_DATE, (all: string, day: string, month: string, year: string) => {
      const date = dated(day, month);
      return date ? `${date} ${year}` : all;
    })
    .replace(SHORT_DATE, (all: string, day: string, month: string) => dated(day, month) ?? all)
    .replace(DASH_AFTER_THE, "")
    .replace(GOD, "השם")
    // A quote, and not the letter: ב'Google', ב'100'.
    .replace(/(?<![א-ת"'׳״’])(ו?[בהוכלמש])['׳’](?=[A-Za-z]|\d+['׳’])/g, '$1"')
    .replace(
      LETTER,
      (_, letter: string, digit?: string) => nameOf(letter) + (digit ? ` ${digit}` : ""),
    )
    .replace(LETTER_AFTER_NUMBER, ([letter]) => ` ${nameOf(letter!)}`)
    .replace(
      /(?<![א-ת])י["״]([אב])(?![א-ת])/g,
      (_, letter: string) => `${nameOf("י")} ${nameOf(letter)}`,
    )
    .replace(/(?<![א-ת])ט["״]ו(?![א-ת])/g, "טוּ")
    // A version, 1.5.2, and not a date.
    .replace(/(?<![\d.])\d+(?:\.\d+){2,}(?!\.?\d)/g, (all) =>
      /^\d\d?\.\d\d?\.(?:\d\d|\d{4})$/.test(all) ? all : all.replaceAll(".", " נקודה "),
    )
    .replace(/(?<=\d)\s*([+=×÷−])\s*(?=\d)/g, (_, sign: string) => ` ${SIGNS[sign]} `)
    .replace(/(?<=(?:פרק|עמוד|סעיף|שלב|חלק|שיעור)\s)1(?![\d.:/])/g, "אחד");
  return (
    rules(plain)
      // ב-1 בינואר comes back as בהראשון.
      .replace(/(?<![א-ת])([בל])ה(?=ראשון ב)/g, "$1")
      .replace(/[׳’‘`´]/g, "'")
      .replace(/[„“”‟«»‹›<>#*~^|\\•]/g, " ")
      .replaceAll("״", '"')
      // ב-תל אביב and ה-אלף, but not מה-זה.
      .replace(/(?<![^\s("'])([א-ת]+)-(?=["']?[א-ת])/g, (all, word: string) =>
        SMALL.test(word) && !word.endsWith("מה") ? word : all,
      )
      // Not before the rules: they would read the number in לtest123.
      .replace(DASH_BEFORE_LATIN, dashed(""))
      .replace(PLURAL, " אִים")
      .replace(DASH_AFTER_LATIN, "")
      .replace(/[ \t]+/g, " ")
      .trim()
  );
}
