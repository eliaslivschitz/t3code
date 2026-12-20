import {
  beginProjectVisit,
  newestSeenUpdatedAt,
  recordProjectVisit,
} from "@t3tools/shared/projectVisit";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ProjectPulsePullRequest } from "@t3tools/project-dashboard-dom";

function liveProjectShells(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: string,
  projectId: string,
) {
  return shells.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === projectId &&
      !thread.deletedAt &&
      !thread.archivedAt,
  );
}

export function projectWorktreeCount(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: string,
  projectId: string,
  workspaceRoot: string,
): number {
  const paths = new Set<string>();
  for (const thread of liveProjectShells(shells, environmentId, projectId)) {
    if (thread.worktreePath && thread.worktreePath !== workspaceRoot)
      paths.add(thread.worktreePath);
  }
  return paths.size;
}

export function projectOpenPullRequests(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: string,
  projectId: string,
): ProjectPulsePullRequest[] {
  const seen = new Set<string>();
  const result: ProjectPulsePullRequest[] = [];
  for (const thread of liveProjectShells(shells, environmentId, projectId)) {
    for (const pr of thread.pullRequests) {
      const snapshot = pr.snapshot;
      if (snapshot !== null && snapshot.state !== "open") continue;
      const key = `${pr.host}/${pr.repository}#${pr.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({
        threadId: thread.id,
        number: pr.number,
        title: snapshot?.title ?? `#${pr.number}`,
        state: snapshot?.state ?? "open",
        checksState: snapshot?.checksState ?? null,
        reviewDecision: snapshot?.reviewDecision ?? null,
        isDraft: snapshot?.isDraft,
        url: pr.url,
      });
    }
  }
  return result;
}

export function readProjectVisitBaseline(projectKey: string): string | null {
  try {
    return beginProjectVisit(window.localStorage, projectKey, Date.now());
  } catch {
    return null;
  }
}

export function recordProjectVisitNow(projectKey: string, updatedAts: readonly string[]) {
  try {
    const now = Date.now();
    recordProjectVisit(window.localStorage, projectKey, newestSeenUpdatedAt(updatedAts, now), now);
  } catch {
    // Storage can be unavailable; the strip then just has no baseline next time.
  }
}
