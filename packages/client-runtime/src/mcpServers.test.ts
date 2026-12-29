import { McpServerConfig, McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  buildEnvironmentMcpServerAvailabilityPatch,
  buildEnvironmentMcpServerRemovePatch,
  buildEnvironmentMcpServerSavePatch,
  buildEnvironmentMcpServerTogglePatch,
  buildProjectMcpServerAvailabilityPatch,
  buildProjectMcpServerRemovePatch,
  buildProjectMcpServerSavePatch,
  buildProjectMcpServerTogglePatch,
  createMcpVariableDraft,
  draftFromMcpServer,
  emptyMcpServerDraft,
  listScopedMcpServers,
  mcpServerFromDraft,
  PROJECT_OPENWA_MCP_SERVER_NAME,
  projectOpenWaCanEdit,
  readProjectOpenWaConnection,
  buildProjectOpenWaSavePatch,
  resolveMcpServerSettingsLink,
} from "./mcpServers.ts";

const decodeMcpServerConfigExit = Schema.decodeExit(McpServerConfig);

describe("mcpServers", () => {
  it("validates server names, reserved names, and duplicates", () => {
    const existing = new Set(["lovable"]);

    const empty = mcpServerFromDraft(emptyMcpServerDraft(), existing, { mode: "add" });
    expect(Result.isFailure(empty)).toBe(true);
    if (Result.isFailure(empty)) {
      expect(empty.failure.name).toBe("Enter a server name.");
      expect(empty.failure.url).toBe("Enter the server URL.");
    }

    const reserved = mcpServerFromDraft(
      { ...emptyMcpServerDraft(), name: "t3-code", url: "https://mcp.example.com" },
      existing,
      { mode: "add" },
    );
    expect(Result.isFailure(reserved)).toBe(true);
    if (Result.isFailure(reserved)) {
      expect(reserved.failure.name).toContain("reserved for T3 Code");
    }

    const badPattern = mcpServerFromDraft(
      { ...emptyMcpServerDraft(), name: "My Server!", url: "https://mcp.example.com" },
      existing,
      { mode: "add" },
    );
    expect(Result.isFailure(badPattern)).toBe(true);
    if (Result.isFailure(badPattern)) {
      expect(badPattern.failure.name).toContain("lowercase letters");
    }

    const duplicate = mcpServerFromDraft(
      { ...emptyMcpServerDraft(), name: "lovable", url: "https://mcp.lovable.dev/" },
      existing,
      { mode: "add" },
    );
    expect(Result.isFailure(duplicate)).toBe(true);
    if (Result.isFailure(duplicate)) {
      expect(duplicate.failure.name).toBe("An MCP server with this name already exists.");
    }
  });

  it("builds HTTP and stdio configs and rejects invalid URLs or duplicate variables", () => {
    const badUrl = mcpServerFromDraft(
      { ...emptyMcpServerDraft("http"), name: "docs", url: "ftp://example.com" },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isFailure(badUrl)).toBe(true);
    if (Result.isFailure(badUrl)) {
      expect(badUrl.failure.url).toBe("Enter a valid http:// or https:// URL.");
    }

    const okHttp = mcpServerFromDraft(
      {
        ...emptyMcpServerDraft("http"),
        name: "lovable",
        url: "https://mcp.lovable.dev/",
        headers: [
          createMcpVariableDraft({ name: "X-Workspace", value: "main", sensitive: false }),
          createMcpVariableDraft({ name: "", value: "", sensitive: false }),
        ],
      },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isSuccess(okHttp)).toBe(true);
    if (Result.isSuccess(okHttp)) {
      expect(okHttp.success).toEqual({
        name: McpServerName.make("lovable"),
        config: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [{ name: "X-Workspace", value: "main", sensitive: false }],
          },
        },
      });
    }

    const okStdio = mcpServerFromDraft(
      {
        ...emptyMcpServerDraft("stdio"),
        name: "local_mem",
        command: "node",
        argsText: "C:\\Program Files\\tool\\start.mjs\n\n--mode=stdio",
        env: [createMcpVariableDraft({ name: "API_KEY", value: "secret-123", sensitive: true })],
      },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isSuccess(okStdio)).toBe(true);
    if (Result.isSuccess(okStdio)) {
      expect(okStdio.success.config).toEqual({
        enabled: true,
        transport: {
          type: "stdio",
          command: "node",
          args: ["C:\\Program Files\\tool\\start.mjs", "--mode=stdio"],
          env: [{ name: "API_KEY", value: "secret-123", sensitive: true }],
        },
      });
    }

    const duplicateHeader = mcpServerFromDraft(
      {
        ...emptyMcpServerDraft("http"),
        name: "dup",
        url: "https://mcp.example.com",
        headers: [
          createMcpVariableDraft({ name: "Authorization", value: "a" }),
          createMcpVariableDraft({ name: "authorization", value: "b" }),
        ],
      },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isFailure(duplicateHeader)).toBe(true);
    if (Result.isFailure(duplicateHeader)) {
      expect(duplicateHeader.failure.headers).toContain("Duplicate name");
    }
  });

  it("preserves redacted secrets and emits storedAs when renaming server or variable", () => {
    const originalName = McpServerName.make("google");
    const existingConfig: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.google.example/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        oauth: {
          clientId: "client-123",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    const draft = draftFromMcpServer(originalName, existingConfig);
    const renamed = mcpServerFromDraft(
      {
        ...draft,
        name: "google-work",
        headers: draft.headers.map((header) => ({ ...header, name: "X-Auth" })),
      },
      new Set(["google"]),
      { mode: "edit", name: originalName },
    );
    expect(Result.isSuccess(renamed)).toBe(true);
    if (Result.isSuccess(renamed)) {
      expect(renamed.success.config.transport).toEqual({
        type: "http",
        url: "https://mcp.google.example/mcp",
        headers: [
          {
            name: "X-Auth",
            value: "",
            sensitive: true,
            valueRedacted: true,
            storedAs: { server: "google", variable: "Authorization" },
          },
        ],
        oauth: {
          clientId: "client-123",
          clientSecret: {
            value: "",
            sensitive: true,
            valueRedacted: true,
            storedAs: { server: "google" },
          },
        },
      });
      const patch = buildEnvironmentMcpServerSavePatch(renamed.success, originalName);
      expect(patch.mcpServers).toEqual({
        google: null,
        "google-work": renamed.success.config,
      });
    }
  });

  it("builds environment and project override patches cleanly", () => {
    const projectId = ProjectId.make("proj-1");
    const lovable = McpServerName.make("lovable");
    const docs = McpServerName.make("docs");
    const baseConfig: McpServerConfig = {
      enabled: true,
      transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
    };

    expect(buildEnvironmentMcpServerTogglePatch(lovable, baseConfig, false)).toEqual({
      mcpServers: { lovable: { ...baseConfig, enabled: false } },
    });
    expect(buildEnvironmentMcpServerRemovePatch(lovable)).toEqual({
      mcpServers: { lovable: null },
    });

    const settings = {
      mcpServers: { [lovable]: baseConfig },
      projectSettingsOverrides: {},
    };

    const disableForProject = buildProjectMcpServerTogglePatch(settings, projectId, lovable, false);
    expect(disableForProject).toEqual({
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { lovable: { enabled: false } } },
      },
    });

    const withOverride = {
      mcpServers: { [lovable]: baseConfig },
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { [lovable]: { enabled: false } } },
      },
    };
    const rows = listScopedMcpServers(withOverride, projectId);
    expect(rows).toEqual([
      {
        name: lovable,
        config: { ...baseConfig, enabled: false },
        source: "overridden",
        overridesTransport: false,
        inheritedEnabled: true,
        inheritedAvailability: "always",
      },
    ]);

    expect(buildEnvironmentMcpServerAvailabilityPatch(lovable, baseConfig, "on-demand")).toEqual({
      mcpServers: { lovable: { ...baseConfig, enabled: false, onDemand: true } },
    });
    expect(
      buildProjectMcpServerAvailabilityPatch(
        {
          mcpServers: { [lovable]: { ...baseConfig, enabled: false, onDemand: true } },
          projectSettingsOverrides: {},
        },
        projectId,
        lovable,
        "on-demand",
      ),
    ).toEqual({
      projectSettingsOverrides: { [projectId]: null },
    });

    // Toggling back to match environment drops the redundant override and clears empty project entry.
    const restored = buildProjectMcpServerTogglePatch(withOverride, projectId, lovable, true);
    expect(restored).toEqual({
      projectSettingsOverrides: { [projectId]: null },
    });

    const projectServer: McpServerConfig = {
      enabled: true,
      transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
    };
    const savedProject = buildProjectMcpServerSavePatch(settings, projectId, {
      name: docs,
      config: projectServer,
    });
    expect(savedProject).toEqual({
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            docs: { enabled: true, transport: projectServer.transport },
          },
        },
      },
    });

    const removedProject = buildProjectMcpServerRemovePatch(
      {
        projectSettingsOverrides: {
          [projectId]: {
            defaultAutoPull: true,
            mcpServers: { [docs]: { enabled: true, transport: projectServer.transport } },
          },
        },
      },
      projectId,
      docs,
    );
    expect(removedProject).toEqual({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true },
      },
    });
  });

  it("validates settingsUrl and resolves configured or built-in local settings links", () => {
    const invalid = mcpServerFromDraft(
      {
        ...emptyMcpServerDraft("http"),
        name: "docs",
        url: "https://mcp.example.com",
        settingsUrl: "not-a-url",
      },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isFailure(invalid)).toBe(true);
    if (Result.isFailure(invalid)) {
      expect(invalid.failure.settingsUrl).toBe("Enter a valid http:// or https:// URL.");
    }

    const valid = mcpServerFromDraft(
      {
        ...emptyMcpServerDraft("http"),
        name: "docs",
        url: "https://mcp.example.com",
        settingsUrl: "https://example.com/settings",
      },
      new Set(),
      { mode: "add" },
    );
    expect(Result.isSuccess(valid)).toBe(true);
    if (Result.isSuccess(valid)) {
      expect(valid.success.config.settingsUrl).toBe("https://example.com/settings");
      expect(resolveMcpServerSettingsLink("docs", valid.success.config)).toEqual({
        url: "https://example.com/settings",
        source: "configured",
      });
    }

    expect(
      resolveMcpServerSettingsLink("lobu", {
        enabled: true,
        transport: {
          type: "stdio",
          command: "node",
          args: ["C:\\Users\\elias\\local-memory\\start.mjs", "lobu"],
          env: [],
        },
      }),
    ).toEqual({
      url: "http://localhost:8787/",
      label: "Lobu",
      source: "local-memory",
    });

    expect(
      resolveMcpServerSettingsLink("honcho", {
        enabled: true,
        transport: {
          type: "stdio",
          command: "node",
          args: ["/home/user/local-memory/start.mjs", "honcho"],
          env: [],
        },
      }),
    ).toEqual({
      url: "http://localhost:38940/docs",
      label: "Honcho API · Swagger UI",
      source: "local-memory",
    });

    // Contract schema rejects non-http(s) settingsUrl values.
    expect(
      decodeMcpServerConfigExit({
        enabled: true,
        settingsUrl: "file:///etc/passwd",
        transport: { type: "http", url: "https://mcp.example.com", headers: [] },
      })._tag,
    ).toBe("Failure");
  });

  it("removes custom OAuth config when the Custom OAuth switch is turned off", () => {
    const name = McpServerName.make("google");
    const draft = draftFromMcpServer(name, {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.google.example/mcp",
        headers: [],
        oauth: {
          clientId: "client-123",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    });
    const disabled = mcpServerFromDraft({ ...draft, oauthEnabled: false }, new Set(["google"]), {
      mode: "edit",
      name,
    });
    expect(Result.isSuccess(disabled)).toBe(true);
    if (Result.isSuccess(disabled)) {
      expect(disabled.success.config.transport).toEqual({
        type: "http",
        url: "https://mcp.google.example/mcp",
        headers: [],
      });
    }
  });
});

