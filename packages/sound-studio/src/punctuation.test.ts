import { expect, it } from "vite-plus/test";
import { PROCESSORS } from "./processors.ts";
import { piecesOf, punctuated, written } from "./punctuation.ts";
import type { NodeContext, TextItem } from "./types.ts";

const write = (said: string, open = false) =>
  written(punctuated(piecesOf(said), undefined, open).own);

/** What was said, and what is written. */
const WRITES = [
  ["שלום פסיק מה שלומך סימן שאלה", "שלום, מה שלומך?"],
  ["הגעתי הביתה נקודה", "הגעתי הביתה."],
  ["הגעתי הביתה נקודה אני עייף", "הגעתי הביתה. אני עייף"],
  ["הלכתי לחנות נקודה קניתי חלב נקודה", "הלכתי לחנות. קניתי חלב."],
  ["סיימנו נקודה הילדים ישנים", "סיימנו. הילדים ישנים"],
  ["תבדוק את זה נקודה", "תבדוק את זה."],
  ["זה מה שיש נקודה", "זה מה שיש."],
  ["הוא גר פה נקודה", "הוא גר פה."],
  ["איזה יופי סימן קריאה תודה", "איזה יופי! תודה"],
  ["מה לעשות סימן שאלה", "מה לעשות?"],
  ["מה זה סימן שאלה", "מה זה?"],
  ["צריך לקנות נקודתיים חלב פסיק לחם פסיק ביצים", "צריך לקנות: חלב, לחם, ביצים"],
  ["היי דנה שורה חדשה מה נשמע", "היי דנה\nמה נשמע"],
  ["זה הסיכום נקודה פסקה חדשה מחר נמשיך", "זה הסיכום.\n\nמחר נמשיך"],
  ["אתה רציני סימן שאלה סימן קריאה", "אתה רציני?!"],
  ["שלום פסיק נקודה חשובה היא הזמן", "שלום, נקודה חשובה היא הזמן"],
  ["תריץ npm install פסיק ואז build", "תריץ npm install, ואז build"],
  ["hello comma how are you question mark", "hello, how are you?"],
  ["I went home period then I slept period", "I went home. then I slept."],
  ["I went to the store period", "I went to the store."],
  ["he said comma I'm done", "he said, I'm done"],
  ["what are you looking for question mark", "what are you looking for?"],
  ["what do you want exclamation point", "what do you want!"],
  ["we need three things colon milk comma bread", "we need three things: milk, bread"],
  ["dear Dana new paragraph thanks for the call", "dear Dana\n\nthanks for the call"],
  ["first step new line second step new line done", "first step\nsecond step\ndone"],
  ["הגענו בזמן פסיק אפשר להתחיל", "הגענו בזמן, אפשר להתחיל"],
  ["הבעיה היא כזאת נקודתיים השרת נפל", "הבעיה היא כזאת: השרת נפל"],
  ["ראיתי אותו אתמול נקודה הוא נראה טוב", "ראיתי אותו אתמול. הוא נראה טוב"],
  ["צריך להביא נקודתיים מים פסיק כוסות", "צריך להביא: מים, כוסות"],
  ["זה עולה שלוש מאות נקודה", "זה עולה שלוש מאות."],
  ["שלום פסיק דנה", "שלום, דנה"],
  ["the build is broken comma but the tests pass", "the build is broken, but the tests pass"],
  // The recognizer heard the pause, or wrote the same mark by itself.
  ["שלום, פסיק, מה שלומך? סימן שאלה.", "שלום, מה שלומך?"],
  ["הגעתי. נקודה. חשוב לנוח", "הגעתי. חשוב לנוח"],
  ["I said no. Period.", "I said no."],
  ["Is it done? Question mark.", "Is it done?"],
  ['הוא אמר "שלום פסיק" והלך', 'הוא אמר "שלום," והלך'],
  // One mark, also when it is said twice or stands inside a quote. An ellipsis stays.
  ['הוא אמר "שלום." נקודה', 'הוא אמר "שלום."'],
  ["is it done (yes?) question mark", "is it done (yes?)"],
  ["שלום פסיק פסיק", "שלום,"],
  ["שלום... נקודה", "שלום..."],
  ["wait... comma then go", "wait..., then go"],
] as const;
/** Ordinary speech, and what cannot be told from it. */
const STAYS = [
  "נקודה חשובה",
  "יש לי נקודה",
  "יש לי נקודה חשובה להגיד",
  "זו נקודה טובה",
  "אתמול הוא העלה נקודה",
  "קיבלתי נקודה במבחן",
  "מאותה נקודה המשכנו ללכת",
  "דיברנו על נקודה אחת",
  "בכל נקודה אני עוצר",
  "הפגישה הייתה נקודה לא ברורה",
  "שים פסיק אחרי המילה",
  "חסר פה פסיק",
  "כתבתי את זה בלי פסיק",
  "שלוש פסיק חמש",
  "גרסה 3 נקודה 5",
  "תוסיף סימן שאלה בסוף",
  "איפה לשים סימן שאלה",
  "זה סימן שאלה גדול",
  "תפתח שורה חדשה בטבלה",
  "נוספה שורה חדשה",
  "הסימנים הם פסיק, נקודה וסימן שאלה",
  "הסימנים הם פסיק נקודה וסימן שאלה",
  "למדנו פסיק נקודה סימן שאלה",
  "האתר הוא גוגל נקודה קום",
  "סימן שאלה",
  "a long period of time",
  "during the trial period",
  "the billing period then starts again",
  "she got her period",
  "this is a transition period",
  "put a comma after the name",
  "remove the trailing comma",
  "a comma separated list",
  "comma separated values",
  "use comma or period",
  "there is no comma here",
  "he has colon cancer",
  "patients with colon cancer",
  "add a question mark at the end",
  "that is a big question mark",
  "where do I put the question mark",
  "add a new line of code",
  "we launched a new line of products",
  "three comma five",
  "version two period one",
  "בלי לשנות פסיק בחוזה",
  "פתחנו שורה חדשה בטבלה",
  "הכל תחת סימן שאלה כרגע",
  "תשאיר פסיק בין הפריטים",
  "יורדים שורה חדשה וממשיכים",
  "מה זה נקודתיים",
  "מישהו מחק פסיק בחוזה",
  "הדפדפן מציג סימן שאלה במקום התמונה",
  "המזכירה החליפה פסיק בנקודה ושלחה שוב",
  "עדיף פסיק מאשר נקודה",
  "כשלוחצים אנטר נוצרת שורה חדשה",
  "המחיר עלה משלוש פסיק חמש לארבע פסיק שתיים",
  "אל תשתמש בקוד בתו נקודתיים",
  "הוא הקיש במקש סימן שאלה",
  "הפרויקט נכשל בגלל נקודה",
  "הם הורידו לנו נקודה",
  "אנחנו מתחילים עכשיו פסקה חדשה",
  "הבאג קורה כשהמשתמש מדביק שורה חדשה",
  "הלקוח שאל איפה עוברים שורה חדשה",
  "לדעתי פסיק הוא הכרחי",
  "inflammation of the descending colon was noted",
  "inflammation of the descending colon",
  "the ascending colon looks normal",
  "normal colon mucosa throughout",
  "the surgeon resected the transverse colon yesterday",
  "we removed the sigmoid colon we saw no polyps",
  "he reports irregular period pain",
  "the parser throws on a comma without a value",
] as const;

