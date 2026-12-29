import "~/index.css";

import { McpServerName } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import type { EnvironmentPresentation } from "~/state/environments";
import { render } from "../../../test/render";
import { McpServersSettingsPanel } from "./McpServersSettings";

const state = vi.hoisted(() => ({
  settings: null as ServerSettings | null,
  scopeKind: "environment" as "environment" | "project",
  projectId: null as ProjectId | null,
  projectLabel: null as string | null,
  providerAccess: "granted" as "granted" | "denied",
  canWriteSettings: true,
  managedPolicy: undefined as Record<string, unknown> | undefined,
  oauthServers: [] as Array<{
    readonly name: McpServerName;
    readonly connected: boolean;
    readonly connectedAt: string | null;
    readonly expiresAt: string | null;
    readonly hasRefreshToken: boolean;
    readonly scope: string | null;
  }>,
  updateSettings: vi.fn<(patch: ServerSettingsPatch) => void>(),
  mcpOAuthStart: vi.fn(),
  mcpOAuthComplete: vi.fn(),
  mcpOAuthDisconnect: vi.fn(),
  refreshOAuthStatus: vi.fn(),
}));

vi.mock("../../state/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/query")>();
  return {
    ...actual,
    useEnvironmentQuery: () => ({
      data: { servers: state.oauthServers },
      dataUpdatedAt: 1,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: true,
      refresh: state.refreshOAuthStatus,
    }),
  };
});

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      mcpOAuthStatus: () => ({}),
      mcpOAuthStart: { _testTag: "mcpOAuthStart" },
      mcpOAuthComplete: { _testTag: "mcpOAuthComplete" },
      mcpOAuthDisconnect: { _testTag: "mcpOAuthDisconnect" },
    },
  };
});

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly _testTag?: string }) => {
    if (command?._testTag === "mcpOAuthStart") return state.mcpOAuthStart;
    if (command?._testTag === "mcpOAuthComplete") return state.mcpOAuthComplete;
    if (command?._testTag === "mcpOAuthDisconnect") return state.mcpOAuthDisconnect;
    return vi.fn();
  },
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useSettings")>();
  return {
    ...actual,
    useEnvironmentSettings: (
      _environmentId: EnvironmentId,
      selector: (settings: ServerSettings) => unknown,
    ) => selector(state.settings ?? DEFAULT_SERVER_SETTINGS),
    useUpdateEnvironmentSettings: () => state.updateSettings,
  };
});

vi.mock("../../state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/session")>();
  return {
    ...actual,
    useEnvironmentSessionState: () => ({
      data:
        state.providerAccess === "granted"
          ? { authenticated: true, scopes: ["providers:manage", "settings:write"] }
          : { authenticated: true, scopes: state.canWriteSettings ? ["settings:write"] : [] },
      isPending: false,
      hasError: false,
    }),
    useEnvironmentScope: () => state.canWriteSettings,
  };
});

vi.mock("./SettingsScopeContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./SettingsScopeContext")>();
  const getScope = () => {
    const environmentId = EnvironmentId.make("env-local");
    const environment = {
      environmentId,
      label: "This computer",
      connection: { phase: "connected" },
      serverConfig: {
        settings: state.settings ?? DEFAULT_SERVER_SETTINGS,
        managedPolicy: state.managedPolicy,
      },
    } as unknown as EnvironmentPresentation;
    return {
      scope:
        state.scopeKind === "project"
          ? {
              kind: "project" as const,
              label: state.projectLabel ?? "My Project",
              environmentIds: [environmentId],
              members: [],
            }
          : {
              kind: "environment" as const,
              label: "This computer",
              environmentIds: [environmentId],
            },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      groups: [],
      search: {},
      singleEnvironment: true,
      deviceOnly: false,
      selectScope: () => {},
      targets: [],
      target:
        state.scopeKind === "project" && state.projectId !== null
          ? { environmentId, projectId: state.projectId }
          : null,
    };
  };
  return {
    ...actual,
    useSettingsScope: getScope,
    useOptionalSettingsScope: getScope,
  };
});

