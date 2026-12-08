type Thread = {
  readonly threadId: string;
  readonly title: string;
  readonly topic?: string | null | undefined;
};

const commonWords = new Set(
  "the and for with from into this that what how why fix fixes add update new create implement improve support issue thread project review test tests של את על עם איך למה תיקון הוספת עדכון בדיקת עבור חדש חדשה".split(
    " ",
  ),
);

export function indexThreadTopics(threads: readonly Thread[]) {
  const topics = new Map<string, string>();
  const candidates = new Map<string, Set<string>>();
  const words = new Map<string, { label: string; count: number }>();
  for (const thread of threads) {
    const prefix = thread.title.match(
      /^\s*(?:\[([^\]]{1,48})\]|([^:–—]{1,48})(?::\s+|\s+[–—-]\s+))/u,
    );
    const explicit = thread.topic?.trim() || (prefix?.[1] ?? prefix?.[2])?.trim();
    if (explicit) {
      topics.set(thread.threadId, explicit);
      continue;
    }
    const keys = new Set<string>();
    for (const label of thread.title.match(/[\p{L}][\p{L}\p{M}\p{N}]{1,}/gu) ?? []) {
      const key = label.normalize("NFC").toLowerCase();
      if (commonWords.has(key) || keys.has(key)) continue;
      keys.add(key);
      const word = words.get(key);
      if (word) word.count++;
      else words.set(key, { label, count: 1 });
    }
    candidates.set(thread.threadId, keys);
  }
  for (const [id, keys] of candidates) {
    let highest = 1;
    for (const key of keys) {
      const word = words.get(key)!;
      if (word.count > highest) {
        topics.set(id, word.label);
        highest = word.count;
      }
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

export function orderTopicGroups<T extends { readonly updatedAt?: string }>(
  groups: ReadonlyArray<readonly [string | null, readonly T[]]>,
): Array<[string | null, readonly T[]]> {
  const named: Array<[string, readonly T[]]> = [];
  let other: readonly T[] | null = null;
  for (const [topic, threads] of groups) {
    if (topic === null) other = threads;
    else named.push([topic, threads]);
  }
  const latest = (threads: readonly T[]) =>
    threads.reduce((max, thread) => {
      const at = thread.updatedAt ?? "";
      return at > max ? at : max;
    }, "");
  named.sort((a, b) => latest(b[1]).localeCompare(latest(a[1])) || a[0].localeCompare(b[0]));
  return other ? [...named, [null, other]] : named;
}
