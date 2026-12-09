import { expect, it } from "vite-plus/test";
import {
  groupVisibleThreads,
  guessThreadTopics,
  indexThreadTopics,
  isCoinedTopicName,
  MAX_COINED_TOPIC_LENGTH,
  MAX_PROJECT_TOPICS,
  NO_TOPIC_TOGGLES,
  orderTopicGroups,
  presentTopicBrowser,
  NO_EXTRA_TOPIC_ROWS,
  PROJECT_FOLD_AFTER_TOPICS,
  PROJECT_THREAD_ROW_BUDGET,
  PROJECT_THREAD_ROW_STEP,
  showMoreTopicRows,
  toggleTopicSection,
  type TopicExtraRows,
  type TopicSectionToggles,
} from "./projectThreadTopics.ts";
import type { ProjectThreadMark } from "./projectThreadLane.ts";

const grouped = (titles: Array<string | { title: string; topic: string }>) => {
  const rows = titles.map((row, index) =>
    typeof row === "string"
      ? { threadId: String(index), title: row }
      : { threadId: String(index), ...row },
  );
  return groupVisibleThreads(rows, indexThreadTopics(rows)).map(([topic, threads]) => [
    topic,
    threads.map((t) => t.title),
  ]);
};

it("keeps topics stable while filtering and paginating mixed historical and tagged threads", () => {
  const rows = [
    { threadId: "tag", title: "Client: installer", topic: "Android" },
    { threadId: "prefix", title: "[Android] layout" },
    { threadId: "he1", title: "תיקון חיפוש הודעות" },
    { threadId: "he2", title: "חיפוש מסמכים" },
    { threadId: "other", title: "One-off" },
  ];
  const topics = indexThreadTopics(rows);
  expect(
    groupVisibleThreads(rows, topics).map(([topic, threads]) => [
      topic,
      threads.map((t) => t.threadId),
    ]),
  ).toEqual([
    ["Android", ["tag", "prefix"]],
    ["חיפוש", ["he1", "he2"]],
    [null, ["other"]],
  ]);
  expect(groupVisibleThreads([rows[3]!], topics)[0]?.[0]).toBe("חיפוש");
});

it("orders topics by attention rank, then name, and keeps Other last", () => {
  const groups = orderTopicGroups(
    [
      [null, [{ rank: 0 }]],
      ["Zebra", [{ rank: 2 }]],
      ["Alpha", [{ rank: 0 }]],
      ["Middle", [{ rank: 1 }]],
    ],
    (rows) => rows[0]?.rank ?? 0,
  );
  expect(groups.map(([topic]) => topic)).toEqual(["Alpha", "Middle", "Zebra", null]);
  // Names sort the way the reader's language does: Swedish puts Ö after Z, German beside O.
  const threads = [listed("o", "Öl list", "2026-01-01"), listed("z", "Zebra list", "2026-01-01")];
  expect(browse(threads, { locale: "sv" }).order).toEqual(["Zebra", "Öl"]);
  expect(browse(threads, { locale: "de" }).order).toEqual(["Öl", "Zebra"]);
});

it("does not move a topic because a thread inside it updated", () => {
  const groups = orderTopicGroups([
    ["Beta", [{ updatedAt: "2026-01-01T00:00:00.000Z" }]],
    ["Alpha", [{ updatedAt: "2026-08-01T00:00:00.000Z" }]],
  ]);
  expect(groups.map(([topic]) => topic)).toEqual(["Alpha", "Beta"]);
});

