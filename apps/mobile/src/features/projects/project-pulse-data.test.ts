import { expect, it } from "vite-plus/test";

import {
  formatProjectHeaderSubtitle,
  openProjectPullRequests,
  projectWorktreeCount,
} from "./project-pulse-data";

const link = (number: number, state: "open" | "merged" | null) => ({
  host: "github.com",
  repository: "t3/code",
  number,
  url: `https://github.com/t3/code/pull/${number}`,
  snapshot: state && { state, title: `PR ${number}`, isDraft: false },
});

const shell = (
  id: string,
  overrides: {
    projectId?: string;
    worktreePath?: string | null;
    archivedAt?: string | null;
    pullRequests?: unknown[];
  },
) =>
  ({
    id,
    environmentId: "env",
    projectId: "project",
    archivedAt: null,
    deletedAt: null,
    worktreePath: null,
    pullRequests: [],
    ...overrides,
  }) as never;

it("lists each open pull request once and ignores archived, merged or other-project threads", () => {
  const shells = [
    shell("a", { pullRequests: [link(1, "open"), link(2, "merged"), link(3, null)] }),
    shell("b", { pullRequests: [link(1, "open")] }),
    shell("c", { archivedAt: "2026-01-01", pullRequests: [link(4, "open")] }),
    shell("d", { projectId: "other", pullRequests: [link(5, "open")] }),
  ];
  expect(openProjectPullRequests(shells, "env", "project").map((pr) => pr.number)).toEqual([1, 3]);
});

it("counts distinct worktrees other than the project folder", () => {
  const shells = [
    shell("a", { worktreePath: "/work/repo" }),
    shell("b", { worktreePath: "/work/wt-1" }),
    shell("c", { worktreePath: "/work/wt-1" }),
    shell("d", { worktreePath: "/work/wt-2", archivedAt: "2026-01-01" }),
    shell("e", { worktreePath: null }),
  ];
  expect(projectWorktreeCount(shells, "env", "project", "/work/repo")).toBe(1);
});

it("keeps the header subtitle to the parts that exist", () => {
  const labels = { worktrees: (count: number) => `${count} worktrees` };
  expect(
    formatProjectHeaderSubtitle({
      environmentLabel: "Legion7i",
      branch: "main",
      aheadCount: 2,
      behindCount: 0,
      worktreeCount: 3,
      labels,
    }),
  ).toBe("Legion7i · main ↑2 · 3 worktrees");
  expect(
    formatProjectHeaderSubtitle({
      environmentLabel: "Legion7i",
      branch: null,
      worktreeCount: 0,
      labels,
    }),
  ).toBe("Legion7i");
});
