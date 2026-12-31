import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeProjectScopes } from "./homeProjectScopes.ts";
import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { EnvironmentProject } from "./models.ts";
import { projectStandingElsewhere } from "./projectBoard.ts";
import { projectDirectoryActivity } from "./threadInbox.ts";
import {
  buildProjectDirectoryRows,
  splitProjectDirectoryRows,
  visibleDirectoryRows,
  filterScopeForRow,
  isRowFiltered,
} from "./projectDirectory.ts";

const pc = EnvironmentId.make("pc");
const vps = EnvironmentId.make("vps");

const identity = (name: string) => ({
  canonicalKey: `github.com/me/${name}`,
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: `https://github.com/me/${name}.git`,
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "me",
  name,
  displayName: name,
});

function project(
  environmentId: EnvironmentId,
  id: string,
  name: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: name,
    workspaceRoot: `/work/${name}`,
    repositoryIdentity: identity(name),
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const settings = {
  sidebarProjectGroupingMode: "repository" as const,
  sidebarProjectGroupingOverrides: {},
};
const signals = (lastActiveAt: string, threadCount: number, activeCount = 0) => ({
  threadCount,
  activeCount,
  waitingCount: 0,
  standingCount: threadCount * 10,
  lastActiveAt,
});

describe("buildProjectDirectoryRows", () => {
  const projects = [
    project(pc, "a-pc", "alpha"),
    project(vps, "a-vps", "alpha", { workspaceRoot: "/remote/alpha" }),
    project(pc, "b-pc", "beta"),
    project(vps, "b-other", "beta", { repositoryIdentity: identity("beta-fork") }),
    project(vps, "gone", "gamma", { archivedAt: "2026-02-01T00:00:00.000Z" }),
  ];
  const activity = new Map([
    [
      scopedProjectKey(scopeProjectRef(pc, ProjectId.make("a-pc"))),
      signals("2026-12-01T00:00:00.000Z", 2),
    ],
    [
      scopedProjectKey(scopeProjectRef(vps, ProjectId.make("a-vps"))),
      signals("2026-12-20T00:00:00.000Z", 3, 1),
    ],
  ]);

  it("merges one repository across machines and sums its activity", () => {
    const rows = buildProjectDirectoryRows({ projects, settings, activity });
    const alpha = rows.find((row) => row.title === "alpha")!;
    expect(alpha.members).toHaveLength(2);
    expect([...alpha.environmentIds].toSorted()).toEqual(["pc", "vps"]);
    expect(alpha.threadCount).toBe(5);
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "repository",
    });
    const scope = filterScopeForRow(scopes, alpha);
    expect(scope?.key).toBe(alpha.key);
    expect(isRowFiltered(scope, vps, alpha)).toBe(true);
    const found = visibleDirectoryRows(rows, {
      query: "  CLOUD ",
      sort: "name",
      locale: "en",
      machineLabel: (id) => (id === vps ? "Cloud" : "Legion"),
    });
    expect(found.map((row) => row.title)).toEqual([
      alpha.title,
      rows.find((row) => row.representative.id === "b-other")!.title,
    ]);
    expect(alpha.activeCount).toBe(1);
    expect(alpha.standingCount).toBe(50);
    expect(alpha.lastActiveAt).toBe("2026-12-20T00:00:00.000Z");
  });

  it("counts another checkout's standing thread and names that checkout", () => {
    const standing = [
      {
        id: "watch",
        environmentId: vps,
        projectId: ProjectId.make("a-vps"),
        updatedAt: "2026-12-20T00:00:00.000Z",
        lineage: { relationshipToParent: null },
      },
    ] as never;
    const alpha = buildProjectDirectoryRows({
      projects,
      settings,
      preferredEnvironmentId: pc,
      activity: projectDirectoryActivity([], standing),
    }).find((row) => row.title === "alpha")!;
    expect(alpha.representative.id).toBe("a-pc");
    expect(alpha.standingCount).toBe(1);
    const elsewhere = (id: string, environmentId: EnvironmentId) =>
      projectStandingElsewhere(standing, alpha.members, environmentId, id).map(
        ({ checkout, count, path }) => [checkout.id, count, path],
      );
    expect(elsewhere("a-pc", pc)).toEqual([["a-vps", 1, null]]);
    expect(elsewhere("a-vps", vps)).toEqual([]);
  });

  it("does not merge different repositories that share a name, or archived projects", () => {
    const rows = buildProjectDirectoryRows({ projects, settings, activity });
    expect(rows.filter((row) => row.title.startsWith("beta"))).toHaveLength(2);
    expect(rows.some((row) => row.title === "gamma")).toBe(false);
  });

  it("keeps checkouts apart when grouping is separate", () => {
    const rows = buildProjectDirectoryRows({
      projects,
      settings: { ...settings, sidebarProjectGroupingMode: "separate" },
      activity,
    });
    expect(rows.filter((row) => row.title === "alpha")).toHaveLength(2);
  });

  it("splits by the newest member and leaves everything earlier when nothing is recent", () => {
    const rows = buildProjectDirectoryRows({ projects, settings, activity });
    const now = Date.parse("2026-12-24T00:00:00.000Z");
    expect(splitProjectDirectoryRows(rows, now).recent.map((row) => row.title)).toEqual(["alpha"]);
    const idle = splitProjectDirectoryRows(rows, Date.parse("2028-01-01T00:00:00.000Z"));
    expect(idle.recent).toEqual([]);
    expect(idle.earlier).toHaveLength(rows.length);
  });
});