it.each([
  {
    name: "never makes a topic from verbs and generic words, or from one thread",
    titles: ["Fix the build", "Fix flaky tests", "Add a review step", "Update installer"],
    groups: [[null, ["Fix the build", "Fix flaky tests", "Add a review step", "Update installer"]]],
  },
  {
    name: "names a topic by a commit scope, not its type",
    titles: ["feat(web): sidebar", "fix(web): focus ring", "chore: bump deps"],
    groups: [
      ["Web", ["feat(web): sidebar", "fix(web): focus ring"]],
      [null, ["chore: bump deps"]],
    ],
  },
  {
    name: "joins Hebrew prefixed words and English plurals to their stem",
    titles: ["בדיקת הדשבורד", "דשבורד לפרויקט", "Dashboards polish", "dashboard empty state"],
    groups: [
      ["דשבורד", ["בדיקת הדשבורד", "דשבורד לפרויקט"]],
      ["Dashboard", ["Dashboards polish", "dashboard empty state"]],
    ],
  },
  {
    name: "places a title that names an existing topic there first",
    titles: [
      { title: "Gemini Live voice", topic: "Voice" },
      "שיפור בדשבורד",
      { title: "Old layout", topic: "דשבורד" },
      "Voice latency on Android",
      "Android release notes",
    ],
    groups: [
      ["Voice", ["Gemini Live voice", "Voice latency on Android"]],
      ["דשבורד", ["שיפור בדשבורד", "Old layout"]],
      [null, ["Android release notes"]],
    ],
  },
  {
    name: "places a title that names two topics in the longer one",
    titles: [
      { title: "Gradle", topic: "Android" },
      { title: "Store listing", topic: "Android release" },
      "Android release checklist",
    ],
    groups: [
      ["Android", ["Gradle"]],
      ["Android release", ["Store listing", "Android release checklist"]],
    ],
  },
  {
    name: "matches a topic only on whole words",
    titles: [
      { title: "Schema", topic: "Data model" },
      { title: "Ranking", topic: "Search" },
      "Data modeling notes",
      "Researching options",
    ],
    groups: [
      ["Data model", ["Schema"]],
      ["Search", ["Ranking"]],
      [null, ["Data modeling notes", "Researching options"]],
    ],
  },
  {
    name: "keeps a Hebrew abbreviation whole and keys its ASCII spelling with it",
    titles: [
      { title: "Small screens", topic: "מיני" },
      "ג׳מיני Live",
      "ג'מיני voice",
      'דו"ח ינואר',
      "דו״ח פברואר",
    ],
    groups: [
      ["מיני", ["Small screens"]],
      ["ג׳מיני", ["ג׳מיני Live", "ג'מיני voice"]],
      ['דו"ח', ['דו"ח ינואר', "דו״ח פברואר"]],
    ],
  },
  {
    name: "places a title that spells a stored abbreviation either way in it",
    titles: [{ title: "Monthly", topic: 'דו"ח' }, "דו״ח מרץ"],
    groups: [['דו"ח', ["Monthly", "דו״ח מרץ"]]],
  },
  {
    name: "shows one topic however its threads spell it, as most of them do",
    titles: [
      { title: "One", topic: "frontend" },
      { title: "Two", topic: "Frontend" },
      { title: "Three", topic: " Frontend." },
    ],
    groups: [["Frontend", ["One", "Two", "Three"]]],
  },
])("$name", ({ titles, groups }) => {
  expect(grouped(titles)).toEqual(groups);
});

it("matches a topic named with symbols only where a title names it with them", () => {
  expect(
    grouped([
      { title: "Unity scripts", topic: "C#" },
      { title: "Native", topic: "C++" },
      { title: "Port", topic: ".NET" },
      "Option C for the layout",
      "USB-C charging",
      "C# records",
      "Build C++ module",
      "Upgrade to .NET 9",
      "Network status",
    ]),
  ).toEqual([
    ["C#", ["Unity scripts", "C# records"]],
    ["C++", ["Native", "Build C++ module"]],
    [".NET", ["Port", "Upgrade to .NET 9"]],
    [null, ["Option C for the layout", "USB-C charging", "Network status"]],
  ]);
});

it("coins a title prefix only when it reads as a topic name, keyed as topics are", () => {
  expect(
    grouped([
      "[<b>XSS</b>] one",
      "[<b>XSS</b>] two",
      "[דו״ח חודשי] ינואר",
      "[דו״ח חודשי] פברואר",
      "Billing.: totals",
      "Billing: refunds",
    ]),
  ).toEqual([
    ["XSS", ["[<b>XSS</b>] one", "[<b>XSS</b>] two"]],
    ["דו״ח חודשי", ["[דו״ח חודשי] ינואר", "[דו״ח חודשי] פברואר"]],
    ["Billing", ["Billing.: totals", "Billing: refunds"]],
  ]);
});

