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

export const ThreadTopic = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64 - THREAD_TOPIC_TAG_PREFIX.length),
  singleLine,
);
export type ThreadTopic = typeof ThreadTopic.Type;

export const threadTopicTag = (topic: string) => THREAD_TOPIC_TAG_PREFIX + topic;

export function threadTopicFromTags(tags: ReadonlyArray<string> | null | undefined): string | null {
  if (!tags) return null;
  for (let index = tags.length - 1; index >= 0; index--) {
    const tag = tags[index]!;
    if (!tag.startsWith(THREAD_TOPIC_TAG_PREFIX)) continue;
    const topic = tag.slice(THREAD_TOPIC_TAG_PREFIX.length).trim();
    if (topic) return topic;
  }
  return null;
}
