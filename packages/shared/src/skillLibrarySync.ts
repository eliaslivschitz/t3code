// Pure planning and validation for syncing T3's single personal skill library across machines.
// Primary machines sync two-way with each other; secondary machines pull from the primaries.

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SkillLibraryEntry, SkillLibrarySyncRole } from "@t3tools/contracts/agentTools";

export interface SkillSyncMachine {
  readonly environmentId: EnvironmentId;
  readonly role: SkillLibrarySyncRole;
  readonly entries: ReadonlyArray<SkillLibraryEntry>;
  readonly canRead: boolean;
  readonly canWrite: boolean;
}

export interface SkillSyncTransfer {
  readonly fromEnvironmentId: EnvironmentId;
  readonly toEnvironmentId: EnvironmentId;
  readonly entry: SkillLibraryEntry;
  /** True when the destination already holds identical bytes and only needs a state move. */
  readonly stateOnly: boolean;
}

export const skillSyncKey = (name: string) => name.trim().toLowerCase();

/** Safe single folder name for a personal skill; rejects traversal, hidden dirs, and plugin namespaces. */
export function isValidPersonalSkillName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 128 &&
    !name.startsWith(".") &&
    !name.includes(":") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0") &&
    name !== "." &&
    name !== ".."
  );
}

/** Relative `/` path inside a skill folder; rejects traversal, absolute paths, and skipped folders. */
export function isValidSkillRelativePath(relativePath: string): boolean {
  if (relativePath.length === 0 || relativePath.startsWith("/") || relativePath.includes("\\")) {
    return false;
  }
  if (relativePath.includes("\0") || /^[a-zA-Z]:/.test(relativePath)) return false;
  const parts = relativePath.split("/");
  return parts.every(
    (part) =>
      part.length > 0 &&
      part !== "." &&
      part !== ".." &&
      part !== ".git" &&
      part !== "node_modules",
  );
}

function entryTime(entry: SkillLibraryEntry | undefined): number {
  if (entry === undefined) return -Infinity;
  const parsed = Date.parse(entry.updatedAt);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

/** True when `candidate` supersedes `current` for the same personal skill. */
export function isNewerSkillEntry(
  candidate: SkillLibraryEntry,
  current: SkillLibraryEntry | undefined,
): boolean {
  if (current === undefined) return true;
  if (candidate.digest === current.digest && candidate.state === current.state) return false;
  const candidateTime = entryTime(candidate);
  const currentTime = entryTime(current);
  if (candidateTime !== currentTime) return candidateTime > currentTime;
  // Deterministic tie-breaker when timestamps match so both primaries converge.
  if (candidate.state !== current.state) {
    const rank = { trash: 2, disabled: 1, active: 0 } as const;
    return rank[candidate.state] > rank[current.state];
  }
  return candidate.digest > current.digest;
}

/**
 * Computes the minimal set of transfers to converge:
 * - Every primary machine receives the winning entry from other readable primaries.
 * - Every secondary machine pulls the winning entry from readable primaries only.
 * Secondaries never originate transfers to primaries or other secondaries.
 */
export function planSkillLibrarySync(
  machines: ReadonlyArray<SkillSyncMachine>,
): ReadonlyArray<SkillSyncTransfer> {
  const sources = machines.filter((machine) => machine.role === "primary" && machine.canRead);
  if (sources.length === 0) return [];

  const winners = new Map<
    string,
    { readonly sourceId: EnvironmentId; readonly entry: SkillLibraryEntry }
  >();
  for (const source of sources) {
    for (const entry of source.entries) {
      if (!entry.syncable || !isValidPersonalSkillName(entry.name)) continue;
      const key = skillSyncKey(entry.name);
      const existing = winners.get(key);
      if (existing === undefined || isNewerSkillEntry(entry, existing.entry)) {
        winners.set(key, { sourceId: source.environmentId, entry });
      }
    }
  }

  const transfers: SkillSyncTransfer[] = [];
  for (const target of machines) {
    if (!target.canWrite) continue;
    // A lone primary has no peer to pull from unless another primary exists.
    if (target.role === "primary" && sources.length < 2) continue;

    const currentByKey = new Map<string, SkillLibraryEntry>();
    for (const entry of target.entries) currentByKey.set(skillSyncKey(entry.name), entry);

    for (const [key, winner] of winners) {
      if (winner.sourceId === target.environmentId) continue;
      const current = currentByKey.get(key);
      if (!isNewerSkillEntry(winner.entry, current)) continue;
      transfers.push({
        fromEnvironmentId: winner.sourceId,
        toEnvironmentId: target.environmentId,
        entry: winner.entry,
        stateOnly: current !== undefined && current.digest === winner.entry.digest,
      });
    }
  }
  return transfers;
}