it("never coins a retired topic, leaving its slot to the next candidate", () => {
  const open = ["Billing totals", "Billing refunds", "Search ranking", "Search filters"].map(
    (title, index) => ({ threadId: String(index), title }),
  );
  const existing = Array.from({ length: MAX_PROJECT_TOPICS - 1 }, (_, n) => `Area${n}`);
  const guessed = guessThreadTopics(open, existing, new Set(["billing"]));
  expect([...guessed]).toEqual([
    ["2", "Search"],
    ["3", "Search"],
  ]);
});

it.each([
  ["חיפוש", true],
  ['דו"ח חודשי', true],
  ["ג׳מיני", true],
  ["צה״ל", true],
  ["מס'", true],
  ["תל־אביב", true],
  [".NET", true],
  ["C#", true],
  ["<b>XSS</b>", false],
  ["Four words is many", false],
  ["123", false],
  ["a".repeat(MAX_COINED_TOPIC_LENGTH + 1), false],
])("a coined topic name %j is %s", (name, valid) => {
  expect(isCoinedTopicName(name)).toBe(valid);
});

it("guesses no more topics than a project shows, largest first", () => {
  const titles = Array.from({ length: MAX_PROJECT_TOPICS + 3 }, (_, topic) =>
    Array.from({ length: topic < 3 ? 3 : 2 }, (_, n) => `Area${topic} part ${n}`),
  ).flat();
  const topics = grouped(titles).map(([topic]) => topic);
  expect(topics.filter((topic) => topic !== null)).toHaveLength(MAX_PROJECT_TOPICS);
  expect(topics.slice(0, 3)).toEqual(["Area0", "Area1", "Area2"]);
  expect(topics).toContain(null);
});

const listed = (
  threadId: string,
  title: string,
  updatedAt: string,
  archivedAt: string | null = null,
) => ({ threadId, title, updatedAt, archivedAt });

const rowsOf = (topic: string, count: number, updatedAt = "2026-01-01T00:00:00.000Z") =>
  Array.from({ length: count }, (_, at) => listed(`${topic}-${at}`, `${topic} ${at}`, updatedAt));

function browse(
  threads: ReturnType<typeof listed>[],
  options: {
    readonly marks?: Record<string, ProjectThreadMark>;
    readonly query?: string;
    readonly toggles?: TopicSectionToggles;
    readonly extraRows?: TopicExtraRows;
    readonly lastVisitedAt?: string;
    readonly locale?: string;
    readonly topicFocus?: string | null;
  } = {},
) {
  return presentTopicBrowser({
    threads,
    marks: options.marks,
    query: options.query ?? "",
    locale: options.locale ?? "en",
    lane: "all",
    topicIndex: new Map(threads.map((thread) => [thread.threadId, thread.title.split(" ")[0]!])),
    toggles: options.toggles ?? NO_TOPIC_TOGGLES,
    extraRows: options.extraRows ?? NO_EXTRA_TOPIC_ROWS,
    topicFocus: options.topicFocus,
    lastVisitedAt: options.lastVisitedAt,
  });
}

const limits = (model: ReturnType<typeof browse>) =>
  Object.fromEntries(model.sections.map((section) => [section.key, section.limit]));
const hidden = (model: ReturnType<typeof browse>) =>
  Object.fromEntries(model.sections.map((section) => [section.key, section.hidden]));
const painted = (model: ReturnType<typeof browse>) =>
  model.sections.reduce((sum, section) => sum + section.limit, 0);

