import { cleanThreadTopic, threadTopicKey } from "@t3tools/contracts";
import {
  compareProjectThreads,
  projectThreadLane,
  topicAttentionRank,
  type ProjectThreadMark,
} from "./projectThreadLane.ts";

type Thread = {
  readonly threadId: string;
  readonly title: string;
  readonly topic?: string | null | undefined;
};

type ListedThread = Thread & {
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly source?: "bb" | "t3" | undefined;
};

/** Topics a project shows at most, counting the ones already stored. */
export const MAX_PROJECT_TOPICS = 9;

export const MAX_COINED_TOPIC_LENGTH = 32;

/**
 * A topic coined from titles or by a model: 1 to 3 plain words, short enough to read as a
 * section heading. Hebrew abbreviation marks count as part of a word: דו"ח, ג׳מיני, מס'.
 */
export const isCoinedTopicName = (name: string) =>
  name.length <= MAX_COINED_TOPIC_LENGTH &&
  name.split(" ").length <= 3 &&
  /\p{L}/u.test(name) &&
  /^\.?[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '"&+#./־׳״-]*$/u.test(name);

const stopwords = new Set(
  [
    // Verbs, statuses, and words every thread title shares.
    "the and for with from into onto this that these those what when where which while how why who whom not but are was were will can could should would have has had does did done make makes made get gets set use using used add adds added adding fix fixes fixed fixing update updates updated new create created creating implement implementation improve improved improvement support issue issues thread threads project projects review reviews test tests testing check checks run runs change changes remove removed delete refactor cleanup clean bug bugs feature features work working task tasks help need needs want please some more all any each other about after before again also just only then than there here your our its via per out off now still yet first last next one two try see look show let allow way ensure handle investigate debug plan continue start stop wip misc todo feat chore docs part step version without within like into back",
    // Hebrew function words and the same generic verbs.
    "של את על עם איך למה מה זה זו זאת גם רק כל לא כן יש אין אני אתה את הוא היא אנחנו הם הן או אם כי אבל עוד כבר אחרי לפני בין תוך דרך עבור בשביל אצל מול תיקון לתקן תקן תתקן הוספת להוסיף הוסף תוסיף עדכון לעדכן עדכן בדיקת בדיקה לבדוק בדוק תבדוק חדש חדשה חדשים יצירת ליצור צור שיפור לשפר תמיכה צריך צריכה אפשר רוצה בבקשה תעשה לעשות עשה תסדר לסדר סידור הרצת להריץ שאלה בעיה בעיות משהו דבר הכל הזה הזאת שלי שלך שלנו אותו אותה איזה כמה מתי איפה כאן פה שם עכשיו היום טרד טרדים פרויקט",
  ]
    .join(" ")
    .split(" "),
);

// Hebrew attaches these to the next word: "בדשבורד" is "דשבורד".
const hebrewPrefixes = "הבלומשכ";
const conventionalPrefix =
  /^(?:feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)(?:\(([^)]{1,32})\))?!?$/iu;

/** A geresh or gershayim between Hebrew letters, or the ' or " typed for one: ג׳מיני, דו"ח. */
const HEBREW_MARK = String.raw`(?<=\p{Script=Hebrew})['"׳״](?=\p{Script=Hebrew})(?=\p{L})`;
const hebrewMarks = new RegExp(HEBREW_MARK, "gu");

/** Keys a typed ' or " inside a Hebrew word as the mark it stands for, so דו"ח is דו״ח. */
const foldHebrewMarks = (text: string) =>
  text.replace(hebrewMarks, (mark) => (mark === "'" || mark === "׳" ? "׳" : "״"));

const keyOf = (word: string) => foldHebrewMarks(word.normalize("NFC").toLowerCase());
const topicNameKey = (name: string) => foldHebrewMarks(threadTopicKey(name));

function titlePrefix(title: string) {
  const match = title.match(/^\s*(?:\[([^\]]{1,48})\]|([^:–—]{1,48})(?::\s+|\s+[–—-]\s+))/u);
  const raw = (match?.[1] ?? match?.[2])?.trim();
  if (!raw || raw.split(/\s+/u).length > 3) return null;
  const conventional = raw.match(conventionalPrefix);
  const prefix = cleanThreadTopic(conventional ? (conventional[1] ?? "") : raw);
  return isCoinedTopicName(prefix) && !stopwords.has(keyOf(prefix)) ? prefix : null;
}

