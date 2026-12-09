import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ProjectTopicsOrganizeResult, ThreadTopicSetInput } from "./projectTopics.ts";
import {
  cleanThreadTopic,
  sameThreadTopic,
  ThreadTopic,
  threadTagText,
  threadTopicFromTags,
  threadTopicKey,
  threadTopicTag,
  withThreadTopic,
} from "./threadTags.ts";

const decodeTopic = Schema.decodeUnknownSync(ThreadTopic);
const decodeOrganizeResult = Schema.decodeUnknownSync(ProjectTopicsOrganizeResult);
const decodeSetInput = Schema.decodeUnknownSync(ThreadTopicSetInput);
const organizeResultJson = Schema.toCodecJson(ProjectTopicsOrganizeResult);
const decodeOrganizeResultJson = Schema.decodeUnknownSync(organizeResultJson);
const encodeOrganizeResultJson = Schema.encodeUnknownSync(organizeResultJson);

it("a topic is one trimmed line that still fits in a tag", () => {
  expect(decodeTopic("  Android release ")).toBe("Android release");
  expect(decodeTopic("א".repeat(58))).toHaveLength(58);
  expect(() => decodeTopic("א".repeat(59))).toThrow();
  expect(() => decodeTopic("Two\nlines")).toThrow();
  expect(() => decodeTopic("   ")).toThrow();
  expect(threadTopicTag("Billing")).toBe("topic:Billing");
});

it("reads the last topic tag and ignores every other tag", () => {
  expect(threadTopicFromTags(["Android", "release"])).toBeNull();
  expect(threadTopicFromTags(["private", "topic:A", "topic: B "])).toBe("B");
  expect(threadTopicFromTags(["topic:A", "topic:  "])).toBe("A");
  // A tag `thread.tag.set` accepts can still name nothing once cleaned; an earlier one counts.
  expect(threadTopicFromTags(["topic:A", "topic:...", 'topic:"!?"'])).toBe("A");
  expect(threadTopicFromTags(["topic:…", "pinned"])).toBeNull();
  expect(threadTopicFromTags(undefined)).toBeNull();
  expect(["private", "topic:Billing"].map(threadTagText)).toEqual(["private", "Billing"]);
});

it("keys a topic name without its case, spacing, sentence punctuation, or Unicode form", () => {
  expect(new Set(["billing", " Billing. ", '"BILLING"', "Billing!"].map(threadTopicKey))).toEqual(
    new Set(["billing"]),
  );
  // Each pair differs in code points: a composed and a decomposed "é", Hebrew points in either order.
  expect(threadTopicKey("Café  Menu")).toBe(threadTopicKey("café menu"));
  expect(threadTopicKey("בָּנק")).toBe(threadTopicKey("בָּנק"));
  // Punctuation that is part of a name stays.
  expect(threadTopicKey("C#")).not.toBe(threadTopicKey("C"));
  expect(cleanThreadTopic(' "Android  release." ')).toBe("Android release");
});

it("keeps Hebrew abbreviation marks and strips only the quotes that wrap a name", () => {
  // A trailing apostrophe after a Hebrew letter stands in for a geresh.
  expect(cleanThreadTopic("מס'")).toBe("מס'");
  expect(cleanThreadTopic("מס'.")).toBe("מס'");
  expect(cleanThreadTopic('דו"ח חודשי')).toBe('דו"ח חודשי');
  expect(cleanThreadTopic("ג׳מיני")).toBe("ג׳מיני");
  expect(cleanThreadTopic("צה״ל")).toBe("צה״ל");
  // Quotes around a Hebrew name are still quotes.
  expect(cleanThreadTopic('"חיפוש"')).toBe("חיפוש");
  expect(cleanThreadTopic("«חיפוש»")).toBe("חיפוש");
  expect(cleanThreadTopic("Billing'")).toBe("Billing");
  expect(threadTopicKey("מס'")).not.toBe(threadTopicKey("מס"));
});

it("round-trips organize results and topic moves over the wire", () => {
  const result = {
    assigned: [{ threadId: "thread:1", topic: "חיפוש" }],
    by: "model",
    skipped: 0,
    remaining: 2,
  };
  expect(
    decodeOrganizeResultJson(JSON.parse(JSON.stringify(encodeOrganizeResultJson(result)))),
  ).toEqual(result);
  expect(() => decodeOrganizeResult({ ...result, by: "guess" })).toThrow();
  expect(decodeSetInput({ threadId: "thread:1", topic: null })).toEqual({
    threadId: "thread:1",
    topic: null,
  });
});

it("replaces every topic tag with one, last, and keeps the other tags in order", () => {
  const tags = ["topic:Old", "pinned", "topic:", "topic: Web ", "later"];
  expect(withThreadTopic(tags, "Frontend")).toEqual(["pinned", "later", "topic:Frontend"]);
  expect(withThreadTopic(tags, null)).toEqual(["pinned", "later"]);
  expect(withThreadTopic([], "Web")).toEqual(["topic:Web"]);
});

it("compares topics by key, and no topic only with no topic", () => {
  expect(sameThreadTopic(" web.", "Web")).toBe(true);
  expect(sameThreadTopic("Édition", "e\u0301dition")).toBe(true);
  expect(sameThreadTopic("Web", "Mobile")).toBe(false);
  expect(sameThreadTopic(null, null)).toBe(true);
  expect(sameThreadTopic(null, "Web")).toBe(false);
  expect(sameThreadTopic("Web", null)).toBe(false);
  // Names that clean to nothing share an empty key, which is no topic at all.
  expect(sameThreadTopic("...", "!?")).toBe(false);
  expect(sameThreadTopic("...", "...")).toBe(false);
});