it("caps a small project's rows and lets each topic show its own rest", () => {
  const one = browse(rowsOf("Batch", 50));
  expect(one.showNavigator).toBe(false);
  expect(one.sections[0]).toMatchObject({
    open: true,
    limit: PROJECT_THREAD_ROW_BUDGET,
    hidden: 10,
  });

  // Every topic opens with an even floor, and the rest of the budget goes to the leading one.
  const threads = [...rowsOf("Alpha", 30), ...rowsOf("Beta", 20), ...rowsOf("Gamma", 3)];
  const first = browse(threads);
  expect(limits(first)).toEqual({ Alpha: 30, Beta: 7, Gamma: 3 });
  expect(hidden(first)).toEqual({ Alpha: 0, Beta: 13, Gamma: 0 });
  expect(painted(first)).toBe(PROJECT_THREAD_ROW_BUDGET);
  // "Show more" on Beta feeds Beta, not the topic above it.
  const more = browse(threads, { extraRows: showMoreTopicRows(NO_EXTRA_TOPIC_ROWS, "Beta") });
  expect(limits(more)).toEqual({ Alpha: 30, Beta: 20, Gamma: 3 });
  expect(showMoreTopicRows({ Beta: 40 }, "Beta")).toEqual({ Beta: 40 + PROJECT_THREAD_ROW_STEP });
  // A topic named like an Object key is still just a topic.
  expect(showMoreTopicRows(NO_EXTRA_TOPIC_ROWS, "constructor")).toEqual({ constructor: 40 });
});

it("opens only the topics with unfinished or new threads in a large project", () => {
  const names = ["Alpha", "Beta", "Gamma", "Delta", "Echo", "Foxtrot", "Golf"];
  const threads = names.flatMap((name) => rowsOf(name, 20));
  const settled = Object.fromEntries(
    threads.map((thread) => [thread.threadId, { state: "settled" as const, note: null }]),
  );
  const quiet = browse(threads, { marks: settled });
  expect(quiet.sections.every((section) => !section.open && section.hidden === 0)).toBe(true);

  const visited = "2026-03-01T00:00:00.000Z";
  const updated = listed("Golf-new", "Golf new", "2026-04-01T00:00:00.000Z");
  const busy = browse([...threads, updated], {
    marks: {
      ...settled,
      "Beta-3": { state: "input", note: null },
      "Echo-0": { state: "working", note: null },
    },
    lastVisitedAt: visited,
  });
  expect(busy.sections.filter((section) => section.open).map((section) => section.key)).toEqual([
    "Beta",
    "Echo",
    "Golf",
  ]);
  expect(painted(busy)).toBeLessThanOrEqual(PROJECT_THREAD_ROW_BUDGET);
  expect(busy.sections.every((section) => !section.open || section.limit > 0)).toBe(true);

  // The reader opening a quiet topic gives it rows of its own.
  const alpha = browse(threads, {
    marks: settled,
    toggles: toggleTopicSection(NO_TOPIC_TOGGLES, null, "Alpha", true),
  });
  expect(limits(alpha).Alpha).toBe(20);

  // An idle open thread is unfinished work, so its topic opens too.
  const { "Delta-5": _idle, ...allButDelta } = settled;
  const idle = browse(threads, { marks: allButDelta });
  expect(idle.sections.filter((section) => section.open).map((section) => section.key)).toEqual([
    "Delta",
  ]);
});

it("keeps first paint inside the budget when every topic needs a look", () => {
  const names = ["A1", "B2", "C3", "D4", "E5", "F6", "G7", "H8", "I9"];
  const threads = names.flatMap((name) => rowsOf(name, 15));
  const marks = Object.fromEntries(
    names.map((name) => [`${name}-0`, { state: "working" as const, note: null }]),
  );
  const model = browse(threads, { marks });
  expect(model.sections.every((section) => section.open && section.limit > 0)).toBe(true);
  expect(painted(model)).toBe(PROJECT_THREAD_ROW_BUDGET);
});

