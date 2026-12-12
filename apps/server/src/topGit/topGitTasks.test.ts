// oxlint-disable effecttsgo/node-builtin-import -- test exercises Top Git task branches in temp repos.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { git } from "./git.ts";
import { TOP_GIT_HOST } from "./records.ts";
import {
  activityTopGit,
  checksTopGit,
  detailTopGit,
  diffTopGit,
  listTopGitPullRequests,
  runTopGitAction,
  submitTopGitReview,
} from "./topGitSurface.ts";
import {
  appendTopGitOutcome,
  createTopGitTask,
  mergeTopGitTask,
  recordTopGitVerdict,
} from "./topGitTasks.ts";

function makeTempTopGit(): { readonly root: string; readonly dispose: () => void } {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-topgit-tasks-"));
  return {
    root,
    dispose: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("topGitTasks branch engine", () => {
  it("isolates task branches, diffs, and commits with zero working-tree pollution", () => {
    const temp = makeTempTopGit();
    try {
      const settings = { path: temp.root, personalView: true };
      const first = createTopGitTask({
        root: temp.root,
        title: "Return to dock on Back",
        requestText: "Pressing Back from a conversation returns to the bottom dock.",
        projectLabel: "mobile-nav",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://thread-a#msg-1",
        sourceThreadId: "thread-a",
        sourceEventId: "evt-1",
        executingThreadIds: ["thread-a"],
        touchedPaths: ["apps/mobile/src/features/layout/AdaptiveWorkspaceLayout.tsx"],
        now: "2026-12-07T09:00:00Z",
      });
      // Idempotent retry returns the exact same task.
      const retry = createTopGitTask({
        root: temp.root,
        title: "Return to dock on Back",
        requestText: "Pressing Back from a conversation returns to the bottom dock.",
        projectLabel: "mobile-nav",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://thread-a#msg-1",
        sourceThreadId: "thread-a",
        sourceEventId: "evt-1",
        now: "2026-12-07T09:00:05Z",
      });
      assert.strictEqual(retry.task.id, first.task.id);
      assert.strictEqual(retry.headSha, first.headSha);

      // Second independent task touching the same file gets automatic overlap link.
      const second = createTopGitTask({
        root: temp.root,
        title: "Preserve draft on Back",
        requestText: "Unsent draft survives leaving a conversation.",
        projectLabel: "mobile-nav",
        kind: "product-decision",
        owner: "elias",
        sourceMessageLink: "t3-thread://thread-b#msg-1",
        sourceThreadId: "thread-b",
        sourceEventId: "evt-2",
        executingThreadIds: ["thread-b"],
        touchedPaths: ["apps/mobile/src/features/layout/AdaptiveWorkspaceLayout.tsx"],
        now: "2026-12-07T09:01:00Z",
      });
      assert.strictEqual(second.task.relatedTasks.length, 1);
      assert.strictEqual(second.task.relatedTasks[0]?.taskId, first.task.id);
      // Reciprocal overlap link is written onto the earlier task branch as well.
      const firstDetail = detailTopGit(settings, {
        host: TOP_GIT_HOST,
        repository: "mobile-nav",
        number: first.task.number,
      });
      assert.equal(firstDetail.body.includes(second.task.id), true);

      // Append an agent final summary to T-1.
      const updatedFirst = appendTopGitOutcome({
        root: temp.root,
        taskId: first.task.id,
        turnId: "turn-1",
        authorName: "Gemini 4 Neon",
        threadId: "thread-a",
        status: "done",
        summary: "Updated Back handler to return directly to the dock. Mobile unit tests pass.",
        sourceMessageLink: "t3-thread://thread-a#msg-2",
        testedSha: "1111111111111111111111111111111111111111",
        now: "2026-12-07T09:02:00Z",
      });

      // Working tree stays completely clean (plumbing writes only), and checking out a task branch
      // does not redirect defaultBaseRef away from master.
      assert.strictEqual(git(temp.root, ["status", "--porcelain"]).trim(), "");
      assert.strictEqual(
        detailTopGit(settings, {
          host: TOP_GIT_HOST,
          repository: "mobile-nav",
          number: first.task.number,
        }).baseBranch,
        first.task.baseBranch,
      );

      const listed = listTopGitPullRequests(settings, "open");
      assert.strictEqual(listed.entries.length, 2);
      const row1 = listed.entries.find((e) => e.number === first.task.number)!;
      const row2 = listed.entries.find((e) => e.number === second.task.number)!;
      assert.strictEqual(row1.repository, "mobile-nav");
      assert.strictEqual(row1.headBranch, first.task.branch);
      assert.strictEqual(row1.checksState, "pending");
      assert.strictEqual(row2.checksState, "pending");
      assert.strictEqual(row1.labels[0]?.name, "Technical");
      assert.strictEqual(row2.labels[0]?.name, "Product decision");

      const ref1 = { host: TOP_GIT_HOST, repository: "mobile-nav", number: first.task.number };
      const diff1 = diffTopGit(settings, ref1);
      assert.equal(diff1.patch.includes(`tasks/${first.task.id}/request.md`), true);
      assert.equal(diff1.patch.includes(`tasks/${first.task.id}/outcomes/turn-1.md`), true);
      assert.equal(diff1.patch.includes("task.json"), false);
      assert.equal(diff1.patch.includes(second.task.id), false);

      const activity1 = activityTopGit(settings, ref1);
      assert.strictEqual(activity1.commits.length, 2);
      assert.strictEqual(activity1.commits[0]?.authors?.[0]?.name, "Gemini 4 Neon");
      assert.equal(
        activity1.commits.some((c) => c.messageHeadline.includes(second.task.title)),
        false,
      );
      assert.strictEqual(detailTopGit(settings, ref1).headSha, updatedFirst.headSha);
    } finally {
      temp.dispose();
    }
  });

  it("enforces neutral verification, invalidates stale verdicts, preserves frozen merge diff, and gates owner approvals", () => {
    const temp = makeTempTopGit();
    try {
      const settings = { path: temp.root, personalView: true };
      const tech = createTopGitTask({
        root: temp.root,
        title: "Fix queue retry",
        requestText: "Retry transient intake failures with idempotency.",
        projectLabel: "t3code",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://exec-1#m1",
        sourceThreadId: "exec-1",
        executingThreadIds: ["exec-1"],
        now: "2026-12-07T09:10:00Z",
      });
      const afterOutcome = appendTopGitOutcome({
        root: temp.root,
        taskId: tech.task.id,
        turnId: "turn-1",
        authorName: "Neon",
        threadId: "exec-1",
        status: "done",
        summary: "Added retry loop and regression tests.",
        now: "2026-12-07T09:11:00Z",
      });

      // Executing thread and null verifier cannot verify or merge.
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: tech.task.id,
          reviewedHeadSha: afterOutcome.headSha,
          status: "success",
          verifierThreadId: null,
          verifierActor: "Anonymous",
          summary: "No id",
          now: "2026-12-07T09:11:30Z",
        }),
      );
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: tech.task.id,
          reviewedHeadSha: afterOutcome.headSha,
          status: "success",
          verifierThreadId: "exec-1",
          verifierActor: "Neon",
          summary: "Self check",
          now: "2026-12-07T09:12:00Z",
        }),
      );
      assert.throws(() =>
        mergeTopGitTask({
          root: temp.root,
          taskId: tech.task.id,
          expectedHeadSha: afterOutcome.headSha,
          callerThreadId: "exec-1",
          approver: "Neon",
          isOwner: false,
          now: "2026-12-07T09:12:00Z",
        }),
      );

      // Neutral verifier passes at headSha without mutating headSha.
      recordTopGitVerdict({
        root: temp.root,
        taskId: tech.task.id,
        reviewedHeadSha: afterOutcome.headSha,
        status: "success",
        verifierThreadId: "judge-grok",
        verifierActor: "Grok 4.7",
        summary: "Verified tests pass",
        now: "2026-12-07T09:13:00Z",
      });
      const techRef = { host: TOP_GIT_HOST, repository: "t3code", number: tech.task.number };
      assert.strictEqual(detailTopGit(settings, techRef).headSha, afterOutcome.headSha);
      assert.strictEqual(checksTopGit(settings, techRef).checks[0]?.status, "success");

      // A new commit on the branch invalidates the prior verdict automatically.
      const afterFollowup = appendTopGitOutcome({
        root: temp.root,
        taskId: tech.task.id,
        turnId: "turn-2",
        authorName: "Neon",
        threadId: "exec-1",
        status: "done",
        summary: "Handled edge case on empty queue.",
        now: "2026-12-07T09:14:00Z",
      });
      assert.strictEqual(checksTopGit(settings, techRef).checks[0]?.status, "pending");
      assert.throws(() =>
        mergeTopGitTask({
          root: temp.root,
          taskId: tech.task.id,
          expectedHeadSha: afterFollowup.headSha,
          callerThreadId: "judge-grok",
          approver: "Grok 4.7",
          isOwner: false,
          now: "2026-12-07T09:14:30Z",
        }),
      );

      // Neutral verifier re-verifies new headSha and merges with two-parent commit.
      recordTopGitVerdict({
        root: temp.root,
        taskId: tech.task.id,
        reviewedHeadSha: afterFollowup.headSha,
        status: "success",
        verifierThreadId: "judge-grok",
        verifierActor: "Grok 4.7",
        summary: "Verified updated revision",
        now: "2026-12-07T09:15:00Z",
      });
      const merged = mergeTopGitTask({
        root: temp.root,
        taskId: tech.task.id,
        expectedHeadSha: afterFollowup.headSha,
        callerThreadId: "judge-grok",
        approver: "Grok 4.7",
        isOwner: false,
        now: "2026-12-07T09:15:30Z",
      });
      assert.strictEqual(merged.task.state, "merged");
      const parents = git(temp.root, ["rev-list", "--parents", "-n", "1", merged.mergeSha])
        .trim()
        .split(" ");
      assert.strictEqual(parents.length, 3); // mergeSha + 2 parents

      // Frozen diff and commits remain readable after merge.
      const mergedDetail = detailTopGit(settings, techRef);
      assert.strictEqual(mergedDetail.state, "merged");
      assert.equal(diffTopGit(settings, techRef).patch.includes("outcomes/turn-2.md"), true);
      assert.strictEqual(activityTopGit(settings, techRef).commits.length, 3);

      // Product decision and Release PRs refuse neutral non-owner merges and allow owner merge.
      const release = createTopGitTask({
        root: temp.root,
        title: "Android Plus 36 candidate",
        requestText: "Release candidate bundling accepted technical fixes.",
        projectLabel: "t3code",
        kind: "release",
        owner: "elias",
        sourceMessageLink: "t3-thread://rel-1#m1",
        sourceThreadId: "rel-1",
        includedTaskIds: [tech.task.id],
        testedSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        now: "2026-12-07T09:16:00Z",
      });
      assert.throws(() =>
        mergeTopGitTask({
          root: temp.root,
          taskId: release.task.id,
          expectedHeadSha: release.headSha,
          callerThreadId: "judge-grok",
          approver: "Grok 4.7",
          isOwner: false,
          now: "2026-12-07T09:16:30Z",
        }),
      );
      const releaseRef = { host: TOP_GIT_HOST, repository: "t3code", number: release.task.number };
      // Task detail advertises review verdicts and allows owner approval with null callerThreadId.
      const releaseDetail = detailTopGit(settings, releaseRef);
      assert.deepStrictEqual(releaseDetail.capabilities.review.verdicts, [
        "comment",
        "approve",
        "request-changes",
      ]);
      const reviewedSummary = submitTopGitReview({
        settings,
        ref: releaseRef,
        verdict: "approve",
        body: "Owner verified release candidate",
        hasInlineComments: false,
        expectedHeadSha: release.headSha,
        callerThreadId: null,
        authorName: "elias",
        isOwner: true,
        now: "2026-12-07T09:16:45Z",
      });
      // Owner approval turns Release approval passing so Web/Mobile UI enables Merge before merge.
      assert.strictEqual(reviewedSummary.checksState, "passing");
      // Source thread with empty executingThreadIds cannot self-verify a technical task.
      const srcOnly = createTopGitTask({
        root: temp.root,
        title: "Source-only technical task",
        requestText: "Test neutrality of sourceThreadId.",
        projectLabel: "t3code",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://v1/src-only",
        sourceThreadId: "src-only",
        executingThreadIds: [],
        now: "2026-12-07T09:16:50Z",
      });
      // Opening an unrelated task never mutates existing open tasks or invalidates their verdicts.
      assert.strictEqual(detailTopGit(settings, releaseRef).headSha, release.headSha);
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: srcOnly.task.id,
          reviewedHeadSha: srcOnly.headSha,
          status: "success",
          verifierThreadId: "src-only",
          verifierActor: "Source",
          summary: "Self check",
          now: "2026-12-07T09:16:55Z",
        }),
      );
      const ownerMerged = runTopGitAction({
        settings,
        ref: releaseRef,
        action: "merge",
        expectedHeadSha: release.headSha,
        approver: "elias",
        callerThreadId: null,
        isOwner: true,
        now: "2026-12-07T09:17:00Z",
      });
      assert.strictEqual(ownerMerged.state, "merged");
    } finally {
      temp.dispose();
    }
  });

  it("scopes path overlaps per project, guards owner approvals, rejects non-owner null callers, and retries number collisions", () => {
    const temp = makeTempTopGit();
    try {
      const settings = { path: temp.root, personalView: true };
      const projA = createTopGitTask({
        root: temp.root,
        title: "Bump deps in project A",
        requestText: "Update package.json in project A.",
        projectLabel: "project-a",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://v1/t-a",
        sourceThreadId: "t-a",
        touchedPaths: ["package.json"],
        now: "2026-12-07T10:00:00Z",
      });
      const projB = createTopGitTask({
        root: temp.root,
        title: "Bump deps in project B",
        requestText: "Update package.json in project B.",
        projectLabel: "project-b",
        kind: "product-decision",
        owner: "elias",
        sourceMessageLink: "t3-thread://v1/t-b",
        sourceThreadId: "t-b",
        touchedPaths: ["package.json"],
        now: "2026-12-07T10:01:00Z",
      });
      // Different projects editing relative package.json do not produce false overlap links.
      assert.deepStrictEqual(projB.task.relatedTasks, []);

      // Non-owner WS session (callerThreadId: null, isOwner: false) cannot verify or merge technical task.
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: projA.task.id,
          reviewedHeadSha: projA.headSha,
          status: "success",
          verifierThreadId: null,
          verifierActor: "Paired Phone",
          isOwner: false,
          summary: "Approve",
          now: "2026-12-07T10:02:00Z",
        }),
      );

      // Non-owner cannot review or overwrite owner approval on product-decision.
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: projB.task.id,
          reviewedHeadSha: projB.headSha,
          status: "failure",
          verifierThreadId: "neutral-agent",
          verifierActor: "Agent",
          isOwner: false,
          summary: "Request changes",
          now: "2026-12-07T10:03:00Z",
        }),
      );
      const projBRef = { host: TOP_GIT_HOST, repository: "project-b", number: projB.task.number };
      const approved = submitTopGitReview({
        settings,
        ref: projBRef,
        verdict: "approve",
        body: "Owner approved",
        hasInlineComments: false,
        expectedHeadSha: projB.headSha,
        callerThreadId: null,
        authorName: "Owner",
        isOwner: true,
        now: "2026-12-07T10:04:00Z",
      });
      assert.strictEqual(approved.checksState, "passing");

      // Even on a technical task, a non-owner review cannot overwrite an existing owner verdict (success OR failure veto).
      recordTopGitVerdict({
        root: temp.root,
        taskId: projA.task.id,
        reviewedHeadSha: projA.headSha,
        status: "failure",
        verifierThreadId: null,
        verifierActor: "Owner",
        isOwner: true,
        summary: "Owner requested changes",
        now: "2026-12-07T10:04:15Z",
      });
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: projA.task.id,
          reviewedHeadSha: projA.headSha,
          status: "success",
          verifierThreadId: "neutral-agent",
          verifierActor: "Agent",
          isOwner: false,
          summary: "Try overwrite veto",
          now: "2026-12-07T10:04:20Z",
        }),
      );
      recordTopGitVerdict({
        root: temp.root,
        taskId: projA.task.id,
        reviewedHeadSha: projA.headSha,
        status: "success",
        verifierThreadId: null,
        verifierActor: "Owner",
        isOwner: true,
        summary: "Owner approved tech task",
        now: "2026-12-07T10:04:30Z",
      });
      assert.throws(() =>
        recordTopGitVerdict({
          root: temp.root,
          taskId: projA.task.id,
          reviewedHeadSha: projA.headSha,
          status: "failure",
          verifierThreadId: "neutral-agent",
          verifierActor: "Agent",
          isOwner: false,
          summary: "Try overwrite approval",
          now: "2026-12-07T10:04:45Z",
        }),
      );
      // Non-owner comment review cannot advance an owner-approved revision.
      assert.throws(() =>
        submitTopGitReview({
          settings,
          ref: projBRef,
          verdict: "comment",
          body: "Trying to stale owner approval",
          hasInlineComments: false,
          expectedHeadSha: projB.headSha,
          callerThreadId: "neutral-agent",
          authorName: "Agent",
          isOwner: false,
          now: "2026-12-07T10:04:50Z",
        }),
      );

      // Simulate a colliding branch ref at the next number so createTopGitTask must retry or avoid collision.
      const baseSha = git(temp.root, ["rev-parse", `refs/heads/${projA.task.baseBranch}`]).trim();
      git(temp.root, ["update-ref", "refs/heads/task/T-3", baseSha]);
      const retried = createTopGitTask({
        root: temp.root,
        title: "After ref collision",
        requestText: "Allocate cleanly past occupied ref.",
        projectLabel: "project-a",
        kind: "technical",
        owner: "elias",
        sourceMessageLink: "t3-thread://v1/t-c",
        sourceThreadId: "t-c",
        now: "2026-12-07T10:05:00Z",
      });
      assert.strictEqual(retried.task.number, 4);
      assert.strictEqual(retried.task.state, "open");
      assert.equal(retried.headSha.length >= 40, true);
    } finally {
      temp.dispose();
    }
  });
});
