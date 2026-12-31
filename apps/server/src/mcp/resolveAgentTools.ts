import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  type McpServerAvailabilityMode,
  type McpServerName,
  type McpServerTransport,
  type ResolvedMcpServer,
  type ThreadToolOverrides,
  mcpServerTransportSummary,
  resolveMcpServerAvailability,
} from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isPristine,
  OWNER_MEMORY_MCP_SERVERS,
  type ThreadPrivacy,
  threadPrivacyAllows,
} from "@t3tools/contracts/threadPrivacy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  applyThreadToolOverrides,
  isSkillDisabled,
  isT3McpServer,
  mcpServerStartsEagerly,
} from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";

/**
 * A thread's tools from secret-materialized settings: project overrides, then
 * the thread's own, disabled servers dropped. The fingerprint covers the full
 * config (a rotated secret counts) and is only compared, never sent.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
): McpProviderSessionTools {
  const effective = applyThreadToolOverrides(
    resolveProjectSettings(settings, projectId).settings,
    threadOverrides,
  );
  const servers: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, { transport }]) => ({
      name,
      transport,
      ...(transport.type === "stdio" && mcpServerStartsEagerly(settings, projectId, name)
        ? { eager: true }
        : {}),
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  // A server T3 itself gives the agent has its own switch; the list only reaches the agent's own.
  const agentServersOff = settings.disabledAgentMcpServers.filter(
    (name) => !isT3McpServer(settings, name),
  );
  return agentTools(servers, effective.disabledSkills, agentServersOff, !settings.skillsEnabled);
}

/** `resolveAgentTools` within the thread's privacy: no memory servers, and none unchosen when pristine. */
export function resolveThreadAgentTools(
  settings: ServerSettings,
  thread: {
    readonly projectId: ProjectId | null;
    readonly toolOverrides?: ThreadToolOverrides | undefined;
    readonly privacy?: ThreadPrivacy | undefined;
  },
): McpProviderSessionTools {
  const tools = resolveAgentTools(settings, thread.projectId, thread.toolOverrides);
  if (thread.privacy === undefined) return tools;
  return agentTools(
    threadPrivacyAllows(thread.privacy, "mcp")
      ? tools.servers.filter(({ name }) => !OWNER_MEMORY_MCP_SERVERS.has(name))
      : [],
    tools.disabledSkills,
    [...(tools.disabledAgentMcpServers ?? []), ...OWNER_MEMORY_MCP_SERVERS],
    tools.allSkillsOff === true || isPristine(thread.privacy),
  );
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
  agentServersOff: ReadonlyArray<string> = [],
  allSkillsOff = false,
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const disabledAgentMcpServers = [...new Set(agentServersOff)].toSorted();
  const fingerprint =
    servers.length === 0 &&
    disabledSkills.length === 0 &&
    disabledAgentMcpServers.length === 0 &&
    !allSkillsOff
      ? ""
      : JSON.stringify({
          servers,
          disabledSkills,
          disabledAgentMcpServers,
          ...(allSkillsOff ? { allSkillsOff } : {}),
        });
  return {
    servers,
    disabledSkills,
    ...(disabledAgentMcpServers.length === 0 ? {} : { disabledAgentMcpServers }),
    ...(allSkillsOff ? { allSkillsOff } : {}),
    fingerprint,
  };
}

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

export interface EffectiveMcpServerEntry {
  readonly name: McpServerName;
  readonly transport: McpServerTransport;
  readonly definedBy: "settings" | "project";
  readonly settingsAvailability: McpServerAvailabilityMode;
  readonly availability: McpServerAvailabilityMode;
  readonly settingsUrl?: string;
}

/**
 * Resolves all configured MCP servers for a thread (environment -> project -> thread overrides)
 * without dropping `on-demand` or `off` entries.
 */
export function resolveEffectiveMcpServers(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
): ReadonlyArray<EffectiveMcpServerEntry> {
  const project = resolveProjectSettings(settings, projectId).settings;
  const effective = applyThreadToolOverrides(project, threadOverrides);
  const projectEntries =
    projectId === null ? undefined : settings.projectSettingsOverrides[projectId]?.mcpServers;
  return Object.entries(project.mcpServers)
    .map(([name, server]): EffectiveMcpServerEntry => {
      const own = projectEntries !== undefined && Object.hasOwn(projectEntries, name);
      const effectiveServer = effective.mcpServers[name as McpServerName]!;
      return {
        name: name as McpServerName,
        transport: effectiveServer.transport,
        definedBy:
          own && projectEntries[name as McpServerName]!.transport !== undefined
            ? "project"
            : "settings",
        settingsAvailability: resolveMcpServerAvailability(server),
        availability: resolveMcpServerAvailability(effectiveServer),
        ...(effectiveServer.settingsUrl === undefined
          ? {}
          : { settingsUrl: effectiveServer.settingsUrl }),
      };
    })
    .toSorted(byName);
}

/**
 * What a thread's sessions get, for a client to show. Skills come from the
 * providers' own scans; one a provider's config already turns off is left out,
 * since T3 can only add "off" rules.
 */
export function listAgentTools(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly overrides: ThreadToolOverrides | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The folder the thread's agents work in; its scanned skills replace the machine's, as in the composer. */
  readonly cwd?: string | undefined;
}): AgentToolsList {
  const project = resolveProjectSettings(input.settings, input.projectId).settings;
  const effective = applyThreadToolOverrides(project, input.overrides);
  const mcpServers = resolveEffectiveMcpServers(
    input.settings,
    input.projectId,
    input.overrides,
  ).map((entry): AgentToolsMcpServer => ({
    name: entry.name,
    summary: mcpServerTransportSummary(entry.transport),
    definedBy: entry.definedBy,
    settingsEnabled: entry.settingsAvailability === "always",
    enabled: entry.availability === "always",
    settingsAvailability: entry.settingsAvailability,
    availability: entry.availability,
  }));
  if (!input.settings.skillsEnabled) return { mcpServers, skills: [] };
  const skills = new Map<
    string,
    { name: string; description?: string; providers: ProviderInstanceId[] }
  >();
  for (const provider of input.providers) {
    const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === input.cwd);
    for (const skill of workspace?.skills ?? provider.skills) {
      if (!skill.enabled) continue;
      const key = skill.name.toLowerCase();
      const entry = skills.get(key) ?? {
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        providers: [],
      };
      if (!entry.providers.includes(provider.instanceId)) entry.providers.push(provider.instanceId);
      skills.set(key, entry);
    }
  }
  return {
    mcpServers,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => ({
        ...skill,
        settingsEnabled: !isSkillDisabled(project.disabledSkills, skill.name),
        enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
      }))
      .toSorted(byName),
  };
}
