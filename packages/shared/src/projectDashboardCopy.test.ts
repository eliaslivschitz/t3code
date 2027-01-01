import { ThreadTopic } from "@t3tools/contracts/threadTags";
import * as Schema from "effect/Schema";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";
import {
  fillLabel,
  projectCountLabels,
  projectDashboardLabels,
  THREAD_TOPIC_MAX_LENGTH,
  threadTopicInput,
} from "./projectDashboardCopy.ts";

it("accepts exactly the topic names the server's schema accepts", () => {
  const accepts = Schema.is(ThreadTopic);
  const longest = "a".repeat(THREAD_TOPIC_MAX_LENGTH);
  expect(accepts(longest)).toBe(true);
  expect(accepts(longest + "a")).toBe(false);
  expect(threadTopicInput(longest)).toBe(longest);
  expect(threadTopicInput(longest + "a")).toBeNull();
  expect(threadTopicInput("  Billing  ")).toBe("Billing");
  expect(threadTopicInput("   ")).toBeNull();
  expect(threadTopicInput("two\nlines")).toBeNull();
  expect(threadTopicInput("tab\there")).toBeNull();
  expect(threadTopicInput(42)).toBeNull();
  expect(threadTopicInput(null)).toBeNull();
});

it("counts in whole messages so each language can pluralize", () => {
  const counts = projectCountLabels(mSource);
  expect(counts.threads(1)).toBe("1 thread");
  expect(counts.threads(3)).toBe("3 threads");
  expect(counts.needsYou(1)).toBe("1 needs you");
  expect(counts.needsYou(2)).toBe("2 need you");
  expect(counts.standing(2)).toBe("2 in Operations");
  expect(counts.standingOn(1, "VPS")).toBe("1 in Operations on VPS");
  expect(counts.unread(1)).toBe("1 unread message");
  expect(counts.worktrees(1)).toBe("1 worktree");
  expect(counts.worktrees(2)).toBe("2 worktrees");
  expect(counts.tasksWaiting(1)).toBe("1 task waiting on you");
  expect(counts.tasksWaiting(3)).toBe("3 tasks waiting on you");
  expect(counts.watchdogsOn(1)).toBe("1 schedule active");
  expect(counts.watchdogsOn(2)).toBe("2 schedules active");
  expect(counts.openCount(4)).toBe("4 open");
});

it("isolates user text inside a filled accessible name", () => {
  const labels = projectDashboardLabels(mSource);
  expect(fillLabel(labels.renameTopicLabel, "{topic}", "חיפוש")).toBe(
    "Rename topic \u2068חיפוש\u2069",
  );
  expect(fillLabel("{a} and {a}", "{a}", "$&")).toBe("\u2068$&\u2069 and \u2068$&\u2069");
  expect(labels.topicNameInvalid).toBe(
    `Enter a topic name of up to ${THREAD_TOPIC_MAX_LENGTH} characters on one line.`,
  );
});
