export const TOP_GIT_KIND = "top-git";
/** Routing key for the user list. It is not a URL and not a forge host. */
export const TOP_GIT_HOST = "top-git.local";

export type TopGitRequestState = "open" | "closed" | "merged";

export interface TopGitContentCheck {
  readonly path: string;
  readonly content: string;
}

export interface TopGitEvidence {
  readonly requestId: string;
  readonly sha: string;
  readonly result: "pass" | "fail";
  readonly contentCheck?: TopGitContentCheck;
}

export interface TopGitExclusion {
  readonly requestId: string;
  readonly reason: string;
}

/** One request. Two requests may share one result id. There is no branch per request. */
export interface TopGitRequestRecord {
  readonly id: string;
  readonly title: string;
  readonly sourceMessageLink: string;
  readonly owner: string;
  readonly executingThreadIds: readonly string[];
  /** Ignored by the gate. Closed or merged is not proof. */
  readonly state: TopGitRequestState;
  readonly resultId: string;
}

export interface TopGitApproval {
  readonly approver: string;
  readonly approvedAt: string;
  /** Bottom Git SHA. Never the Top Git metadata commit. */
  readonly testedSha: string;
  readonly readyForReleasePlanner: true;
}

export type TopGitApprovalKind = "technical" | "product-decision" | "release";

export interface TopGitDiffCounts {
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

/** One update aggregates the linked requests. */
export interface TopGitUpdateRecord {
  readonly id: string;
  /** Display only. The key is `id`, not this number. */
  readonly number: number;
  readonly title: string;
  /** Optional concise distillation of the user's original wording. */
  readonly conciseTitle?: string;
  /** Human-readable project or topic label shown in PR rows. */
  readonly projectLabel?: string;
  readonly approvalKind?: TopGitApprovalKind;
  readonly linkedRequestIds: readonly string[];
  readonly requiredRequestIds: readonly string[];
  readonly exclusions: readonly TopGitExclusion[];
  /** Bottom Git commit the update claims. */
  readonly testedSha: string;
  /** Bottom Git checkout used for `git show`. Stored with the record, never taken from the client. */
  readonly bottomGitRoot: string;
  readonly evidence: readonly TopGitEvidence[];
  readonly state: "open" | "closed" | "merged";
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly diffStats?: TopGitDiffCounts;
  readonly approval?: TopGitApproval;
}

export type TopGitGateReason =
  | "missing"
  | "unverified"
  | "evidence-mismatch"
  | "evidence-failed"
  | "content-mismatch"
  | "empty-exclusion";

export type TopGitGateResult =
  | { readonly status: "ready" }
  | {
      readonly status: "blocked";
      readonly requestId: string;
      readonly reason: TopGitGateReason;
    };

export type TopGitOutcomeStatus = "done" | "partial" | "failed" | "blocked";

export interface TopGitRelatedTask {
  readonly taskId: string;
  readonly reason: string;
}

export interface TopGitTaskApproval {
  readonly approver: string;
  readonly approverThreadId: string | null;
  readonly approvedAt: string;
  readonly mergeSha?: string;
  readonly testedSha?: string;
}

export interface TopGitFrozenComparison {
  readonly baseSha: string;
  readonly headSha: string;
}

/** In-flight verification verdict stored outside the reviewed branch so checking never mutates HEAD. */
export interface TopGitTaskVerdict {
  readonly taskId: string;
  readonly reviewedHeadSha: string;
  readonly status: "pending" | "success" | "failure" | "action-required";
  readonly verifierThreadId: string | null;
  readonly verifierActor: string;
  readonly summary: string;
  readonly bottomGitRoot?: string;
  readonly bottomGitSha?: string;
  readonly recordedAt: string;
}

/** One task PR backed by a real Top Git branch (`task/<id>`) with human-language Markdown files. */
export interface TopGitTaskRecord {
  readonly id: string;
  readonly number: number;
  /** Preserved verbatim wording in the user's own language (default display). */
  readonly title: string;
  /** Optional concise intent summary shown when the user toggles Concise mode. */
  readonly conciseTitle?: string;
  readonly projectLabel: string;
  readonly kind: TopGitApprovalKind;
  readonly state: "open" | "closed" | "merged";
  readonly owner: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly sourceMessageLink: string;
  readonly sourceThreadId: string | null;
  readonly sourceEventId?: string;
  readonly decisionId?: string;
  readonly worktreePath?: string;
  readonly baseRef?: string;
  readonly executingThreadIds: readonly string[];
  readonly touchedPaths: readonly string[];
  readonly relatedTasks: readonly TopGitRelatedTask[];
  readonly bottomGitRoot?: string;
  readonly testedSha?: string;
  readonly includedTaskIds?: readonly string[];
  readonly excludedTaskReasons?: readonly { readonly taskId: string; readonly reason: string }[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly diffStats: TopGitDiffCounts;
  readonly approval?: TopGitTaskApproval;
  readonly frozenComparison?: TopGitFrozenComparison;
}

export type TopGitThreadEdgeKind =
  | "related_to"
  | "split_from"
  | "feeds_spec"
  | "blocks"
  | "supersedes";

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
