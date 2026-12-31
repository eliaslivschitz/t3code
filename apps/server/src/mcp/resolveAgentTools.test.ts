import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import type { ThreadPrivacy } from "@t3tools/contracts/threadPrivacy";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { describe, expect, it } from "vite-plus/test";

import { listAgentTools, resolveAgentTools, resolveThreadAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-a");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const skill = (name: string, enabled = true) => ({ name, path: `/skills/${name}`, enabled });
const provider = (
  instanceId: ProviderInstanceId,
  skills: ReturnType<typeof skill>[],
): ServerProvider => ({ instanceId, skills }) as unknown as ServerProvider;

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    github: {
      enabled: false,
      transport: { type: "http", url: "https://api.example.com/mcp", headers: [] },
    },
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  disabledSkills: ["grill-me"],
  skillsEnabled: true,
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("listAgentTools", () => {
  it("shows the thread's switches next to what settings give", () => {
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings,
      projectId,
      overrides,
      providers: [
        provider(claude, [skill("grill-me"), skill("Review"), skill("off-in-provider", false)]),
        provider(codex, [skill("review")]),
      ],
    });

    expect(listed.mcpServers).toEqual([
      {
        name: "docs",
        summary: "node docs.mjs",
        definedBy: "settings",
        settingsEnabled: true,
        enabled: false,
        settingsAvailability: "always",
        availability: "off",
      },
      {
        name: "github",
        summary: "https://api.example.com/mcp",
        definedBy: "settings",
        settingsEnabled: false,
        enabled: true,
        settingsAvailability: "off",
        availability: "always",
      },
      {
        name: "tracker",
        summary: "tracker-mcp",
        definedBy: "project",
        settingsEnabled: true,
        enabled: true,
        settingsAvailability: "always",
        availability: "always",
      },
    ]);
    // Skills are one row per name across providers; one a provider turned off is not offered.
    expect(listed.skills).toEqual([
      { name: "grill-me", providers: [claude], settingsEnabled: false, enabled: true },
      { name: "Review", providers: [claude, codex], settingsEnabled: true, enabled: true },
    ]);
    // Sessions get the same answer the list shows.
    expect(
      resolveAgentTools(settings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["github", "tracker"]);
  });

  it("offers no skill while skills are switched off, whatever a thread says", () => {
    const off = { ...settings, skillsEnabled: false };
    const overrides = { skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings: off,
      projectId,
      overrides,
      providers: [provider(claude, [skill("grill-me"), skill("Review")])],
    });

    expect(listed.skills).toEqual([]);
    expect(resolveAgentTools(off, projectId, overrides).allSkillsOff).toBe(true);
    expect(resolveAgentTools(settings, projectId, overrides).allSkillsOff).toBeUndefined();
  });
});

describe("resolveAgentTools", () => {
  it("turns off only the agents' own servers, never one T3 gives them", () => {
    const off = { ...settings, disabledAgentMcpServers: ["figma", "docs", "tracker", "figma"] };
    const tools = resolveAgentTools(off, projectId);
    expect(tools.disabledAgentMcpServers).toEqual(["figma"]);
    expect(tools.servers.map((server) => server.name)).toEqual(["docs", "tracker"]);
    // The notice and every project agree: a name T3 defines in a project is never "turned off".
    expect(resolveAgentTools(off, null).disabledAgentMcpServers).toEqual(["figma"]);
    expect(["figma", "docs", "tracker"].filter((name) => isAgentMcpServerOff(off, name))).toEqual([
      "figma",
    ]);
  });

  it("gives an agent the OpenWA server stored on its project", () => {
    const projectB = ProjectId.make("project-b");
    const openWa = (token: string) => ({
      enabled: true,
      transport: {
        type: "http" as const,
        url: "http://127.0.0.1:2785/mcp",
        headers: [{ name: "Authorization", value: `Bearer ${token}`, sensitive: true as const }],
      },
    });
    const configured = {
      ...settings,
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            ...settings.projectSettingsOverrides[projectId]!.mcpServers,
            openwa: openWa("fixture-a"),
          },
        },
        [projectB]: { mcpServers: { openwa: openWa("fixture-b") } },
      },
    } satisfies ServerSettings;
    const openWaFor = (id: ProjectId | null) =>
      resolveAgentTools(configured, id).servers.find((server) => server.name === "openwa");

    expect(openWaFor(projectId)?.transport).toEqual(openWa("fixture-a").transport);
    expect(openWaFor(projectB)?.transport).toEqual(openWa("fixture-b").transport);
    expect(openWaFor(null)).toBeUndefined();
    expect(
      resolveAgentTools(configured, projectB).servers.map((server) => server.name),
    ).not.toContain("tracker");
    expect(
      listAgentTools({
        settings: configured,
        projectId,
        overrides: undefined,
        providers: [],
      }).mcpServers.find((server) => server.name === "openwa"),
    ).toMatchObject({ definedBy: "project", enabled: true, availability: "always" });
  });
});

describe("resolveThreadAgentTools", () => {
  const http = (url: string) =>
    ({ enabled: true, transport: { type: "http", url, headers: [] } }) as const;
  const withMemory = {
    ...settings,
    mcpServers: { ...settings.mcpServers, honcho: http("https://memory.example.com/mcp") },
  } satisfies ServerSettings;
  const names = (privacy?: ThreadPrivacy) =>
    resolveThreadAgentTools(withMemory, { projectId, privacy }).servers.map(({ name }) => name);

  it("keeps the owner's memory servers out of private threads, and every unchosen one out of pristine", () => {
    expect(names()).toContain("honcho");
    expect(names({ mode: "incognito" })).toEqual(["docs", "tracker"]);
    expect(names({ mode: "pristine", tools: ["browser"] })).toEqual([]);
    expect(names({ mode: "pristine", tools: ["mcp"] })).toEqual(["docs", "tracker"]);
  });

  it("turns off a memory server the agent brings itself", () => {
    const tools = resolveThreadAgentTools(settings, { projectId, privacy: { mode: "incognito" } });
    expect(tools.disabledAgentMcpServers).toContain("honcho");
  });
});
