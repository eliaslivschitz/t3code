import { showBottomGitFile } from "./git.ts";
import type {
  TopGitGateReason,
  TopGitGateResult,
  TopGitRequestRecord,
  TopGitUpdateRecord,
} from "./records.ts";

export type TopGitRequestEvaluation =
  | { readonly status: "excluded"; readonly reason: string }
  | { readonly status: "ready" }
  | { readonly status: "blocked"; readonly reason: TopGitGateReason };

export function topGitUpdateRequestIds(update: TopGitUpdateRecord): readonly string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of [...update.linkedRequestIds, ...update.requiredRequestIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Evaluates a single request against an update's tested Bottom Git commit.
 * Closed, merged, and ancestor state are ignored.
 */
export function evaluateTopGitRequest(input: {
  readonly bottomGitRoot: string;
  readonly update: TopGitUpdateRecord;
  readonly requestId: string;
}): TopGitRequestEvaluation {
  const exclusion = input.update.exclusions.find((item) => item.requestId === input.requestId);
  if (exclusion !== undefined) {
    if (exclusion.reason.trim().length === 0) {
      return { status: "blocked", reason: "empty-exclusion" };
    }
    return { status: "excluded", reason: exclusion.reason };
  }
  if (!input.update.requiredRequestIds.includes(input.requestId)) {
    return { status: "blocked", reason: "missing" };
  }
  const evidence = input.update.evidence.find((item) => item.requestId === input.requestId);
  if (evidence === undefined) {
    return { status: "blocked", reason: "unverified" };
  }
  if (evidence.sha !== input.update.testedSha) {
    return { status: "blocked", reason: "evidence-mismatch" };
  }
  if (evidence.result !== "pass") {
    return { status: "blocked", reason: "evidence-failed" };
  }
  if (evidence.contentCheck !== undefined) {
    const actual = showBottomGitFile(
      input.bottomGitRoot,
      input.update.testedSha,
      evidence.contentCheck.path,
    );
    if (actual !== evidence.contentCheck.content) {
      return { status: "blocked", reason: "content-mismatch" };
    }
  }
  return { status: "ready" };
}

/**
 * Every linked request is required with evidence stamped on `testedSha`, or excluded with a
 * reason. Closed, merged, and ancestor are ignored. Content is read from Bottom Git.
 */
export function evaluateTopGitUpdate(input: {
  readonly bottomGitRoot: string;
  readonly update: TopGitUpdateRecord;
  readonly requests: readonly TopGitRequestRecord[];
}): TopGitGateResult {
  // Request state is loaded so a caller can see it is present, and then unused.
  void input.requests;

  const requestIds = topGitUpdateRequestIds(input.update);
  if (requestIds.length === 0) {
    return { status: "blocked", requestId: input.update.id, reason: "missing" };
  }
  for (const requestId of requestIds) {
    const evaluation = evaluateTopGitRequest({
      bottomGitRoot: input.bottomGitRoot,
      update: input.update,
      requestId,
    });
    if (evaluation.status === "blocked") {
      return { status: "blocked", requestId, reason: evaluation.reason };
    }
  }
  return { status: "ready" };
}
