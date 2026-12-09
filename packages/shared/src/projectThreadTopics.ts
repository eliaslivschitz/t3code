import {
  compareProjectThreads,
  projectThreadLane,
  topicAttentionRank,
  type ProjectThreadLane,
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

const keyOf = (word: string) => word.normalize("NFC").toLocaleLowerCase();

function titlePrefix(title: string) {
  const match = title.match(/^\s*(?:\[([^\]]{1,48})\]|([^:–—]{1,48})(?::\s+|\s+[–—-]\s+))/u);
  const raw = (match?.[1] ?? match?.[2])?.trim();
  if (!raw || raw.split(/\s+/u).length > 3) return null;
  const conventional = raw.match(conventionalPrefix);
  if (conventional) return conventional[1]?.trim() || null;
  return stopwords.has(keyOf(raw)) ? null : raw;
}

function words(title: string) {
  // Two-letter words count only as acronyms, such as "CI" or "UI".
  return (title.match(/[\p{L}][\p{L}\p{M}\p{N}]+/gu) ?? []).filter(
    (word) => word.length > 2 || /^\p{Lu}+$/u.test(word),
  );
}

const display = (label: string) =>
  /^[a-z]/u.test(label) ? label[0]!.toLocaleUpperCase() + label.slice(1) : label;

/**
 * Each thread's topic: its stored topic, else an existing topic its title names, else the
 * word or `Prefix:` most untopicked titles share. Guessed topics need several threads, and
 * the total stays within {@link MAX_PROJECT_TOPICS}; the rest stay without a topic.
 */
