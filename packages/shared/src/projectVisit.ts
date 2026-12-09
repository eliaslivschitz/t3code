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

/** Whether a thread changed after the visit began; false when there is no baseline. */
export function changedSince(updatedAt: string, visitedAt: number): boolean {
  const updated = Date.parse(updatedAt);
  return Number.isFinite(visitedAt) && Number.isFinite(updated) && updated > visitedAt;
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

/** A return this soon after leaving (a hop into a thread and back) keeps the visit's baseline. */
export const PROJECT_VISIT_HOP_MS = 30 * 60_000;

/** A server stamp further ahead of the reader's clock is skew or a bad row, never what they saw. */
export const PROJECT_VISIT_SKEW_MS = 10 * 60_000;

interface ProjectVisitRecord {
  /** Newest server `updatedAt` the reader saw. */
  readonly seenAt: string | null;
  /** What the current visit compares against; undefined in records from older builds. */
  readonly baseline: string | null | undefined;
  /** Client clock when the reader last left or settled the page. */
  readonly leftAt: number | null;
}

const EMPTY_RECORD: ProjectVisitRecord = { seenAt: null, baseline: undefined, leftAt: null };

function validStamp(raw: unknown): string | null {
  return typeof raw === "string" && Number.isFinite(Date.parse(raw)) ? raw : null;
}

const aheadOf = (stamp: string, now: number) => Date.parse(stamp) > now + PROJECT_VISIT_SKEW_MS;

/** Stored stamps from the future, which older builds could write, read as none. */
function readRecord(storage: ProjectVisitStorage, key: string, now: number): ProjectVisitRecord {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return EMPTY_RECORD;
  }
  if (raw === null) return EMPTY_RECORD;
  const stamp = (value: unknown) => {
    const valid = validStamp(value);
    return valid !== null && aheadOf(valid, now) ? null : valid;
  };
  // Before the record held several values it was the bare stamp.
  if (validStamp(raw)) return { ...EMPTY_RECORD, seenAt: stamp(raw) };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_RECORD;
    const leftAt = "leftAt" in parsed ? parsed.leftAt : null;
    return {
      seenAt: "seenAt" in parsed ? stamp(parsed.seenAt) : null,
      baseline: "baseline" in parsed ? stamp(parsed.baseline) : undefined,
      leftAt: typeof leftAt === "number" && Number.isFinite(leftAt) ? leftAt : null,
    };
  } catch {
    return EMPTY_RECORD;
  }
}

function writeRecord(storage: ProjectVisitStorage, key: string, record: ProjectVisitRecord) {
  try {
    storage.setItem(key, JSON.stringify(record));
  } catch {
    // Keep the previous record when this one cannot be stored.
  }
}

/**
 * The baseline "since your last visit" compares against. A return within
 * {@link PROJECT_VISIT_HOP_MS} of leaving keeps the baseline stored with the visit, so a hop
 * into a thread, a reload or a killed app does not empty the strip; any other start rebases on
 * the stamp the last visit stored, which is null on a first visit.
 */
export function beginProjectVisit(
  persistent: ProjectVisitStorage,
  projectKey: string,
  now: number,
): string | null {
  const key = PERSIST_PREFIX + projectKey;
  const record = readRecord(persistent, key, now);
  const hop =
    record.leftAt !== null && now >= record.leftAt && now - record.leftAt < PROJECT_VISIT_HOP_MS;
  if (hop && record.baseline !== undefined) return record.baseline;
  writeRecord(persistent, key, { ...record, baseline: record.seenAt });
  return record.seenAt;
}

/**
 * Store what the reader saw. Pass only a stamp from a settled live load; null records nothing.
 * The stored stamp never moves back, so a stale tab or an older load cannot undo a newer visit,
 * except past a stamp from the future, which would otherwise hide every later change.
 */
export function recordProjectVisit(
  persistent: ProjectVisitStorage,
  projectKey: string,
  seenAt: string | null,
  now: number,
): void {
  const stamp = validStamp(seenAt);
  if (!stamp || aheadOf(stamp, now)) return;
  const key = PERSIST_PREFIX + projectKey;
  const previous = readRecord(persistent, key, now);
  const kept =
    previous.seenAt !== null && Date.parse(previous.seenAt) > Date.parse(stamp)
      ? previous.seenAt
      : stamp;
  writeRecord(persistent, key, { seenAt: kept, baseline: previous.baseline, leftAt: now });
}

/**
 * Newest server `updatedAt` on screen, so the stamp follows the server's clock. Stamps more
 * than {@link PROJECT_VISIT_SKEW_MS} ahead of `receivedAt`, the client clock when the load
 * arrived, are skipped.
 */
export function newestSeenUpdatedAt(
  updatedAts: readonly string[],
  receivedAt: number,
): string | null {
  const limit = receivedAt + PROJECT_VISIT_SKEW_MS;
  let best: string | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const at of updatedAts) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms) || ms < bestMs || ms > limit) continue;
    best = at;
    bestMs = ms;
  }
  return best;
}
