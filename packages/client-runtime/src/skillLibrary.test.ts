import { describe, expect, it } from "vite-plus/test";

import { groupSkillRows, isSkillDeletable, type SkillRow } from "./skillLibrary.ts";

const row = (name: string, path = `/home/me/.claude/skills/${name}/SKILL.md`): SkillRow => ({
  name,
  description: undefined,
  path,
  scope: "user",
  providers: [],
  deletable: isSkillDeletable({ name, path }),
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
});