describe("project OpenWA", () => {
  const projectId = ProjectId.make("proj-openwa");
  const otherId = ProjectId.make("proj-other");
  const docs = McpServerName.make("docs");
  const docsServer = {
    enabled: true,
    transport: { type: "http" as const, url: "https://docs.example/mcp", headers: [] },
  };
  const openWa = (url: string, keyStored: boolean) => ({
    enabled: true,
    transport: {
      type: "http" as const,
      url,
      headers: keyStored
        ? [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }]
        : [],
    },
  });
  const settings = {
    projectSettingsOverrides: {
      [projectId]: {
        defaultAutoPull: true,
        mcpServers: {
          [docs]: docsServer,
          [PROJECT_OPENWA_MCP_SERVER_NAME]: openWa("https://a.example/mcp", false),
        },
      },
      [otherId]: {
        mcpServers: { [PROJECT_OPENWA_MCP_SERVER_NAME]: openWa("https://b.example/mcp", true) },
      },
    },
  };

  it("reads only the requested project's connection", () => {
    expect(readProjectOpenWaConnection(settings, projectId)).toEqual({
      url: "https://a.example/mcp",
      keyStored: false,
    });
    expect(readProjectOpenWaConnection(settings, otherId)).toEqual({
      url: "https://b.example/mcp",
      keyStored: true,
    });
    expect(readProjectOpenWaConnection(settings, ProjectId.make("proj-none"))).toBeNull();
  });

  it("treats a key an agent saved as a plain header as stored, and moves it to the secret store", () => {
    const plain = {
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            [PROJECT_OPENWA_MCP_SERVER_NAME]: {
              enabled: true,
              transport: {
                type: "http" as const,
                url: "https://a.example/mcp",
                headers: [{ name: "Authorization", value: "Bearer ow_plain", sensitive: false }],
              },
            },
          },
        },
      },
    };
    expect(readProjectOpenWaConnection(plain, projectId)).toEqual({
      url: "https://a.example/mcp",
      keyStored: true,
    });
    const patch = buildProjectOpenWaSavePatch(plain, projectId, {
      url: "https://a.example/mcp",
      key: "",
    });
    expect(Result.isSuccess(patch)).toBe(true);
    if (!Result.isSuccess(patch)) return;
    expect(
      patch.success.projectSettingsOverrides?.[projectId]?.mcpServers?.[
        PROJECT_OPENWA_MCP_SERVER_NAME
      ]?.transport,
    ).toMatchObject({
      headers: [{ name: "Authorization", value: "Bearer ow_plain", sensitive: true }],
    });
  });

  it("saves a Bearer key on this project and leaves the other project out of the patch", () => {
    const patch = buildProjectOpenWaSavePatch(settings, projectId, {
      url: " https://a.example/mcp ",
      key: " ow_secret ",
    });
    expect(Result.isSuccess(patch)).toBe(true);
    if (!Result.isSuccess(patch)) return;
    expect(Object.keys(patch.success.projectSettingsOverrides ?? {})).toEqual([projectId]);
    expect(
      patch.success.projectSettingsOverrides?.[projectId]?.mcpServers?.[
        PROJECT_OPENWA_MCP_SERVER_NAME
      ],
    ).toMatchObject({
      transport: {
        url: "https://a.example/mcp",
        headers: [{ name: "Authorization", value: "Bearer ow_secret", sensitive: true }],
      },
    });
    expect(patch.success.projectSettingsOverrides?.[projectId]?.mcpServers?.[docs]).toEqual(
      docsServer,
    );
  });

  it("refuses a new connection without a URL or a real key", () => {
    const fresh = { projectSettingsOverrides: {} };
    expect(buildProjectOpenWaSavePatch(fresh, projectId, { url: "", key: "  " })).toEqual(
      Result.fail({ url: "Enter the server URL.", key: "Enter the OpenWA access key." }),
    );
    for (const key of ["Bearer", "Bearer   ", "bearer "]) {
      expect(
        buildProjectOpenWaSavePatch(fresh, projectId, { url: "https://openwa.example", key }),
      ).toEqual(Result.fail({ key: "Enter the OpenWA access key." }));
    }
  });

  it("keeps editing behind the existing settings and provider scopes", () => {
    const allowed = {
      connected: true,
      canWriteSettings: true,
      canManageProviders: true,
      managedPolicy: undefined,
    };
    expect(projectOpenWaCanEdit(allowed)).toBe(true);
    expect(projectOpenWaCanEdit({ ...allowed, connected: false })).toBe(false);
    expect(projectOpenWaCanEdit({ ...allowed, canWriteSettings: false })).toBe(false);
    expect(projectOpenWaCanEdit({ ...allowed, canManageProviders: false })).toBe(false);
    expect(
      projectOpenWaCanEdit({ ...allowed, managedPolicy: { lockedSettings: ["mcpServers"] } }),
    ).toBe(false);
    expect(
      projectOpenWaCanEdit({
        ...allowed,
        managedPolicy: { lockedSettings: ["mcpServers.openwa"] },
      }),
    ).toBe(false);
    expect(
      projectOpenWaCanEdit({ ...allowed, managedPolicy: { lockedSettings: ["providers"] } }),
    ).toBe(true);
  });
});
