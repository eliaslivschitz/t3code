import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSkill } from "@t3tools/contracts/server";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";

/** What a provider list or `skills.list` entry offers: enough to collect its skills. */
export type SkillSource = Pick<ServerProvider, "instanceId"> & {
  readonly skills: ReadonlyArray<ServerProviderSkill>;
};

/** Where a skill lives: T3's unified library, a project, an agent/plugin, or one machine's folder. */
export type SkillOriginKind = "central" | "project" | "agent" | "local";

/** One installed skill, once however many providers load it. */
export interface SkillRow {
  readonly name: string;
  readonly description: string | undefined;
  /** The skill's `SKILL.md`, as the providers report it. */
  readonly path: string;
  readonly scope: string | undefined;
  readonly providers: ReadonlyArray<ProviderInstanceId>;
  readonly deletable: boolean;
  readonly origin: SkillOriginKind;
}

export interface SkillGroup {
  /** Stable across renders; `""` is the catch-all group. */
  readonly key: string;
  readonly label: string;
  readonly skills: ReadonlyArray<SkillRow>;
}

const OTHER_KEY = "";
/** The entry `skills.list` adds for T3's own library, beside the providers'. */
const T3_LIBRARY = "t3-library" as ProviderInstanceId;
/** A family needs this many skills sharing a prefix before it earns a group of its own. */
const MIN_FAMILY_SIZE = 3;

export const isTrashedSkill = (path: string) => segments(path).at(-3) === "skills-trash";

const segments = (path: string) => path.split(/[/\\]/);

/** Classifies whether a skill belongs in T3's central library, a project, an agent, or one machine. */
export function classifySkillOrigin(
  skill: Pick<ServerProviderSkill, "name" | "path" | "scope">,
  providers: ReadonlyArray<ProviderInstanceId>,
): SkillOriginKind {
  const parts = segments(skill.path);
  const normalized = skill.path.replaceAll("\\", "/").toLowerCase();
  if (providers.includes(T3_LIBRARY)) return "central";
  const scope = skill.scope?.trim().toLowerCase();
  if (
    scope === "project" ||
    scope === "repo" ||
    scope === "repository" ||
    scope === "workspace" ||
    scope === "local"
  ) {
    return "project";
  }
  // After the scope: a repository can keep its own `.t3/skills`.
  if (
    normalized.includes("/.t3/skills/") ||
    normalized.includes("/.t3/skills-disabled/") ||
    normalized.includes("/.t3/skills-trash/")
  ) {
    return "central";
  }
  if (
    scope === "system" ||
    skill.name.includes(":") ||
    parts.includes("plugins") ||
    normalized.includes("/skills-cursor/") ||
    normalized.includes("/skills/synced/") ||
    normalized.includes("/builtin/skills/")
  ) {
    return "agent";
  }
  return "local";
}

/**
 * Mirrors the server's rule for `skills.move`: a skill in a skills folder you own, not a
 * plugin's. The server still decides.
 */
export function isSkillDeletable(skill: Pick<ServerProviderSkill, "name" | "path">): boolean {
  if (skill.name.includes(":")) return false;
  const parts = segments(skill.path);
  return (
    parts.at(-1) === "SKILL.md" &&
    ["skills", "skills-disabled", "skills-trash"].includes(parts.at(-3) ?? "") &&
    !parts.slice(0, -1).includes("plugins")
  );
}

/** The skill a settings thread names: its own project's copy before the machine's. */
export function linkedSkillRow(rows: ReadonlyArray<SkillRow>, name: string): SkillRow | undefined {
  const named = rows.filter((row) => row.name === name);
  return named.find((row) => row.origin === "project") ?? named[0];
}

/**
 * Every skill the providers load from this machine, by name, with the providers that share it.
 * A project's copy stays apart from a machine skill of the same name.
 */
export function collectSkillRows(providers: ReadonlyArray<SkillSource>): SkillRow[] {
  // Agents can disagree on one file's scope, and it is still one skill: T3's library knows its own
  // files, then any agent that calls the file a project's is right.
  const originByPath = new Map<string, "central" | "project">();
  for (const { instanceId, skills } of providers) {
    for (const skill of skills) {
      const path = normalizeProjectPathForComparison(skill.path);
      if (instanceId === T3_LIBRARY) originByPath.set(path, "central");
      else if (!originByPath.has(path) && classifySkillOrigin(skill, [instanceId]) === "project") {
        originByPath.set(path, "project");
      }
    }
  }
  const rows = new Map<string, SkillRow>();
  for (const provider of providers) {
    for (const skill of provider.skills) {
      const own =
        originByPath.get(normalizeProjectPathForComparison(skill.path)) ??
        classifySkillOrigin(skill, [provider.instanceId]);
      const key = JSON.stringify([
        skill.name.toLowerCase(),
        skill.scope === "trash" || skill.scope === "disabled"
          ? skill.scope
          : own === "project"
            ? own
            : "",
      ]);
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          name: skill.name,
          description: skill.description,
          path: skill.path,
          scope: skill.scope,
          providers: [provider.instanceId],
          // A project's skill belongs to its repository, so it is never moved to T3's trash.
          deletable: own !== "project" && isSkillDeletable(skill),
          origin: own,
        });
      } else if (!existing.providers.includes(provider.instanceId)) {
        const nextProviders = [...existing.providers, provider.instanceId];
        rows.set(key, {
          ...existing,
          providers: nextProviders,
          origin: own === "project" ? own : classifySkillOrigin(skill, nextProviders),
        });
      }
    }
  }
  return [...rows.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function familyOf(name: string): string | undefined {
  const colon = name.indexOf(":");
  if (colon > 0) return name.slice(0, colon);
  const dash = name.indexOf("-");
  return dash > 0 ? name.slice(0, dash) : undefined;
}

/**
 * Groups by namespace (`plugin:skill`) or, for plain names, by the word before the first dash
 * when enough skills share it (`better-motion`, `better-layout`). The rest share one group.
 */
export function groupSkillRows(rows: ReadonlyArray<SkillRow>): SkillGroup[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const family = familyOf(row.name);
    if (family !== undefined) counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const groups = new Map<string, SkillRow[]>();
  for (const row of rows) {
    const family = familyOf(row.name);
    const key =
      row.scope === "trash"
        ? "Trash"
        : row.scope === "disabled"
          ? "Disabled"
          : family !== undefined &&
              (row.name.includes(":") || (counts.get(family) ?? 0) >= MIN_FAMILY_SIZE)
            ? family
            : OTHER_KEY;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()]
    .map(([key, skills]): SkillGroup => ({ key, label: key, skills }))
    .sort((left, right) =>
      left.key === OTHER_KEY
        ? 1
        : right.key === OTHER_KEY
          ? -1
          : left.label.localeCompare(right.label),
    );
}
