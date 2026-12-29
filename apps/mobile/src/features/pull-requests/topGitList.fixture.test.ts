import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_PR_LIST_CONTROLS,
  pullRequestListInput,
  pullRequestListRowsAreEqual,
  type EnvironmentPullRequestListEntry,
} from "./pullRequestList";

const failingEntry: EnvironmentPullRequestListEntry = {
  environmentId: EnvironmentId.make("env-1"),
  provider: SourceControlProviderKind.make("top-git"),
  host: "top-git.local",
  projectId: ProjectId.make("top-git"),
  projectTitle: "t3code",
  repository: "t3code",
  number: 7,
  title: "Update",
  author: { login: "elias", name: null, avatarUrl: null },
  headBranch: "master",
  baseBranch: "master",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 50,
  deletions: 0,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
  viewerReviewRequested: false,
  labels: [{ name: "Technical", color: "0e8a16" }],
  checksState: "failing",
  local: { kind: "top-git", repoId: "repo-1", updateId: "update-1" },
};

const pendingEntry: EnvironmentPullRequestListEntry = {
  ...failingEntry,
  number: 8,
  title: "Awaiting verification",
  projectTitle: "mobile-nav",
  repository: "mobile-nav",
  additions: 69,
  checksState: "pending",
  labels: [{ name: "Product decision", color: "fbca04" }],
  local: { kind: "top-git", repoId: "repo-1", updateId: "update-2" },
};

describe("top git mobile list", () => {
  it("distinguishes pending and failing Top Git rows with human repository labels", () => {
    expect(pullRequestListInput(DEFAULT_PR_LIST_CONTROLS, "", true).host).toBe("top-git.local");
    const rows = [failingEntry, pendingEntry].filter(
      (row) => row.host === "top-git.local" && row.url === undefined,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.repository).toBe("t3code");
    expect(rows[0]?.checksState).toBe("failing");
    expect(rows[1]?.repository).toBe("mobile-nav");
    expect(rows[1]?.checksState).toBe("pending");
    expect(pullRequestListRowsAreEqual(failingEntry, failingEntry)).toBe(true);
    expect(pullRequestListRowsAreEqual(failingEntry, pendingEntry)).toBe(false);
    expect(
      pullRequestListRowsAreEqual(failingEntry, { ...failingEntry, projectTitle: "other" }),
    ).toBe(false);
  });
});