function resetState(overrides?: Partial<typeof state>) {
  state.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      [McpServerName.make("lovable")]: {
        enabled: true,
        transport: {
          type: "http",
          url: "https://mcp.lovable.dev/",
          headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        },
      },
    },
    projectSettingsOverrides: {},
  };
  state.scopeKind = "environment";
  state.projectId = null;
  state.projectLabel = null;
  state.providerAccess = "granted";
  state.canWriteSettings = true;
  state.managedPolicy = undefined;
  state.oauthServers = [];
  state.updateSettings.mockReset();
  state.mcpOAuthStart.mockReset();
  state.mcpOAuthComplete.mockReset();
  state.mcpOAuthDisconnect.mockReset();
  state.refreshOAuthStatus.mockReset();
  if (overrides) Object.assign(state, overrides);
}

describe("McpServersSettingsPanel", () => {
  it("lists configured servers and changes availability between always, on-demand, and off", async () => {
    resetState();
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await expect.element(page.getByText("lovable")).toBeVisible();
    await expect.element(page.getByText("https://mcp.lovable.dev/")).toBeVisible();
    await expect.element(page.getByText("HTTP")).toBeVisible();

    await page.getByRole("combobox", { name: "Availability for lovable" }).click();
    await page.getByRole("option", { name: "On demand" }).click();
    expect(state.updateSettings).toHaveBeenCalledWith({
      mcpServers: {
        lovable: {
          enabled: false,
          onDemand: true,
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
          },
        },
      },
    });
  });

  it("adds a new HTTP server and validates required fields", async () => {
    resetState();
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await page.getByRole("button", { name: "Add server" }).click();
    const dialog = page.getByRole("dialog", { name: "Add MCP server" });
    await expect.element(dialog).toBeVisible();

    // Submitting empty shows validation errors.
    await dialog.getByRole("button", { name: "Add server" }).click();
    await expect.element(dialog.getByText("Enter a server name.")).toBeVisible();

    await dialog.getByLabelText("Name").fill("deepwiki");
    await dialog.getByLabelText("URL").fill("https://mcp.deepwiki.com/mcp");
    await dialog.getByRole("button", { name: "Add server" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      mcpServers: {
        deepwiki: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp.deepwiki.com/mcp",
            headers: [],
          },
        },
      },
    });
  });

  it("adds a stdio server with arguments and a sensitive environment variable", async () => {
    resetState();
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await page.getByRole("button", { name: "Add server" }).click();
    const dialog = page.getByRole("dialog", { name: "Add MCP server" });

    await dialog.getByLabelText("Name").fill("local-fs");
    await dialog.getByRole("button", { name: "stdio" }).click();
    await dialog.getByLabelText("Command").fill("npx");
    await dialog
      .getByLabelText("Arguments (one per line)")
      .fill("-y\n@modelcontextprotocol/server-filesystem");
    await dialog.getByRole("button", { name: "Add variable" }).click();
    await dialog.getByLabelText("Variable name").fill("FS_TOKEN");
    await dialog.getByLabelText("Variable value").fill("top-secret");
    await dialog.getByRole("checkbox", { name: "Store as secret" }).click();
    await dialog.getByRole("button", { name: "Add server" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      mcpServers: {
        "local-fs": {
          enabled: true,
          transport: {
            type: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem"],
            env: [{ name: "FS_TOKEN", value: "top-secret", sensitive: true }],
          },
        },
      },
    });
  });

  it("renames a server while preserving redacted secrets via storedAs", async () => {
    resetState();
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await page.getByRole("button", { name: "Configure lovable" }).click();
    await page.getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit lovable" });
    await dialog.getByLabelText("Name").fill("lovable-main");
    await dialog.getByLabelText("Settings URL (optional)").fill("https://lovable.dev/settings");
    await dialog.getByRole("button", { name: "Save" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      mcpServers: {
        lovable: null,
        "lovable-main": {
          enabled: true,
          settingsUrl: "https://lovable.dev/settings",
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [
              {
                name: "Authorization",
                value: "",
                sensitive: true,
                valueRedacted: true,
                storedAs: { server: "lovable", variable: "Authorization" },
              },
            ],
          },
        },
      },
    });
  });

  it("removes a server after confirmation", async () => {
    resetState();
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await page.getByRole("button", { name: "Configure lovable" }).click();
    await page.getByRole("button", { name: "Remove" }).click();
    const alert = page.getByRole("alertdialog");
    await expect.element(alert).toBeVisible();
    await alert.getByRole("button", { name: "Remove" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      mcpServers: { lovable: null },
    });
  });

  it("shows a server's dedicated settings menu with settings page URL and back navigation", async () => {
    resetState({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [McpServerName.make("lobu")]: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "node",
              args: ["C:\\Users\\elias\\local-memory\\start.mjs", "lobu"],
              env: [],
            },
          },
        },
        projectSettingsOverrides: {},
      },
    });
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    await page.getByRole("button", { name: "Configure lobu" }).click();
    await expect.element(page.getByText("Settings page")).toBeVisible();
    await expect.element(page.getByText("http://localhost:8787/")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Open" })).toBeVisible();

    await page.getByRole("button", { name: "MCP servers" }).click();
    await expect.element(page.getByRole("button", { name: "Add server" })).toBeVisible();
  });

  it("supports project-scoped toggle overrides without provider management scope", async () => {
    const projectId = ProjectId.make("proj-alpha");
    resetState({
      scopeKind: "project",
      projectId,
      projectLabel: "Alpha",
      providerAccess: "denied",
      canWriteSettings: true,
    });
    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });

    // Add/Edit/Remove are hidden without providers:manage, but changing inherited availability works.
    await expect.element(page.getByRole("button", { name: "Add server" })).not.toBeInTheDocument();
    await page.getByRole("combobox", { name: "Availability for lovable" }).click();
    await page.getByRole("option", { name: "Off" }).click();

    expect(state.updateSettings).toHaveBeenCalledWith({
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            lovable: { enabled: false },
          },
        },
      },
    });
  });

  it("connects and disconnects a T3-managed OAuth HTTP server", async () => {
    resetState({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [McpServerName.make("lovable")]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        },
        projectSettingsOverrides: {},
      },
    });
    state.mcpOAuthStart.mockResolvedValue({
      _tag: "Success",
      value: {
        authorizationUrl: "https://lovable.dev/oauth/authorize?client_id=t3",
        redirectUri: "http://127.0.0.1:3773/oauth/mcp-client/callback",
        state: "state-1",
      },
    });
    state.mcpOAuthComplete.mockResolvedValue({
      _tag: "Success",
      value: {
        status: {
          name: McpServerName.make("lovable"),
          connected: true,
          connectedAt: "2026-12-03T10:00:00.000Z",
          expiresAt: null,
          hasRefreshToken: true,
          scope: "offline",
        },
      },
    });

    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });
    await page.getByRole("button", { name: "Configure lovable" }).click();
    await page.getByRole("button", { name: "Connect" }).click();

    const dialog = page.getByRole("dialog", { name: "Connect lovable to T3 Code" });
    await expect.element(dialog).toBeVisible();
    await dialog
      .getByLabelText("Callback URL (only needed from another device)")
      .fill("http://127.0.0.1:3773/oauth/mcp-client/callback?code=abc&state=state-1");
    await dialog.getByRole("button", { name: "Finish sign-in" }).click();

    expect(state.mcpOAuthComplete).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("env-local"),
      input: {
        name: McpServerName.make("lovable"),
        callbackUrl: "http://127.0.0.1:3773/oauth/mcp-client/callback?code=abc&state=state-1",
      },
    });
  });

  it("shows Connected badge and disconnects when OAuth is active", async () => {
    resetState({
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [McpServerName.make("lovable")]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        },
        projectSettingsOverrides: {},
      },
      oauthServers: [
        {
          name: McpServerName.make("lovable"),
          connected: true,
          connectedAt: "2026-12-03T10:00:00.000Z",
          expiresAt: null,
          hasRefreshToken: true,
          scope: "offline",
        },
      ],
    });
    state.mcpOAuthDisconnect.mockResolvedValue({ _tag: "Success", value: undefined });

    await using _screen = await render(<McpServersSettingsPanel />, { router: "/settings/mcp" });
    await expect.element(page.getByText("Connected")).toBeVisible();
    await page.getByRole("button", { name: "Configure lovable" }).click();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();

    expect(state.mcpOAuthDisconnect).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("env-local"),
      input: { name: McpServerName.make("lovable") },
    });
  });
});
