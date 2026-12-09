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

/** `format` is shared by every row a render labels; building one per row is the slow part. */
export function formatRelativeActivity(
  iso: string,
  now: number,
  format: Intl.RelativeTimeFormat,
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

/** A return this soon after leaving (a hop into a thread and back) keeps the visit's baseline. */
export const PROJECT_VISIT_HOP_MS = 30 * 60_000;

interface ProjectVisitRecord {
  /** Newest server `updatedAt` the reader saw. */
  readonly seenAt: string | null;
  /** Client clock when the reader last left or settled the page. */
  readonly leftAt: number | null;
}

function validStamp(raw: unknown): string | null {
  return typeof raw === "string" && Number.isFinite(Date.parse(raw)) ? raw : null;
}

function readRecord(storage: ProjectVisitStorage, key: string): ProjectVisitRecord {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return { seenAt: null, leftAt: null };
  }
  if (raw === null) return { seenAt: null, leftAt: null };
  // Before the record held both values it was the bare stamp.
  const bare = validStamp(raw);
  if (bare) return { seenAt: bare, leftAt: null };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return { seenAt: null, leftAt: null };
    const leftAt = "leftAt" in parsed ? parsed.leftAt : null;
    return {
      seenAt: "seenAt" in parsed ? validStamp(parsed.seenAt) : null,
      leftAt: typeof leftAt === "number" && Number.isFinite(leftAt) ? leftAt : null,
    };
  } catch {
    return { seenAt: null, leftAt: null };
  }
}

/**
 * The baseline "since your last visit" compares against. A return within
 * {@link PROJECT_VISIT_HOP_MS} of leaving keeps the baseline this session already chose, so a
 * hop into a thread does not empty the strip; any other start rebases on the stamp the last
 * visit stored, which is null on a first visit.
 */
export function beginProjectVisit(
  persistent: ProjectVisitStorage,
  session: ProjectVisitStorage,
  projectKey: string,
  now: number,
): string | null {
  const record = readRecord(persistent, PERSIST_PREFIX + projectKey);
  const sessionKey = SESSION_PREFIX + projectKey;
  const hop =
    record.leftAt !== null && now >= record.leftAt && now - record.leftAt < PROJECT_VISIT_HOP_MS;
  if (hop) {
    try {
      const raw = session.getItem(sessionKey);
      if (raw !== null) return validStamp(raw);
    } catch {
      // Without the session's baseline the stored stamp starts this visit.
    }
  }
  try {
    session.setItem(sessionKey, record.seenAt ?? "");
  } catch {
    // This call still returns the baseline when the session cannot remember it.
  }
  return record.seenAt;
}

/**
 * Store what the reader saw. Pass only a stamp from a settled live load; null records nothing.
 * The stored stamp never moves back, so a stale tab or an older load cannot undo a newer visit.
 */
export function recordProjectVisit(
  persistent: ProjectVisitStorage,
  projectKey: string,
  seenAt: string | null,
  now: number,
): void {
  const stamp = validStamp(seenAt);
  if (!stamp) return;
  const key = PERSIST_PREFIX + projectKey;
  const previous = readRecord(persistent, key).seenAt;
  const newest = previous !== null && Date.parse(previous) > Date.parse(stamp) ? previous : stamp;
  try {
    persistent.setItem(key, JSON.stringify({ seenAt: newest, leftAt: now }));
  } catch {
    // Keep the previous record when this one cannot be stored.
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
