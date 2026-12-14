import type { SkillGroup } from "@t3tools/client-runtime/skill-library";

/** Groups with only the skills whose name or description contains every word of `query`. */
export function filterSkillGroups(
  groups: ReadonlyArray<SkillGroup>,
  query: string,
): ReadonlyArray<SkillGroup> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  return groups.flatMap((group) => {
    const skills = group.skills.filter((skill) => {
      const haystack = `${skill.name} ${skill.description ?? ""}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
    return skills.length === 0 ? [] : [{ ...group, skills }];
  });
}

/** The skill's instructions without the YAML block the name and description come from. */
export function stripFrontmatter(markdown: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return match === null ? markdown : markdown.slice(match[0].length).trimStart();
}

/** The folder a skill's `SKILL.md` sits in, which deleting the skill removes. */
export function skillFolder(skillPath: string): string {
  return skillPath.replace(/[/\\]SKILL\.md$/, "");
}
