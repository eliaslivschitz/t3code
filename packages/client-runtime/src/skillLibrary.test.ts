import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  classifySkillOrigin,
  collectSkillRows,
  groupSkillRows,
  isSkillDeletable,
  linkedSkillRow,
  type SkillRow,
} from "./skillLibrary.ts";

const row = (name: string, path = `/home/me/.claude/skills/${name}/SKILL.md`): SkillRow => ({
  name,
  description: undefined,
  path,
  scope: "user",
  providers: [],
  deletable: isSkillDeletable({ name, path }),
  origin: classifySkillOrigin({ name, path, scope: "user" }, []),
});

describe("skill library", () => {
  it("groups namespaces and families of three or more, leaving the rest together", () => {
    const groups = groupSkillRows([
      row("better-motion"),
      row("better-layout"),
      row("better-ui"),
      row("marketing-skills:seo"),
      row("tdd"),
      row("pr-notes"),
    ]);
    expect(groups.map((group) => [group.label, group.skills.length])).toEqual([
      ["better", 3],
      ["marketing-skills", 1],
      ["", 2],
    ]);
  });

  it("only offers deletion for a skill in an owned skills folder", () => {
    expect(row("tdd").deletable).toBe(true);
    expect(row("a:b").deletable).toBe(false);
    expect(row("x", "/home/me/.claude/plugins/p/skills/x/SKILL.md").deletable).toBe(false);
    expect(row("x", String.raw`C:\Users\me\.claude\skills\x\SKILL.md`).deletable).toBe(true);
  });

  it("classifies central, project, agent, and local-only skills", () => {
    expect(row("tdd", "/home/me/.t3/skills/tdd/SKILL.md").origin).toBe("central");
    expect(row("tdd", "/home/me/.t3/skills-disabled/tdd/SKILL.md").origin).toBe("central");
    expect(row("a:b").origin).toBe("agent");
    expect(row("x", "/home/me/.claude/plugins/p/skills/x/SKILL.md").origin).toBe("agent");
    expect(
      classifySkillOrigin(
        { name: "repo-skill", path: "/repo/.claude/skills/repo-skill/SKILL.md", scope: "project" },
        [],
      ),
    ).toBe("project");
    expect(row("local-one").origin).toBe("local");
  });

  it("never offers to delete a skill that belongs to a project's repository", () => {
    const skill = (scope: string, path: string) => ({ name: scope, path, scope, enabled: true });
    const rows = collectSkillRows([
      {
        instanceId: ProviderInstanceId.make("codex"),
        skills: [
          skill("repo", "/repo/.agents/skills/repo/SKILL.md"),
          skill("user", "/home/me/.agents/skills/user/SKILL.md"),
        ],
      },
    ]);
    expect(rows.map(({ name, origin, deletable }) => [name, origin, deletable])).toEqual([
      ["repo", "project", false],
      ["user", "local", true],
    ]);
  });

  it("keeps a project's skill apart from a machine skill of the same name", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const skill = (scope: string, path: string) => ({ name: "deploy", path, scope, enabled: true });
    const machine = "/home/me/.agents/skills/deploy/SKILL.md";
    const project = "/repo/.agents/skills/deploy/SKILL.md";
    const rows = collectSkillRows([
      { instanceId, skills: [skill("user", machine)] },
      { instanceId, skills: [skill("project", project)] },
    ]);
    expect(rows.map(({ path, origin, deletable }) => [path, origin, deletable])).toEqual([
      [machine, "local", true],
      [project, "project", false],
    ]);
    expect(linkedSkillRow(rows, "deploy")?.path).toBe(project);
    expect(linkedSkillRow(rows, "other")).toBeUndefined();
  });

  it("lists one file once when agents disagree on whose it is", () => {
    const skill = (path: string, scope?: string) => ({
      name: "deploy",
      path,
      enabled: true,
      ...(scope === undefined ? {} : { scope }),
    });
    const listed = (...sources: ReadonlyArray<readonly [string, ReturnType<typeof skill>]>) =>
      collectSkillRows(
        sources.map(([id, entry]) => ({
          instanceId: ProviderInstanceId.make(id),
          skills: [entry],
        })),
      ).map(({ origin, deletable, providers }) => [origin, deletable, providers.length]);

    const project = "C:/Repo/.t3/skills/deploy/SKILL.md";
    const cased = String.raw`c:\repo\.t3\skills\deploy\SKILL.md`;
    expect(listed(["codex", skill(project, "project")], ["opencode", skill(cased)])).toEqual([
      ["project", false, 2],
    ]);
    expect(listed(["opencode", skill(cased)], ["codex", skill(project, "project")])).toEqual([
      ["project", false, 2],
    ]);
    // T3's own library stays its own, even for an agent running in the home folder.
    const central = "/home/me/.t3/skills/deploy/SKILL.md";
    expect(listed(["codex", skill(central, "project")], ["t3-library", skill(central)])).toEqual([
      ["central", true, 2],
    ]);
  });
});
