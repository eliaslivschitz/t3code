import { providerSkillSearchText } from "@t3tools/client-runtime/providerSkills";
import {
  collectSkillRows,
  type SkillSource,
  groupSkillRows,
  type SkillRow,
} from "@t3tools/client-runtime/skill-library";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

/** What Skills opens on: the skill to search for, and the settings thread that names it. */
export interface LinkedSkill {
  readonly skill: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | undefined;
}

/**
 * Reads the Skills screen's params. They can come from a link: the web app names them `machine`
 * and `thread`, and a repeated one arrives as an array.
 */
export function readLinkedSkill(params: unknown): LinkedSkill | undefined {
  if (typeof params !== "object" || params === null) return undefined;
  const values = params as Readonly<Record<string, unknown>>;
  const text = (...keys: ReadonlyArray<string>) => {
    for (const key of keys) {
      const value = values[key];
      if (typeof value === "string" && value.trim().length > 0) return value.trim();
    }
    return undefined;
  };
  const skill = text("skill");
  return skill === undefined
    ? undefined
    : {
        skill,
        environmentId: text("environmentId", "machine") as EnvironmentId | undefined,
        threadId: text("threadId", "thread") as ThreadId | undefined,
      };
}

export type SkillListItem =
  | { readonly kind: "environment"; readonly key: string; readonly environmentId: EnvironmentId }
  | { readonly kind: "empty"; readonly key: string; readonly text: string }
  | {
      readonly kind: "error";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly text: string;
    }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly groupKey: string;
      readonly label: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "skill";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly row: SkillRow;
    };

export function skillGroupKey(environmentId: EnvironmentId, groupKey: string): string {
  return `${environmentId}\u0000${groupKey}`;
}

/** Whether a skill matches the search text by name or description. */
export function skillMatchesQuery(row: SkillRow, query: string): boolean {
  const needle = providerSkillSearchText(query.trim());
  if (needle.length === 0) return true;
  return (
    providerSkillSearchText(row.name).includes(needle) ||
    providerSkillSearchText(row.description).includes(needle)
  );
}

/**
 * One environment's skills as list items: collapsible group headers, each followed by its skills
 * while open. A search opens every group that has a match.
 */
export function buildSkillListItems(input: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<SkillSource>;
  readonly query: string;
  readonly expanded: ReadonlySet<string>;
  readonly otherLabel: string;
}): SkillListItem[] {
  const searching = input.query.trim().length > 0;
  const rows = collectSkillRows(input.providers).filter((row) =>
    skillMatchesQuery(row, input.query),
  );
  const groups = groupSkillRows(rows);
  const items: SkillListItem[] = [];
  for (const group of groups) {
    const stateKey = skillGroupKey(input.environmentId, group.key);
    // A lone group has nothing to choose between, so it starts open.
    const expanded = searching || groups.length === 1 || input.expanded.has(stateKey);
    items.push({
      kind: "group",
      key: `group:${stateKey}`,
      groupKey: stateKey,
      label: group.key === "" ? input.otherLabel : group.label,
      count: group.skills.length,
      expanded,
    });
    if (!expanded) continue;
    for (const row of group.skills) {
      items.push({
        kind: "skill",
        key: `skill:${input.environmentId}\u0000${row.path}`,
        environmentId: input.environmentId,
        row,
      });
    }
  }
  return items;
}

/** The folder a skill's `SKILL.md` lives in. */
export function skillFolder(path: string): string {
  return path.replace(/[/\\]SKILL\.md$/, "");
}
