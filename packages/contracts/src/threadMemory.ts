import * as Schema from "effect/Schema";

/** Each slot rides on the thread's shell to every client, so both bounds stay small. */
export const THREAD_MEMORY_MAX_CHARS = 4_000;
export const THREAD_MEMORY_MAX_SLOTS = 6;

/** Names a slot in a template, so it holds none of the characters that end one. */
export const ThreadMemoryName = Schema.String.check(
  Schema.isPattern(/^[^\s{}<>"](?:[^{}<>"\r\n]{0,38}[^\s{}<>"])?$/),
);

/** Named texts that a thread keeps between turns, whatever session each turn runs in. */
export const ThreadMemory = Schema.Record(
  ThreadMemoryName,
  Schema.String.check(Schema.isMaxLength(THREAD_MEMORY_MAX_CHARS)),
);
export type ThreadMemory = typeof ThreadMemory.Type;

/** The memory after writing some of its slots. */
export const mergeThreadMemory = (
  memory: ThreadMemory | undefined,
  written: ThreadMemory,
): ThreadMemory =>
  Object.fromEntries(
    Object.entries({ ...memory, ...written }).filter(([, text]) => text.trim() !== ""),
  );

/** The slots to write so that `memory` becomes `next`. */
export const threadMemoryChanges = (
  memory: ThreadMemory | undefined,
  next: ThreadMemory,
): ThreadMemory => ({
  ...Object.fromEntries(
    Object.keys(memory ?? {}).flatMap((name) => (name in next ? [] : [[name, ""]])),
  ),
  ...Object.fromEntries(Object.entries(next).filter(([name, text]) => memory?.[name] !== text)),
});
