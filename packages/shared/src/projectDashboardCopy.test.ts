import { ThreadTopic } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { mFallback } from "gt-i18n";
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
  const counts = projectCountLabels(mFallback);
  expect(counts.threads(1)).toBe("1 thread");
  expect(counts.threads(3)).toBe("3 threads");
  expect(counts.needsYou(1)).toBe("1 needs you");
  expect(counts.needsYou(2)).toBe("2 need you");
  expect(counts.unread(1)).toBe("1 unread message");
});

it("isolates user text inside a filled accessible name", () => {
  const labels = projectDashboardLabels(mFallback);
  expect(fillLabel(labels.renameTopicLabel, "{topic}", "חיפוש")).toBe(
    "Rename topic \u2068חיפוש\u2069",
  );
  expect(fillLabel("{a} and {a}", "{a}", "$&")).toBe("\u2068$&\u2069 and \u2068$&\u2069");
  expect(labels.topicNameInvalid).toBe(
    `Enter a topic name of up to ${THREAD_TOPIC_MAX_LENGTH} characters on one line.`,
  );
});