it.each(WRITES)("writes the marks of: %s", (said, text) => expect(write(said)).toBe(text));
it.each(STAYS)("leaves the words of: %s", (said) => expect(write(said)).toBe(said));

it("never shows a word that a later one turns into a mark, or the other way round", () => {
  for (const said of [...WRITES.map(([said]) => said), ...STAYS]) {
    // What the recognizer writes by itself is replaced once the mark is said.
    if (/[.,?]/.test(said)) continue;
    const text = write(said);
    for (let i = 1; i <= said.length; i++) {
      const shown = write(said.slice(0, i), true);
      expect(text.startsWith(shown), `${said.slice(0, i)} → ${shown}`).toBe(true);
    }
  }
});

type Said = string | { readonly partial: string; readonly guess?: true };
/** The phrases of one dictation. The last text of every id is what the draft holds. */
async function phrases(...said: readonly Said[]) {
  const texts = new Map<string, TextItem>(),
    node = await PROCESSORS.punctuate!({
      params: {},
      emit: (_port, _kind, item) => texts.set((item as TextItem).id, item as TextItem),
    } as Pick<NodeContext, "params" | "emit"> as NodeContext);
  let n = 0;
  for (const one of said) {
    const final = typeof one === "string",
      text = final ? one : one.partial;
    await node.push("in", {
      id: `p${n}`,
      t0: n,
      t1: n + 1,
      text,
      final,
      ...(!final && one.guess && { guess: true }),
    });
    if (final) n++;
  }
  const read = () =>
    [...texts.values()].flatMap(({ text, final }) => (text ? [{ text, final }] : []));
  const before = read();
  await node.flush?.();
  return { before, after: read() };
}

