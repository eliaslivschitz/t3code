/** English into sounds with the CMU dictionary, in the notation the voice learned. */
const SOUND: Readonly<Record<string, string>> = {
    AA: "ɑː",
    AE: "æ",
    AH: "ʌ",
    AO: "ɔː",
    AW: "aʊ",
    AY: "aɪ",
    CH: "tʃ",
    DH: "ð",
    EH: "ɛ",
    ER: "ɜː",
    EY: "eɪ",
    G: "ɡ",
    HH: "h",
    IH: "ɪ",
    IY: "iː",
    JH: "dʒ",
    NG: "ŋ",
    OW: "oʊ",
    OY: "ɔɪ",
    R: "ɹ",
    SH: "ʃ",
    TH: "θ",
    UH: "ʊ",
    UW: "uː",
    Y: "j",
    ZH: "ʒ",
  },
  WEAK: Readonly<Record<string, string>> = { AH: "ə", ER: "ɚ", IY: "i", UW: "u" },
  MARK = ["", "ˈ", "ˌ"],
  /** Little words are said without stress. Those whose sound also changes have it here. */
  LITTLE: Readonly<Record<string, string>> = {
    ...Object.fromEntries(
      "am are as at be been but by can could from had has have he her him his i if in is it its me my of or our she should than that their them there these they this us we were what when which who will with would your"
        .split(" ")
        .map((w) => [w, ""]),
    ),
    a: "ɐ",
    an: "ɐn",
    and: "ænd",
    for: "fɔːɹ",
    on: "ˌɔn",
    over: "ˌoʊvɚ",
    the: "ðə",
    to: "tə",
    was: "wʌz",
    you: "juː",
  };

/** One dictionary line as sounds, for example "HH AH0 L OW1". */
function say(line: string, stressed = true) {
  const parts = line
    .split(" ")
    .map((p) => ({ name: p.replace(/\d/, ""), stress: /\d/.exec(p)?.[0] }));
  return parts
    .map(({ name, stress }, i) => {
      const before = parts[i - 1],
        next = parts[i + 1];
      if (stress === undefined)
        // Between vowels, American speech only taps the tongue: city, party, water.
        return name === "T" && next?.stress === "0" && (before?.stress || before?.name === "R")
          ? "ɾ"
          : (SOUND[name] ?? name.toLowerCase());
      return (
        (stressed ? MARK[Number(stress)]! : "") +
        ((stress === "0" && WEAK[name]) || SOUND[name]!) +
        (name === "ER" && next?.stress ? "ɹ" : "")
      );
    })
    .join("");
}

/** Spelling to sound for names that are in no dictionary. The longest match wins. */
const GUESS = new Map(
  (
    "tion:SH AH0 N,sion:ZH AH0 N,igh:AY,tch:CH,dge:JH,ch:CH,sh:SH,th:TH,ph:F,wh:W,ck:K,qu:K W,ng:NG,kn:N,wr:R," +
    "ee:IY,ea:IY,oo:UW,ou:AW,ow:OW,oa:OW,oi:OY,oy:OY,ai:EY,ay:EY,ey:IY,ie:IY,au:AO,aw:AO,ew:UW,ue:UW," +
    "ar:AA R,or:AO R,er:ER,ir:ER,ur:ER,ce:S EH,ci:S IH,cy:S IY,ge:JH EH,gi:JH IH," +
    "a:AE,b:B,c:K,d:D,e:EH,f:F,g:G,h:HH,i:IH,j:JH,k:K,l:L,m:M,n:N,o:OW,p:P,q:K,r:R,s:S,t:T,u:AH,v:V,w:W,x:K S,y:IY,z:Z"
  )
    .split(",")
    .map((p) => p.split(":") as [string, string]),
);
const LONG: Readonly<Record<string, string>> = { a: "EY", e: "IY", i: "AY", o: "OW", u: "UW" };
function guess(word: string) {
  const out: string[] = [],
    read = (s: string) => {
      for (let i = 0; i < s.length;) {
        const size = [4, 3, 2, 1].find((n) => GUESS.has(s.slice(i, i + n))) ?? 0;
        if (size && !(size === 1 && s[i] === s[i + 1]))
          out.push(...GUESS.get(s.slice(i, i + size))!.split(" "));
        i += size || 1;
      }
    },
    // A silent e at the end makes the vowel before it long.
    long = /^(.*)([aeiou])([^aeiouwxy])e$/.exec(word);
  read(long ? long[1]! : word);
  if (long) {
    out.push(LONG[long[2]!]!);
    read(long[3]!);
  }
  let first = true;
  return out
    .map((p) => {
      if (!/^[AEIOU][A-Z]$/.test(p)) return p;
      const stress = first ? "1" : "0";
      first = false;
      return p + stress;
    })
    .join(" ");
}

