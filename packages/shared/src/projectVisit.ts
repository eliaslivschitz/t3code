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

function projectVisitKey(projectKey: string) {
  return `t3.projectVisit.${projectKey}`;
}

export function stampProjectVisit(
  storage: ProjectVisitStorage,
  projectKey: string,
  now = new Date().toISOString(),
): string | null {
  const key = projectVisitKey(projectKey);
  let previous: string | null = null;
  try {
    const raw = storage.getItem(key);
    if (typeof raw === "string" && Number.isFinite(Date.parse(raw))) previous = raw;
  } catch {
    previous = null;
  }
  try {
    storage.setItem(key, now);
  } catch {
    // Keep the last successful stamp when this visit cannot be stored.
  }
  return previous;
}
