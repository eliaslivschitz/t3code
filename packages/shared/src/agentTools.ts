import {
  mcpServerAvailabilityFields,
  type McpServerAvailabilityMode,
  type McpServerThreadOverride,
  type ServerSettings,
  type ThreadToolOverrides,
} from "@t3tools/contracts";

import { mergeProjectDisabledSkills } from "./projectSettings.ts";

type EffectiveTools = Pick<ServerSettings, "disabledSkills" | "mcpServers">;
type OverrideKind = keyof ThreadToolOverrides;

export function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const lowered = name.toLowerCase();
  return disabledSkills.some((entry) => entry.toLowerCase() === lowered);
}

function switchesEqual<Value>(
  left: Readonly<Record<string, Value>> | undefined,
  right: Readonly<Record<string, Value>> | undefined,
): boolean {
  const entries = Object.entries(left ?? {});
  const other = right ?? {};
  return (
    entries.length === Object.keys(other).length &&
    entries.every(([name, value]) => Object.hasOwn(other, name) && other[name] === value)
  );
}

/** Equal overrides whatever their key order; absent and empty read alike. */
export function threadToolOverridesEqual(
  left: ThreadToolOverrides | undefined,
  right: ThreadToolOverrides | undefined,
): boolean {
  return (
    switchesEqual(left?.mcpServers, right?.mcpServers) && switchesEqual(left?.skills, right?.skills)
  );
}

function threadOverrideToAvailability(
  override: McpServerThreadOverride,
): McpServerAvailabilityMode {
  if (override === true) return "always";
  return override === "on-demand" ? "on-demand" : "off";
}

/**
 * Settings' tools with a thread's overrides applied: the thread wins. A server
 * the settings don't define is skipped; skill names match ignoring case.
 */
export function applyThreadToolOverrides<Tools extends EffectiveTools>(
  effective: Tools,
  overrides: ThreadToolOverrides | undefined,
): Tools {
  const servers = overrides?.mcpServers ?? {};
  const skills = overrides?.skills ?? {};
  if (Object.keys(servers).length === 0 && Object.keys(skills).length === 0) return effective;
  const mcpServers = Object.fromEntries(
    Object.entries(effective.mcpServers).map(([name, server]) => {
      if (!Object.hasOwn(servers, name)) return [name, server];
      const { onDemand: _inheritedOnDemand, ...rest } = server;
      const availability = mcpServerAvailabilityFields(
        threadOverrideToAvailability(servers[name]!),
      );
      return [name, { ...rest, ...availability }];
    }),
  ) as Tools["mcpServers"];
  const disabledSkills = mergeProjectDisabledSkills(
    effective.disabledSkills,
    Object.fromEntries(Object.entries(skills).map(([name, on]) => [name, !on])),
  );
  return { ...effective, mcpServers, disabledSkills };
}

/**
 * A thread's overrides with one switch set. A switch that matches what
 * settings give is dropped, so the thread follows settings again.
 */
export function withThreadToolOverride(
  overrides: ThreadToolOverrides | undefined,
  kind: "mcpServers",
  name: string,
  value: McpServerThreadOverride,
  settingsValue: McpServerThreadOverride,
): ThreadToolOverrides;
export function withThreadToolOverride(
  overrides: ThreadToolOverrides | undefined,
  kind: "skills",
  name: string,
  value: boolean,
  settingsValue: boolean,
): ThreadToolOverrides;
export function withThreadToolOverride(
  overrides: ThreadToolOverrides | undefined,
  kind: OverrideKind,
  name: string,
  value: McpServerThreadOverride,
  settingsValue: McpServerThreadOverride,
): ThreadToolOverrides {
  // Skill names match ignoring case, so a reset clears every spelling of one.
  const same = (key: string) =>
    kind === "skills" ? key.toLowerCase() === name.toLowerCase() : key === name;
  const rest = Object.fromEntries(
    Object.entries(overrides?.[kind] ?? {}).filter(([key]) => !same(key)),
  );
  const switches = value === settingsValue ? rest : { ...rest, [name]: value };
  const { [kind]: _kind, ...others } = overrides ?? {};
  return Object.keys(switches).length === 0 ? others : { ...others, [kind]: switches };
}