it("folds past the topic count and opens a collapsed topic for a search hit", () => {
  const threads = Array.from({ length: PROJECT_FOLD_AFTER_TOPICS + 1 }, (_, index) =>
    listed(
      "topic-" + index,
      index === 3 ? "Zebra unique" : "Quiet " + index,
      "2026-01-0" + ((index % 9) + 1),
    ),
  );
  const index = new Map(threads.map((thread, position) => [thread.threadId, "Topic " + position]));
  const settled = Object.fromEntries(
    threads.map((thread) => [thread.threadId, { state: "settled" as const, note: null }]),
  );
  const view = (query: string, toggles: TopicSectionToggles) =>
    presentTopicBrowser({
      threads,
      marks: settled,
      query,
      locale: "en",
      lane: "all",
      topicIndex: index,
      toggles,
      extraRows: NO_EXTRA_TOPIC_ROWS,
      topicFocus: undefined,
    });
  const folded = view("", NO_TOPIC_TOGGLES);
  expect(folded.sections.every((section) => !section.open)).toBe(true);
  expect(folded.filterKey).toBeNull();
  const found = view("zebra", NO_TOPIC_TOGGLES);
  expect(found.sections).toHaveLength(1);
  expect(found.sections[0]).toMatchObject({ open: true, topic: "Topic 3" });
  // Closed while browsing, before the search: the match still shows.
  const closedEarlier = toggleTopicSection(NO_TOPIC_TOGGLES, null, "Topic 3", false);
  expect(view("zebra", closedEarlier).sections[0]).toMatchObject({ open: true, limit: 1 });
  // Closed under this same search: the reader's choice holds.
  const closedNow = toggleTopicSection(closedEarlier, found.filterKey, "Topic 3", false);
  expect(view("zebra", closedNow).sections[0]?.open).toBe(false);
  // A different search drops that choice again.
  const other = view("zebra u", closedNow);
  expect(other.sections[0]?.open).toBe(true);
  expect(found.filterKey).not.toBe(other.filterKey);
});

it("drops a selected topic that is no longer visible and orders attention before name", () => {
  const threads = [
    listed("needs", "Needs a look", "2026-01-01T00:00:00.000Z"),
    listed("quiet", "Quiet note", "2026-08-01T00:00:00.000Z"),
  ];
  const index = new Map<string, string>([
    ["needs", "Beta"],
    ["quiet", "Alpha"],
  ]);
  const marks = { needs: { state: "input" as const, note: null } };
  const first = presentTopicBrowser({
    threads,
    marks,
    query: "",
    locale: "en",
    lane: "all",
    topicIndex: index,
    toggles: NO_TOPIC_TOGGLES,
    extraRows: NO_EXTRA_TOPIC_ROWS,
    topicFocus: "Missing",
  });
  expect(first.focused).toBeUndefined();
  expect(first.navigation.map((item) => item.topic)).toEqual(["Beta", "Alpha"]);
  expect(first.sections[0]?.threads.map((thread) => thread.threadId)).toEqual(["needs"]);
  const held = presentTopicBrowser({
    threads: [
      listed("needs", "Needs a look", "2026-01-01T00:00:00.000Z"),
      listed("quiet", "Quiet note", "2026-09-01T00:00:00.000Z"),
    ],
    marks: undefined,
    query: "",
    locale: "en",
    lane: "all",
    topicIndex: index,
    toggles: NO_TOPIC_TOGGLES,
    extraRows: NO_EXTRA_TOPIC_ROWS,
    topicFocus: "Beta",
  });
  expect(held.focused).toBe("Beta");
  expect(held.navigation.map((item) => item.topic)).toEqual(["Alpha", "Beta"]);
});

it("opens a focused topic the reader closed while browsing, and holds a close made there", () => {
  const threads = [...rowsOf("Alpha", 3), ...rowsOf("Beta", 2)];
  const closed = toggleTopicSection(NO_TOPIC_TOGGLES, null, "Beta", false);
  const focused = browse(threads, { toggles: closed, topicFocus: "Beta" });
  expect(focused.sections).toMatchObject([{ key: "Beta", open: true, limit: 2 }]);
  const closedThere = toggleTopicSection(closed, focused.filterKey, "Beta", false);
  expect(browse(threads, { toggles: closedThere, topicFocus: "Beta" }).sections[0]?.open).toBe(
    false,
  );
  // Back to every topic, the choice made while browsing holds again.
  const all = browse(threads, { toggles: closedThere });
  expect(all.sections.map((section) => [section.key, section.open])).toEqual([
    ["Alpha", true],
    ["Beta", false],
  ]);
});
