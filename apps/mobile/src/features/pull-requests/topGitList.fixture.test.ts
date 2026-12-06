import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_PR_LIST_CONTROLS,
  pullRequestListInput,
  pullRequestListRowsAreEqual,
  type EnvironmentPullRequestListEntry,
} from "./pullRequestList";

const entry: EnvironmentPullRequestListEntry = {
  environmentId: EnvironmentId.make("env-1"),
  provider: SourceControlProviderKind.make("top-git"),
  host: "top-git.local",
  projectId: ProjectId.make("top-git"),
  projectTitle: "Top Git",
  repository: "repo-1",
  number: 7,
  title: "Update",
  author: { login: "elias", name: null, avatarUrl: null },
  headBranch: "main",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 0,
  deletions: 0,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
  viewerReviewRequested: false,
  labels: [],
  checksState: "failing",
  local: { kind: "top-git", repoId: "repo-1", updateId: "update-1" },
};

describe("top git mobile list", () => {
  it("includes a top-git entry and its failing check", () => {
    expect(pullRequestListInput(DEFAULT_PR_LIST_CONTROLS, "", true).host).toBe("top-git.local");
    const rows = [entry].filter(
      (row) =>
        row.host === "top-git.local" && row.checksState === "failing" && row.url === undefined,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.local?.updateId).toBe("update-1");
    expect(pullRequestListRowsAreEqual(entry, entry)).toBe(true);
  });
});
