// @effect-diagnostics globalDate:off -- Visit stamps and relative labels use the viewer's wall clock. Tests pass a fixed instant.
import { projectThreadLane, type ProjectThreadMark } from "./projectThreadLane.ts";

const RELATIVE_UNITS = [
  ["year", 31_536_000_000],
  ["month", 2_592_000_000],
  ["week", 604_800_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
] as const;

export function formatRelativeActivity(
  iso: string,
  locale: string | undefined,
  now = Date.now(),
  format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
): string | null {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const delta = then - now;
  const abs = Math.abs(delta);
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size) return format.format(Math.round(delta / size), unit);
  }
  return format.format(0, "second");
}

type VisitThread = {
  readonly threadId: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly source?: "bb" | "t3" | undefined;
};

export interface SinceVisit<T> {
  readonly finished: readonly T[];
  readonly waiting: readonly T[];
  readonly fresh: readonly T[];
}

export function threadsSinceVisit<T extends VisitThread>(
  threads: readonly T[],
  marks: Readonly<Record<string, ProjectThreadMark>> | undefined,
  lastVisitedAt: string,
): SinceVisit<T> | null {
  const at = Date.parse(lastVisitedAt);
  if (!Number.isFinite(at)) return null;
  const finished: T[] = [];
  const waiting: T[] = [];
  const fresh: T[] = [];
  for (const thread of threads) {
    const updated = Date.parse(thread.updatedAt);
    if (!Number.isFinite(updated) || updated <= at) continue;
    const lane = projectThreadLane(thread, marks?.[thread.threadId]);
    if (lane === "done") finished.push(thread);
    else if (lane === "needsYou") waiting.push(thread);
    else fresh.push(thread);
  }
  if (!finished.length && !waiting.length && !fresh.length) return null;
  return { finished, waiting, fresh };
}

export interface ProjectVisitStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const PERSIST_PREFIX = "t3.projectVisit.";
const SESSION_PREFIX = "t3.projectVisit.session.";

function validStamp(raw: string | null): string | null {
  return raw !== null && Number.isFinite(Date.parse(raw)) ? raw : null;
}

function readStamp(storage: ProjectVisitStorage, key: string): string | null {
  try {
    return validStamp(storage.getItem(key));
  } catch {
    return null;
  }
}

/**
 * The comparison baseline for this app session. The first call reads the stamp
 * persisted on a previous leave; later calls keep that baseline even after a leave
 * writes a newer stamp, so a remount in the same session does not rebase the strip.
 */
export function beginProjectVisit(
  persistent: ProjectVisitStorage,
  session: ProjectVisitStorage,
  projectKey: string,
): string | null {
  const sessionKey = SESSION_PREFIX + projectKey;
  try {
    const raw = session.getItem(sessionKey);
    if (raw !== null) return validStamp(raw);
  } catch {
    // Session storage can be blocked; the durable stamp still starts this view.
  }
  const previous = readStamp(persistent, PERSIST_PREFIX + projectKey);
  try {
    session.setItem(sessionKey, previous ?? "");
  } catch {
    // This call still returns the baseline when the session cannot remember it.
  }
  return previous;
}

/** Persist the newest server time the reader actually saw. A failed load passes null. */
export function finishProjectVisit(
  persistent: ProjectVisitStorage,
  projectKey: string,
  seenAt: string | null,
): void {
  const stamp = validStamp(seenAt);
  if (!stamp) return;
  try {
    persistent.setItem(PERSIST_PREFIX + projectKey, stamp);
  } catch {
    // Keep the previous stamp when this leave cannot be stored.
  }
}

/** Newest server `updatedAt` on screen, so the stamp does not depend on the client clock. */
export function newestSeenUpdatedAt(updatedAts: readonly string[]): string | null {
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const at of updatedAts) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms) || ms < bestMs) continue;
    best = at;
    bestMs = ms;
  }
  return best;
}