const ONES =
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
      " ",
    ),
  TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" "),
  ORDER: Readonly<Record<string, string>> = {
    one: "first",
    two: "second",
    three: "third",
    five: "fifth",
    eight: "eighth",
    nine: "ninth",
    twelve: "twelfth",
  };
function count(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? ` ${ONES[n % 10]}` : "");
  for (const [size, name] of [
    [1e9, "billion"],
    [1e6, "million"],
    [1e3, "thousand"],
  ] as const)
    if (n >= size)
      return `${count(Math.floor(n / size))} ${name}${n % size ? ` ${count(n % size)}` : ""}`;
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${count(n % 100)}` : ""}`;
}
const order = (n: number) =>
  count(n).replace(
    /[a-z]+$/,
    (w) => ORDER[w] ?? (w.endsWith("y") ? `${w.slice(0, -1)}ieth` : `${w}th`),
  );
const digits = (s: string) => [...s].map((d) => ONES[Number(d)]).join(" ");
function number(s: string) {
  const [whole = "", part] = s.replaceAll(",", "").split("."),
    n = Number(whole),
    end = n % 100,
    one = whole.length > 12 || (whole.length > 1 && whole.startsWith("0")),
    said = one ? digits(whole) : count(n);
  // A year is said in two halves, except the first ten of a millennium.
  if (/^(?:1[1-9]|20)\d\d$/.test(s) && n % 1000 >= 10)
    return `${count((n - end) / 100)} ${end > 9 ? count(end) : end ? `oh ${ONES[end]}` : "hundred"}`;
  return part ? `${said} point ${digits(part)}` : said;
}

/** Written in capitals and still said as words. */
const AS_WORD = new Set(["RAM", "ROM", "PIN", "SIM", "GIF"]),
  MONEY: Readonly<Record<string, string>> = {
    $: "dollars",
    "€": "euros",
    "₪": "shekels",
    "£": "pounds",
  },
  HISS = /(?:S|Z|SH|ZH|CH|JH)$/,
  VOICELESS = /(?:P|T|K|F|TH)$/,
  plural = (line: string) =>
    `${line} ${HISS.test(line) ? "IH0 Z" : VOICELESS.test(line) ? "S" : "Z"}`,
  ENDS: readonly (readonly [string, (line: string) => string])[] = [
    ["'s", plural],
    ["es", plural],
    ["s", plural],
    ["ing", (line) => `${line} IH0 NG`],
    [
      "ed",
      (line) =>
        `${line} ${/[TD]$/.test(line) ? "IH0 D" : /(?:P|K|F|S|SH|CH|TH)$/.test(line) ? "T" : "D"}`,
    ],
    ["er", (line) => `${line} ER0`],
  ];

