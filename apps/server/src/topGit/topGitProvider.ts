import {
  PullRequestProviderError,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";

import { TOP_GIT_KIND } from "./records.ts";

const kind = SourceControlProviderKind.make(TOP_GIT_KIND);

const hosted = (operation: string) =>
  Effect.fail(
    new PullRequestProviderError({
      provider: kind,
      operation,
      reason: "failed",
      detail: "Top Git is not read through a hosted forge.",
    }),
  );

/** Registered so the kind exists. Pull request reads do not go through these methods. */
export const topGitPullRequestProvider: PullRequestProviderApi = {
  kind,
  servesHost: () => false,
  capabilities: {
    diff: true,
    comment: false,
    actions: ["merge", "close", "reopen"],
    mergeMethods: ["merge"],
    search: false,
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    mergeRequiresPassingChecks: true,
  },
  getViewer: () => hosted("getViewer"),
  listChangeRequests: () => hosted("listChangeRequests"),
  getChangeRequest: () => hosted("getChangeRequest"),
  getChangeRequestActivity: () => hosted("getChangeRequestActivity"),
  getViewerPermissions: () => hosted("getViewerPermissions"),
  getDiff: () => hosted("getDiff"),
  runAction: () => hosted("runAction"),
  comment: () => hosted("comment"),
  submitReview: () => hosted("submitReview"),
  listReviewerCandidates: () => hosted("listReviewerCandidates"),
  setReviewerRequest: () => hosted("setReviewerRequest"),
  replyToThread: () => hosted("replyToThread"),
  setReaction: () => hosted("setReaction"),
  setThreadResolution: () => hosted("setThreadResolution"),
};
