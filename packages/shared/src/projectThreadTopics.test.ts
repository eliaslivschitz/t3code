import { expect, it } from "vite-plus/test";
import { groupVisibleThreads, indexThreadTopics } from "./projectThreadTopics.ts";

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
