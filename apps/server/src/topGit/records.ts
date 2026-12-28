/** A task as Top Git stored it in `tasks/<id>/task.json`, with the fields the thread graph draws. */
export interface TopGitTaskRecord {
  readonly id: string;
  readonly number: number;
  /** The user's own wording. */
  readonly title: string;
  /** Shown when the user switches the graph to concise titles. */
  readonly conciseTitle?: string;
  readonly projectLabel: string;
  readonly kind: "technical" | "product-decision" | "release";
  readonly state: "open" | "closed" | "merged";
  readonly branch: string;
  readonly baseBranch: string;
  readonly sourceThreadId: string | null;
  readonly decisionId?: string;
  readonly executingThreadIds: readonly string[];
  readonly touchedPaths: readonly string[];
  readonly updatedAt: string;
}

type TopGitThreadEdgeKind = "related_to" | "split_from" | "feeds_spec" | "blocks" | "supersedes";

/** Explicit typed relationship between two T3 threads, persisted at `graph/edges/<id>.json`. */
export interface TopGitThreadEdgeRecord {
  readonly id: string;
  readonly sourceThreadId: string;
  readonly targetThreadId: string;
  readonly kind: TopGitThreadEdgeKind;
  readonly reason?: string;
  readonly decisionId?: string;
  readonly confidence?: number;
  readonly createdAt: string;
}