it("gives a mark that was said after a pause to the phrase before it", async () => {
  // A recognizer that ends every phrase with a mark of its own.
  expect((await phrases("Is it done.", "Question mark.", "Yes.")).after.map((t) => t.text)).toEqual(
    ["Is it done?", "Yes."],
  );
  expect((await phrases("שלום", "פסיק מה שלומך")).after.map((t) => t.text)).toEqual([
    "שלום,",
    "מה שלומך",
  ]);
});

it("keeps a line break in the middle of one text, where nothing trims it", async () => {
  expect((await phrases("first line", "new line", "second line", "third")).after).toEqual([
    { text: "first line\nsecond line", final: true },
    { text: "third", final: true },
  ]);
  expect((await phrases("שלום שורה חדשה", "מה נשמע")).after).toEqual([
    { text: "שלום\nמה נשמע", final: true },
  ]);
});

it("lets a phrase go as soon as the next one begins with other words", async () => {
  expect((await phrases("שלום", { partial: "מה" })).before).toEqual([
    { text: "שלום", final: true },
    { text: "מה", final: false },
  ]);
  expect((await phrases("שלום", { partial: "פסי" })).before).toEqual([
    { text: "שלום", final: false },
  ]);
});

it("takes a mark back when the words it came from are taken back", async () => {
  expect((await phrases("שלום", { partial: "פסיק מה שלומך" }, "")).before).toEqual([
    { text: "שלום", final: false },
  ]);
  // An early guess never changes the phrase before it.
  for (const text of ["פסיק מה שלומך", "מה נשמע"])
    expect((await phrases("שלום שורה חדשה", { partial: text, guess: true })).before).toEqual([
      { text: "שלום", final: false },
    ]);
});

it("keeps the words on the screen while an early guess looks further", async () => {
  const guessed = async (...then: readonly Said[]) =>
    (await phrases("שלום", { partial: "פסיק מה שלומך" }, ...then)).before.map((t) => t.text);
  expect(await guessed({ partial: "פסיק מה שלומך היום", guess: true })).toEqual([
    "שלום,",
    "מה שלומך",
  ]);
  expect(await guessed({ partial: "טוב מה שלומך", guess: true })).toEqual(["שלום", "טוב מה שלומך"]);
  expect(await guessed({ partial: "טוב מה שלומך", guess: true }, "")).toEqual(["שלום"]);
});

it("takes a line break that was said alone, whatever came before it", async () => {
  expect((await phrases("הפגישה מתחילים", "שורה חדשה", "תודה")).after.map((t) => t.text)).toEqual([
    "הפגישה מתחילים\nתודה",
  ]);
});
