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
