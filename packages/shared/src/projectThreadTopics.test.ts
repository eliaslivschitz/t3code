import { expect, it } from "vite-plus/test";
import {
  groupVisibleThreads,
  guessThreadTopics,
  indexThreadTopics,
  isCoinedTopicName,
  MAX_COINED_TOPIC_LENGTH,
  MAX_PROJECT_TOPICS,
  orderTopicGroups,
} from "./projectThreadTopics.ts";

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

it("puts the latest topic first and Other last", () => {
  const groups = orderTopicGroups([
    [null, [{ updatedAt: "2026-08-01T00:00:00.000Z" }]],
    ["Older", [{ updatedAt: "2026-01-01T00:00:00.000Z" }]],
    ["Newer", [{ updatedAt: "2026-07-01T00:00:00.000Z" }]],
  ]);
  expect(groups.map(([topic]) => topic)).toEqual(["Newer", "Older", null]);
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
