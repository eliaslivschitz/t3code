import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import {
  scheduledTaskBaseBranches,
  scheduledTaskCheckout,
  scheduledTaskWorktreeBaseRef,
} from "./scheduledTaskWorktree.ts";

const ref = (name: string, isDefault = false) => ({ name, isDefault });
const branch = (name: string, isRemote = false) => ({ name, isRemote });

it("keeps a picked base and otherwise uses the project's default branch", () => {
  expect(scheduledTaskWorktreeBaseRef(" release ", [ref("master", true)])).toBe("release");
  expect(scheduledTaskWorktreeBaseRef("feat\u00a0", [ref("main", true)])).toBe("feat\u00a0");
  expect(scheduledTaskWorktreeBaseRef("\u00a0", [ref("main", true)])).toBe("\u00a0");
  expect(scheduledTaskWorktreeBaseRef("", [ref("feature"), ref("master", true)])).toBe("master");
  expect(scheduledTaskWorktreeBaseRef(" ", [ref("origin/develop", true)])).toBe("origin/develop");
});

it("keeps the branch and folders a form does not show, while they fit", () => {
  const projectId = ProjectId.make("project");
  const kept = { branch: "nightly", repositories: [{ path: "api" }] };
  const saved = {
    projectId,
    workspaceStrategy: { type: "worktree" as const, baseRef: "main", ...kept },
  };
  const next = { type: "worktree" as const, baseRef: "release", startFromOrigin: true };

  expect(scheduledTaskCheckout(saved, projectId, next)).toEqual({ ...next, ...kept });
  expect(scheduledTaskCheckout(saved, "another", next)).toEqual(next);
  expect(scheduledTaskCheckout(saved, projectId, { type: "root" })).toEqual({ type: "root" });
  const elsewhere = { type: "existing_worktree" as const, worktreePath: "/b" };
  expect(
    scheduledTaskCheckout(
      { projectId, workspaceStrategy: { ...elsewhere, worktreePath: "/a", branch: "nightly" } },
      projectId,
      elsewhere,
    ),
  ).toEqual(elsewhere);
});

it("matches local base branches when the search has spaces", () => {
  const refs = [
    branch("feature-login"),
    branch("origin/feature-login", true),
    branch("feat\u00a0branch"),
    branch("main"),
  ];
  const names = (query: string) => scheduledTaskBaseBranches(refs, query).map((ref) => ref.name);

  expect(names(" feature login ")).toEqual(["feature-login"]);
  expect(names("feat\u00a0")).toEqual(["feat\u00a0branch"]);
  expect(names("  ")).toEqual(["feature-login", "feat\u00a0branch", "main"]);
});
