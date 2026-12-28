import { gitRaw } from "./git.ts";
import type { TopGitTaskRecord } from "./records.ts";
import { readTopGitHead, readTopGitTaskBranches } from "./topGitRepository.ts";

/** Tasks recorded before Top Git was retired, still drawn in the thread graph. */
export function loadAllTopGitTasks(root: string): readonly TopGitTaskRecord[] {
  const head = readTopGitHead(root);
  const byId = new Map(head.mergedTasks.map((task) => [task.id, task]));
  for (const branch of readTopGitTaskBranches(root)) {
    const merged = byId.get(branch.task.id)?.state === "merged" && head.revisionSha.length > 0;
    if (
      merged &&
      gitRaw(root, ["merge-base", "--is-ancestor", branch.headSha, head.revisionSha]).status === 0
    ) {
      continue;
    }
    byId.set(branch.task.id, branch.task);
  }
  return [...byId.values()].toSorted((a, b) => a.number - b.number);
}

export function deriveConciseTopGitTitle(
  originalTitle: string,
  explicit?: string,
): string | undefined {
  const cleanedExplicit = explicit?.trim();
  const normalizedOriginal = originalTitle.trim().replace(/\s+/g, " ");
  if (cleanedExplicit !== undefined && cleanedExplicit.length > 0) {
    return cleanedExplicit;
  }
  if (normalizedOriginal.length === 0) {
    return undefined;
  }
  // Strip common conversational lead-ins in English and Hebrew without losing the core intent.
  const stripped = normalizedOriginal
    .replace(
      /^(?:please\s+|can you\s+|could you\s+|i want(?: to)?\s+|we need(?: to)?\s+|let's\s+|תוכל\s+|אפשר\s+|אני רוצה\s+|צריך\s+|בוא\s+|תעשה\s+|תבנה\s+)/i,
      "",
    )
    .trim();
  const candidate = stripped.length >= 6 ? stripped : normalizedOriginal;
  if (candidate.length <= 52) {
    return candidate !== normalizedOriginal ? candidate : undefined;
  }
  const firstClause = candidate.split(/[.!?;:\n]/)[0]?.trim() ?? candidate;
  const shortened =
    firstClause.length >= 10 && firstClause.length <= 56
      ? firstClause
      : `${candidate.slice(0, 52).trimEnd()}...`;
  return shortened !== normalizedOriginal ? shortened : undefined;
}