export function indexThreadTopics(threads: readonly Thread[]) {
  const topics = new Map<string, string>();
  const existing = new Map<string, string>();
  for (const thread of threads) {
    const topic = thread.topic?.trim();
    if (!topic) continue;
    topics.set(thread.threadId, topic);
    if (!existing.has(keyOf(topic))) existing.set(keyOf(topic), topic);
  }
  const open = threads.filter((thread) => !topics.has(thread.threadId));
  const vocabulary = new Set([
    ...existing.keys(),
    ...open.flatMap((thread) => words(thread.title).map(keyOf)),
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

  const candidates = new Map<string, { labels: Map<string, number>; threads: Set<string> }>();
  for (const thread of open) {
    const keys = new Set<string>();
    const note = (key: string, label: string) => {
      keys.add(key);
      const candidate = candidates.get(key) ?? { labels: new Map(), threads: new Set() };
      candidate.threads.add(thread.threadId);
      candidate.labels.set(label, (candidate.labels.get(label) ?? 0) + 1);
      candidates.set(key, candidate);
    };
    const prefix = titlePrefix(thread.title);
    if (prefix) note(keyOf(prefix), prefix);
    for (const word of words(thread.title)) {
      const whole = keyOf(word);
      const key = stem(whole);
      if (stopwords.has(key)) continue;
      // A stemmed word is named without its prefix or plural "s".
      note(key, key === whole ? word : whole.startsWith(key) ? word.slice(0, key.length) : key);
    }
    const lowered = keyOf(thread.title);
    for (const [key, topic] of existing) {
      if (keys.has(key) || (key.includes(" ") && lowered.includes(key))) {
        topics.set(thread.threadId, topic);
        break;
      }
    }
  }

  const unplaced = new Set(open.flatMap((t) => (topics.has(t.threadId) ? [] : [t.threadId])));
  const minimum = Math.max(2, Math.ceil(unplaced.size / 30));
  for (let budget = MAX_PROJECT_TOPICS - existing.size; budget > 0; budget--) {
    let best: { key: string; count: number } | null = null;
    for (const [key, candidate] of candidates) {
      if (existing.has(key)) continue;
      let count = 0;
      for (const id of candidate.threads) if (unplaced.has(id)) count++;
      if (!best || count > best.count || (count === best.count && key < best.key))
        best = { key, count };
    }
    if (!best || best.count < minimum) break;
    const candidate = candidates.get(best.key)!;
    const label = display([...candidate.labels].reduce((a, b) => (b[1] > a[1] ? b : a))[0]);
    existing.set(best.key, label);
    for (const id of candidate.threads) {
      if (!unplaced.delete(id)) continue;
      topics.set(id, label);
    }
  }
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
): Array<[string | null, readonly T[]]> {
  const named: Array<[string, readonly T[]]> = [];
  let other: readonly T[] | null = null;
  for (const [topic, threads] of groups) {
    if (topic === null) other = threads;
    else named.push([topic, threads]);
  }
  named.sort((a, b) => rank(a[1]) - rank(b[1]) || a[0].localeCompare(b[0]));
  return other ? [...named, [null, other]] : named;
}

export const PROJECT_THREAD_ROW_BUDGET = 40;
export const PROJECT_THREAD_ROW_STEP = 40;
export const PROJECT_TOPIC_FOLD_AFTER = 10;

function topicSectionOpen(override: boolean | null, folded: boolean, filtering: boolean): boolean {
  return override ?? (!folded || filtering);
}

function allocateTopicRows(
  openLengths: readonly number[],
  budget: number,
): { readonly limits: number[]; readonly hidden: number } {
  let remaining = Math.max(0, budget);
  let hidden = 0;
  const limits = openLengths.map((length) => {
    const shown = Math.min(Math.max(0, length), remaining);
    remaining -= shown;
    hidden += Math.max(0, length) - shown;
    return shown;
  });
  return { limits, hidden };
}

function topicKeyOf(topic: string | null) {
  return topic ?? "";
}

export interface TopicSectionView<T> {
  readonly topic: string | null;
  readonly threads: readonly T[];
  readonly open: boolean;
  readonly limit: number;
  readonly key: string;
}

export interface TopicBrowserModel<T> {
  readonly laneCounts: Record<"all" | ProjectThreadLane, number>;
  readonly visibleLane: "all" | ProjectThreadLane;
  readonly order: readonly (string | null)[];
  readonly focused: string | null | undefined;
  readonly navigation: readonly { readonly topic: string | null; readonly count: number }[];
  readonly sections: readonly TopicSectionView<T>[];
  readonly hiddenRows: number;
  readonly showNavigator: boolean;
}

export function presentTopicBrowser<T extends ListedThread>(input: {
  readonly threads: readonly T[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly query: string;
  readonly locale: string;
  readonly lane: "all" | ProjectThreadLane;
  readonly topicIndex: ReadonlyMap<string, string>;
  readonly overrides: Readonly<Record<string, boolean>>;
  readonly rowBudget: number;
  readonly topicFocus: string | null | undefined;
}): TopicBrowserModel<T> {
  const { threads, marks, locale, topicIndex } = input;
  const laneCounts = { all: threads.length, needsYou: 0, working: 0, open: 0, done: 0 };
  for (const thread of threads) {
    laneCounts[projectThreadLane(thread, marks?.[thread.threadId])] += 1;
  }
  const visibleLane = input.lane !== "all" && laneCounts[input.lane] === 0 ? "all" : input.lane;
  const search = input.query.trim().toLocaleLowerCase(locale);
  const filtering = search !== "" || visibleLane !== "all";
  const sortRows = (rows: readonly T[]) =>
    [...rows].sort((left, right) => compareProjectThreads(left, right, marks));
  const rank = (rows: readonly T[]) => topicAttentionRank(rows, marks);
  const topicCount = groupVisibleThreads(threads, topicIndex).length;
  const filtered = threads.filter((thread) => {
    const threadLane = projectThreadLane(thread, marks?.[thread.threadId]);
    return (
      (visibleLane === "all" || threadLane === visibleLane) &&
      (!search || thread.title.toLocaleLowerCase(locale).includes(search))
    );
  });
  const ordered = orderTopicGroups(
    groupVisibleThreads(filtered, topicIndex).map(
      ([topic, rows]) => [topic, sortRows(rows)] as [string | null, T[]],
    ),
    rank,
  );
  const order = ordered.map(([topic]) => topic);
  const focused =
    input.topicFocus !== undefined && ordered.some(([topic]) => topic === input.topicFocus)
      ? input.topicFocus
      : undefined;
  const showingAll = focused === undefined;
  const visible = showingAll ? ordered : ordered.filter(([topic]) => topic === focused);
  const fold = showingAll && topicCount > PROJECT_TOPIC_FOLD_AFTER;
  const opened = visible.map(([topic, rows]) => ({
    topic,
    threads: rows,
    open: topicSectionOpen(
      Object.hasOwn(input.overrides, topicKeyOf(topic))
        ? input.overrides[topicKeyOf(topic)]!
        : null,
      fold,
      filtering,
    ),
  }));
  const allocated = allocateTopicRows(
    opened.map((section) => (section.open ? section.threads.length : 0)),
    input.rowBudget,
  );
  return {
    laneCounts,
    visibleLane,
    order,
    focused,
    navigation: ordered.map(([topic, rows]) => ({ topic, count: rows.length })),
    sections: opened.map((section, index) => ({
      topic: section.topic,
      threads: section.threads,
      open: section.open,
      limit: allocated.limits[index] ?? 0,
      key: topicKeyOf(section.topic),
    })),
    hiddenRows: allocated.hidden,
    showNavigator: ordered.length > 1,
  };
}