const tokenPattern = new RegExp(
  String.raw`\.?[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}]|${HEBREW_MARK})*[+#]*`,
  "gu",
);
const wordPattern = new RegExp(String.raw`\p{L}(?:[\p{L}\p{M}\p{N}]|${HEBREW_MARK})+`, "gu");

/** Every word, for matching a title against a topic's words; "C#", "C++" and ".NET" keep their marks. */
const tokens = (text: string) => text.match(tokenPattern) ?? [];

function words(title: string) {
  // Two-letter words count only as acronyms, such as "CI" or "UI".
  return (title.match(wordPattern) ?? []).filter(
    (word) => word.length > 2 || /^\p{Lu}+$/u.test(word),
  );
}

const display = (label: string) =>
  /^[a-z]/u.test(label) ? label[0]!.toLocaleUpperCase() + label.slice(1) : label;

/**
 * One entry per topic key, most threads first, named by the spelling most of its threads use
 * (the first seen on a tie). `topics` holds each thread's stored topic name.
 */
export function summarizeTopics(
  topics: Iterable<readonly [name: string, threads: number]>,
): ReadonlyArray<{ readonly key: string; readonly name: string; readonly threads: number }> {
  const byKey = new Map<string, { spellings: Map<string, number>; threads: number }>();
  for (const [raw, threads] of topics) {
    const name = cleanThreadTopic(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    const entry = byKey.get(key) ?? { spellings: new Map(), threads: 0 };
    entry.threads += threads;
    entry.spellings.set(name, (entry.spellings.get(name) ?? 0) + threads);
    byKey.set(key, entry);
  }
  return [...byKey]
    .map(([key, { spellings, threads }]) => ({
      key,
      name: [...spellings].reduce((a, b) => (b[1] > a[1] ? b : a))[0],
      threads,
    }))
    .sort((a, b) => b.threads - a.threads);
}

/**
 * Topics for threads that have none: an existing topic the title names (the longest when it
 * names several), else the word or `Prefix:` most of these titles share. Guessed topics need
 * several threads, and the total stays within {@link MAX_PROJECT_TOPICS}; the rest stay without
 * one. `existing` is ordered most used first; no topic keyed as one in `retired` is coined.
 */
export function guessThreadTopics(
  open: readonly Thread[],
  existing: readonly string[],
  retired: ReadonlySet<string> = new Set(),
) {
  const topics = new Map<string, string>();
  const known = new Map<string, string>();
  for (const name of existing) {
    const clean = cleanThreadTopic(name);
    if (clean && !known.has(topicNameKey(clean))) known.set(topicNameKey(clean), clean);
  }
  const retiredKeys = new Set([...retired].map(foldHebrewMarks));
  const vocabulary = new Set([
    ...[...known.keys()].flatMap((key) => tokens(key)),
    ...open.flatMap((thread) => tokens(thread.title).map(keyOf)),
  ]);
  const stem = (key: string) => {
    for (let strip = 1; strip <= 2; strip++) {
      if (key.length - strip < 3 || !hebrewPrefixes.includes(key[strip - 1]!)) break;
      if (vocabulary.has(key.slice(strip))) return key.slice(strip);
    }
    return key.length > 3 && key.endsWith("s") && vocabulary.has(key.slice(0, -1))
      ? key.slice(0, -1)
      : key;
  };
  // Longer topics first, so "Android release" wins over "Android" in a title naming both.
  const patterns = [...known]
    .map(([key, name]) => ({ name, words: tokens(key).map(stem) }))
    .filter((pattern) => pattern.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length);
  const namedTopic = (titleWords: readonly string[]) =>
    patterns.find(({ words }) =>
      titleWords.some((_, start) => words.every((word, at) => titleWords[start + at] === word)),
    )?.name;

  const candidates = new Map<string, { labels: Map<string, number>; threads: Set<string> }>();
  for (const thread of open) {
    const note = (key: string, label: string) => {
      const candidate = candidates.get(key) ?? { labels: new Map(), threads: new Set() };
      candidate.threads.add(thread.threadId);
      candidate.labels.set(label, (candidate.labels.get(label) ?? 0) + 1);
      candidates.set(key, candidate);
    };
    const prefix = titlePrefix(thread.title);
    if (prefix) note(topicNameKey(prefix), prefix);
    for (const word of words(thread.title)) {
      const whole = keyOf(word);
      const key = stem(whole);
      if (stopwords.has(key)) continue;
      // A stemmed word is named without its prefix or plural "s".
      note(key, key === whole ? word : whole.startsWith(key) ? word.slice(0, key.length) : key);
    }
    const named = namedTopic(tokens(thread.title).map((word) => stem(keyOf(word))));
    if (named !== undefined) topics.set(thread.threadId, named);
  }

  const unplaced = new Set(open.flatMap((t) => (topics.has(t.threadId) ? [] : [t.threadId])));
  const minimum = Math.max(2, Math.ceil(unplaced.size / 30));
  for (let budget = MAX_PROJECT_TOPICS - known.size; budget > 0; budget--) {
    let best: { key: string; count: number; size: number } | null = null;
    for (const [key, candidate] of candidates) {
      if (known.has(key) || retiredKeys.has(key)) continue;
      let count = 0;
      for (const id of candidate.threads) if (unplaced.has(id)) count++;
      // On a tie, a title prefix such as "[דו״ח חודשי]" beats a word inside it.
      const size = key.split(" ").length;
      if (
        !best ||
        count > best.count ||
        (count === best.count && (size > best.size || (size === best.size && key < best.key)))
      )
        best = { key, count, size };
    }
    if (!best || best.count < minimum) break;
    const candidate = candidates.get(best.key)!;
    const label = display([...candidate.labels].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
    known.set(best.key, label);
    for (const id of candidate.threads) {
      if (!unplaced.delete(id)) continue;
      topics.set(id, label);
    }
  }
  return topics;
}

/**
 * Each thread's topic: its stored topic, named as most threads spell it, else a guess from
 * {@link guessThreadTopics}.
 */
export function indexThreadTopics(threads: readonly Thread[]) {
  const stored = new Map<string, number>();
  for (const thread of threads) {
    if (thread.topic) stored.set(thread.topic, (stored.get(thread.topic) ?? 0) + 1);
  }
  const summary = summarizeTopics(stored);
  const names = new Map(summary.map((topic) => [topic.key, topic.name]));
  const topics = new Map<string, string>();
  const open: Thread[] = [];
  for (const thread of threads) {
    const name = thread.topic && names.get(threadTopicKey(thread.topic));
    if (name) topics.set(thread.threadId, name);
    else open.push(thread);
  }
  const guessed = guessThreadTopics(
    open,
    summary.map((topic) => topic.name),
  );
  for (const [threadId, topic] of guessed) topics.set(threadId, topic);
  return topics;
}

export function groupVisibleThreads<T extends Thread>(
  threads: readonly T[],
  topics: ReadonlyMap<string, string>,
) {
  const groups = new Map<string | null, T[]>();
  for (const thread of threads) {
    const topic = topics.get(thread.threadId) ?? null;
    const group = groups.get(topic);
    if (group) group.push(thread);
    else groups.set(topic, [thread]);
  }
  return [...groups];
}

export function orderTopicGroups<T>(
  groups: ReadonlyArray<readonly [string | null, readonly T[]]>,
  rank: (threads: readonly T[]) => number = () => 0,
  locale?: string,
): Array<[string | null, readonly T[]]> {
  const named: Array<[string, readonly T[]]> = [];
  let other: readonly T[] | null = null;
  for (const [topic, threads] of groups) {
    if (topic === null) other = threads;
    else named.push([topic, threads]);
  }
  named.sort((a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0], locale));
  return other ? [...named, [null, other]] : named;
}

/** Rows the open topics share on first paint. */
export const PROJECT_THREAD_ROW_BUDGET = 40;
/** Rows one "Show more" adds to its own topic. */
export const PROJECT_THREAD_ROW_STEP = 40;
/** Past either size a project opens only topics with unfinished or new threads. */
const PROJECT_FOLD_AFTER_THREADS = 60;
const PROJECT_FOLD_AFTER_TOPICS = 6;
/** Rows each open topic shows at most before the shared budget goes to the leading topics. */
const PROJECT_TOPIC_ROW_FLOOR = 5;

/** Rows each topic gained from its own "Show more", keyed like {@link TopicSectionView.key}. */
export type TopicExtraRows = Readonly<Record<string, number>>;

export const NO_EXTRA_TOPIC_ROWS: TopicExtraRows = {};

export function showMoreTopicRows(extra: TopicExtraRows, key: string): TopicExtraRows {
  const shown = Object.hasOwn(extra, key) ? extra[key]! : 0;
  return { ...extra, [key]: shown + PROJECT_THREAD_ROW_STEP };
}

/** Topics the reader opened or closed, keyed like {@link TopicSectionView.key}. */
export type TopicSectionToggles = Readonly<Record<string, boolean>>;

export const NO_TOPIC_TOGGLES: TopicSectionToggles = {};

export function toggleTopicSection(
  toggles: TopicSectionToggles,
  key: string,
  open: boolean,
): TopicSectionToggles {
  return { ...toggles, [key]: open };
}

/** Opens or closes every topic listed, as "Expand all" and "Collapse all" do. */
export function toggleAllTopicSections(
  sections: readonly { readonly key: string }[],
  open: boolean,
): TopicSectionToggles {
  return Object.fromEntries(sections.map((section) => [section.key, open]));
}

/**
 * Open topics share {@link PROJECT_THREAD_ROW_BUDGET}: each shows an even floor of at most
 * {@link PROJECT_TOPIC_ROW_FLOOR} rows, and the rest goes to the leading topics in order. A topic
 * the reader opened gets a budget of its own. "Show more" adds rows to its own topic only.
 */
function allocateTopicRows(
  sections: readonly {
    readonly key: string;
    readonly open: boolean;
    readonly opened: boolean;
    readonly rows: number;
  }[],
  extra: TopicExtraRows,
): number[] {
  const shared = sections.filter((section) => section.open && !section.opened);
  const floor = Math.max(
    1,
    Math.min(PROJECT_TOPIC_ROW_FLOOR, Math.floor(PROJECT_THREAD_ROW_BUDGET / (shared.length || 1))),
  );
  let remaining = PROJECT_THREAD_ROW_BUDGET;
  for (const section of shared) remaining -= Math.min(section.rows, floor);
  return sections.map(({ key, open, opened, rows }) => {
    if (!open) return 0;
    const more = Object.hasOwn(extra, key) ? Math.max(0, extra[key]!) : 0;
    if (opened) return Math.min(rows, PROJECT_THREAD_ROW_BUDGET + more);
    const base = Math.min(rows, floor);
    const granted = Math.min(rows - base, Math.max(0, remaining));
    remaining -= granted;
    return Math.min(rows, base + granted + more);
  });
}

function topicKeyOf(topic: string | null) {
  return topic ?? "";
}

export interface TopicSectionView<T> {
  readonly topic: string | null;
  readonly threads: readonly T[];
  readonly open: boolean;
  readonly limit: number;
  /** Rows of an open topic past its limit, which its own "Show more" reveals. */
  readonly hidden: number;
  readonly key: string;
}

export function presentTopicBrowser<T extends ListedThread>(input: {
  readonly threads: readonly T[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly locale: string;
  readonly topicIndex: ReadonlyMap<string, string>;
  readonly toggles: TopicSectionToggles;
  readonly extraRows: TopicExtraRows;
  /** The visit baseline; a topic with a thread updated since then counts as one to look at. */
  readonly lastVisitedAt?: string | null | undefined;
}): readonly TopicSectionView<T>[] {
  const { threads, marks, locale, topicIndex, toggles } = input;
  const ordered = orderTopicGroups(
    groupVisibleThreads(threads, topicIndex).map(
      ([topic, rows]) =>
        [topic, [...rows].sort((left, right) => compareProjectThreads(left, right, marks))] as [
          string | null,
          T[],
        ],
    ),
    (rows) => topicAttentionRank(rows, marks),
    locale,
  );
  const fold =
    threads.length > PROJECT_FOLD_AFTER_THREADS || ordered.length > PROJECT_FOLD_AFTER_TOPICS;
  const visitedAt = input.lastVisitedAt ? Date.parse(input.lastVisitedAt) : Number.NaN;
  const wantsLook = (rows: readonly T[]) =>
    rows.some((thread) => {
      const lane = projectThreadLane(thread, marks?.[thread.threadId]);
      return lane !== "done" || Date.parse(thread.updatedAt) > visitedAt;
    });
  const sections = ordered.map(([topic, rows]) => {
    const key = topicKeyOf(topic);
    const toggle = Object.hasOwn(toggles, key) ? toggles[key] : undefined;
    // A topic the reader opened gets rows of its own instead of a share of the budget.
    const open = toggle ?? !(fold && !wantsLook(rows));
    return { topic, threads: rows, key, open, opened: toggle === true };
  });
  const limits = allocateTopicRows(
    sections.map((section) => ({ ...section, rows: section.threads.length })),
    input.extraRows,
  );
  return sections.map((section, index) => {
    const limit = limits[index] ?? 0;
    return {
      topic: section.topic,
      threads: section.threads,
      open: section.open,
      limit,
      hidden: section.open ? section.threads.length - limit : 0,
      key: section.key,
    };
  });
}
