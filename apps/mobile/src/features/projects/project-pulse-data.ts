import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  ProjectPulsePullRequest,
  ProjectPulseTasksSummary,
  ProjectSinceVisitSummary,
} from "@t3tools/project-dashboard-dom";
import type { BeadsProjectStatus, BeadsProjectTasks } from "@t3tools/contracts/beads";

type ProjectShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "projectId" | "archivedAt" | "deletedAt" | "worktreePath" | "pullRequests"
>;

const inProject = (shell: ProjectShell, environmentId: string, projectId: string) =>
  String(shell.environmentId) === environmentId &&
  String(shell.projectId) === projectId &&
  shell.archivedAt === null &&
  shell.deletedAt === null;

/** The project's open pull requests, one per pull request however many threads link it. */
export function openProjectPullRequests(
  shells: ReadonlyArray<ProjectShell & { readonly id: string }>,
  environmentId: string,
  projectId: string,
): ProjectPulsePullRequest[] {
  const seen = new Map<string, ProjectPulsePullRequest>();
  for (const shell of shells) {
    if (!inProject(shell, environmentId, projectId)) continue;
    for (const link of shell.pullRequests) {
      const { snapshot } = link;
      if (snapshot !== null && snapshot.state !== "open") continue;
      const key = `${link.host}/${link.repository}#${link.number}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        threadId: String(shell.id),
        number: link.number,
        title: snapshot?.title ?? `#${link.number}`,
        state: snapshot?.state ?? "open",
        checksState: snapshot?.checksState ?? null,
        reviewDecision: snapshot?.reviewDecision ?? null,
        isDraft: snapshot?.isDraft ?? false,
        url: link.url,
      });
    }
  }
  return [...seen.values()];
}

/** Distinct checkouts other than the project's own folder that its live threads work in. */
export function projectWorktreeCount(
  shells: ReadonlyArray<ProjectShell>,
  environmentId: string,
  projectId: string,
  workspaceRoot: string | null,
) {
  const paths = new Set<string>();
  for (const shell of shells) {
    if (!inProject(shell, environmentId, projectId)) continue;
    if (shell.worktreePath !== null && shell.worktreePath !== workspaceRoot)
      paths.add(shell.worktreePath);
  }
  return paths.size;
}

export function projectTasksSummary(
  status: BeadsProjectStatus | null | undefined,
  tasks: BeadsProjectTasks | null | undefined,
): ProjectPulseTasksSummary | undefined {
  if (!status?.counts) return undefined;
  return {
    open: status.counts.ready + status.counts.inProgress,
    inProgress: status.counts.inProgress,
    waitingOwner:
      tasks?.tasks.filter((task) => task.waitingOwner && task.status !== "closed").length ?? 0,
  };
}

export function sinceVisitSummary(
  since: {
    readonly finished: readonly unknown[];
    readonly waiting: readonly unknown[];
    readonly fresh: readonly unknown[];
  } | null,
): ProjectSinceVisitSummary | null {
  return since
    ? {
        finished: since.finished.length,
        waiting: since.waiting.length,
        updated: since.fresh.length,
      }
    : null;
}

/** `Legion7i · main ↑2 · 3 worktrees`, leaving out whatever is not known or is zero. */
export function formatProjectHeaderSubtitle(input: {
  readonly environmentLabel: string;
  readonly branch: string | null;
  readonly aheadCount?: number | undefined;
  readonly behindCount?: number | undefined;
  readonly dirtyFileCount?: number | undefined;
  readonly worktreeCount: number;
  readonly labels: {
    readonly worktrees: (count: number) => string;
  };
}) {
  const sync = [
    input.aheadCount ? `↑${input.aheadCount}` : null,
    input.behindCount ? `↓${input.behindCount}` : null,
    input.dirtyFileCount ? `±${input.dirtyFileCount}` : null,
  ].filter(Boolean);
  const branch = input.branch ? [input.branch, ...sync].join(" ") : null;
  return (
    [
      input.environmentLabel || null,
      branch,
      input.worktreeCount > 0 ? input.labels.worktrees(input.worktreeCount) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null
  );
}
