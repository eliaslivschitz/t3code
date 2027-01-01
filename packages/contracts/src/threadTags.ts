import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const singleLine = Schema.makeFilter((value: string) =>
  /[\p{Cc}]/u.test(value) ? "A thread tag must be a single line of text." : true,
);

/** Tags match by exact spelling and case after trimming. */
export const ThreadTag = TrimmedNonEmptyString.check(Schema.isMaxLength(64), singleLine);
export type ThreadTag = typeof ThreadTag.Type;

/** Tags read back from storage or a peer. Lenient so a later tag rule never fails a whole thread. */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

/**
 * A thread's topic is the tag `topic:<name>`, so other tags (such as ones Settings hides)
 * never read as a topic. Writers keep one topic tag; when there are several, the last wins.
 */
export const THREAD_TOPIC_TAG_PREFIX = "topic:";

/** Marks threads started by holding New thread to dictate (feeds the quick-dictation Notifications tab). */
export const QUICK_DICTATION_SOURCE_TAG = "source:quick-dictation";

export const isQuickDictationThread = (tags: ReadonlyArray<string> | null | undefined): boolean =>
  tags?.includes(QUICK_DICTATION_SOURCE_TAG) === true;

/** Hides a thread from the Notifications tab only. The thread stays in the thread list. */
export const NOTIFICATION_DISMISSED_TAG = "notification:dismissed";

/** Collapses whitespace and trims a dictated request into a clean 1-2 line preview snippet. */
export function quickDictationRequestSnippet(text: string, maxLength = 140): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const sliced = normalized.slice(0, maxLength - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLength * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

export const ThreadTopic = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64 - THREAD_TOPIC_TAG_PREFIX.length),
  singleLine,
);
export type ThreadTopic = typeof ThreadTopic.Type;

export const threadTopicTag = (topic: string) => THREAD_TOPIC_TAG_PREFIX + topic;

const isThreadTopicTag = (tag: string) => tag.startsWith(THREAD_TOPIC_TAG_PREFIX);

/** `tags` with every topic tag replaced by one for `topic`, placed last, or by none when null. */
export const withThreadTopic = (tags: ReadonlyArray<string>, topic: string | null) => [
  ...tags.filter((tag) => !isThreadTopicTag(tag)),
  ...(topic === null ? [] : [threadTopicTag(topic)]),
];

/** A tag as text to show or match on: a topic tag reads as its name. */
export const threadTagText = (tag: string) =>
  isThreadTopicTag(tag) ? tag.slice(THREAD_TOPIC_TAG_PREFIX.length).trim() : tag;

/** A topic name as a person or model wrote it, without wrapping quotes, trailing sentence punctuation, or extra spaces. */
export const cleanThreadTopic = (name: string) => {
  const text = name.normalize("NFC").replace(/\s+/gu, " ").trim();
  const quoted = /^["'“”‘’«»]/u.test(text);
  return (
    text
      .replace(/^["'“”‘’«» ]+/u, "")
      // Unless the name opened with a quote, one right after a Hebrew letter is a geresh: מס'.
      .replace(/[\s"'“”‘’«».,;:!?…]+$/u, (run, at: number, whole: string) =>
        !quoted && /^["']/u.test(run) && /\p{Script=Hebrew}/u.test(whole[at - 1] ?? "")
          ? run[0]!
          : "",
      )
  );
};

/** Two names are one topic when their keys match: case, spacing, and Unicode form don't count. */
export const threadTopicKey = (name: string) => cleanThreadTopic(name).toLowerCase();

/** Whether two topics, either of which may be none, are one topic. A name with no key is no topic. */
export const sameThreadTopic = (a: string | null, b: string | null) => {
  if (a === null || b === null) return a === b;
  const key = threadTopicKey(a);
  return key !== "" && key === threadTopicKey(b);
};

/** The name of the last topic tag that still names something once cleaned, such as not `topic:...`. */
export function threadTopicFromTags(tags: ReadonlyArray<string> | null | undefined): string | null {
  if (!tags) return null;
  for (let index = tags.length - 1; index >= 0; index--) {
    const tag = tags[index]!;
    if (!tag.startsWith(THREAD_TOPIC_TAG_PREFIX)) continue;
    const topic = tag.slice(THREAD_TOPIC_TAG_PREFIX.length).trim();
    if (cleanThreadTopic(topic)) return topic;
  }
  return null;
}