/** What is not a word yet: money, times, signs and names glued to numbers. */
const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/([$€₪£])\s?(\d[\d,.]*\d|\d)/g, (_, sign: string, n: string) => `${n} ${MONEY[sign]}`)
    .replace(/(\d)\s?([$€₪£])/g, (_, n: string, sign: string) => `${n} ${MONEY[sign]}`)
    .replace(/%/g, " percent")
    .replace(/&/g, " and ")
    .replace(/@/g, " at ")
    .replace(/\+/g, " plus ")
    .replace(/\bDr\b\.?/g, "doctor")
    .replace(/(\d+)(?:st|nd|rd|th)\b/g, (_, n: string) =>
      n.length > 12 ? digits(n) : order(Number(n)),
    )
    .replace(/(\d):00\b/g, "$1 o'clock")
    .replace(/(\d):(\d\d)\b/g, "$1 $2")
    // U.S.A. and U-S-A are initials.
    .replace(/\b[A-Z](?:[.-][A-Z])+\b\.?/g, (all) => all.replace(/[.-]/g, ""))
    // GPT-4, MP3, 5G, state-of-the-art, gmail.com
    .replace(/([A-Za-z])-?(?=\d)/g, "$1 ")
    .replace(/(\d)(?=[A-Za-z])/g, "$1 ")
    .replace(/([A-Za-z\d])[-/_](?=[A-Za-z\d])/g, "$1 ")
    .replace(/([A-Za-z\d])\.(?=[A-Za-z]{2})/g, "$1 dot ")
    .replace(/\d[\d,]*(?:\.\d+)?/g, (n) => {
      const clean = n.replace(/,$/, "");
      return ` ${number(clean)} ${n.slice(clean.length)}`;
    });

/** An English text as sounds. `dictionary` holds a word and its sounds on every line. */
export function english(text: string, dictionary: string) {
  const find = (word: string) => {
    const at = dictionary.indexOf(`\n${word} `),
      start = at + word.length + 2;
    if (at >= 0)
      return dictionary.slice(start, dictionary.indexOf("\n", start)).replace(/#.*/, "").trim();
  };
  const initials = (capitals: string) => {
    const said = [...capitals.toLowerCase()].map((l) => say(l === "a" ? "EY1" : find(l)!));
    return said.map((s, i) => (i < said.length - 1 ? s.replace("ˈ", "ˌ") : s)).join("");
  };
  const word = (written: string): string => {
    const w = written.toLowerCase(),
      known = find(w),
      [, capitals = "", many] = /^([A-Z]{1,5})('?s)?$/.exec(written) ?? [];
    if (capitals.length < 2 && Object.hasOwn(LITTLE, w)) return LITTLE[w] || say(known!, false);
    if (
      capitals &&
      !AS_WORD.has(capitals) &&
      (capitals.length < 4 || !find(capitals.toLowerCase()))
    )
      return initials(capitals) + (many ? "z" : "");
    if (known) return say(known);
    // Names are often words glued together: ChatGPT, OpenAI, Zipformer, Codex.
    const glued = written.split(/(?<=[a-z])(?=[A-Z])/);
    if (glued.length > 1) return glued.map(word).join(" ");
    for (const [end, add] of ENDS) {
      const stem = w.endsWith(end) ? w.slice(0, -end.length) : "",
        line = stem.length > 1 ? (find(stem) ?? find(`${stem}e`)) : undefined;
      if (line) return say(add(line));
    }
    const middle = w.length / 2,
      // Every try is a search in the whole dictionary, and nothing this long is a word.
      even = Array.from(w.length > 24 ? "" : w, (_, i) => i).sort(
        (a, b) => Math.abs(a - middle) - Math.abs(b - middle),
      );
    for (const i of even) {
      const one = i > 2 && w.length - i > 1 && find(w.slice(0, i)),
        two = one && find(w.slice(i));
      if (two) return say(one) + say(two).replace("ˈ", "ˌ");
    }
    return say(guess(w));
  };
  // A whole text in capitals is a style and not a row of initials.
  const calm = !/[a-z]/.test(text) && /[A-Z]{4}/.test(text) ? text.toLowerCase() : text;
  return (
    words(calm)
      .replace(/[A-Za-z]+(?:'[A-Za-z]+)*/g, word)
      .replace(/ +/g, " ")
      // "the" sounds different before a vowel.
      .replace(/ðə(?= [ˈˌ]?[aeiouæɑɐɔəɚɛɜɪʊʌ])/g, "ðɪ")
      .trim()
  );
}
