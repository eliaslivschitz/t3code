import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { EnvironmentPresentation } from "~/state/environments";
import { render } from "../../../test/render";
import { EnvironmentMemorySettings } from "./MemoryServiceSettings";

const refreshDiagnostics = vi.hoisted(() => vi.fn());
const openInSystemBrowser = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
  };
});
vi.mock("~/browser/useOpenInSystemBrowser", () => ({
  useOpenInSystemBrowser: () => openInSystemBrowser,
}));
vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  return {
    ...actual,
    EMPTY_SERVER_PROVIDERS: [],
    serverEnvironment: {
      ...actual.serverEnvironment,
      updateSettings: {},
      memoryOverview: () => "overview",
      memoryDiagnostics: () => "diagnostics",
    },
  };
});
vi.mock("~/state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/environments")>();
  return {
    ...actual,
    useEnvironmentProviders: () => new Map(),
  };
});
vi.mock("~/textGenerators", () => ({
  useTextGenerationTargets: () => ({ providers: [], entries: [] }),
}));
vi.mock("./useScopedSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useScopedSettings")>();
  return {
    ...actual,
    useScopedSettings: () => DEFAULT_SERVER_SETTINGS,
    useUpdateScopedSettings: () => vi.fn(),
  };
});
vi.mock("./StudioSettingsRow", () => ({ StudioSettingsRow: () => null }));
vi.mock("./useScopedModelAvailability", () => ({
  useScopedModelDisabledReason: () => () => null,
}));
vi.mock("./settingsSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./settingsSearch")>();
  return {
    ...actual,
    useSearchableSetting: () => (id: string) => ({ id, title: id }),
  };
});
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (query: unknown) => {
    if (query === "diagnostics") {
      return {
        data: {
          enabled: true,
          activeCount: 4,
          extractionModel: null,
          backends: {
            honcho: { pending: 0, done: 4, failed: 0, lastError: null },
            lobu: { pending: 0, done: 4, failed: 0, lastError: null },
          },
          activeItems: [],
          recentEvents: [],
        },
        refresh: refreshDiagnostics,
      };
    }
    if (query === "overview") {
      return {
        data: {
          total: 12,
          peers: null,
          recent: [{ title: "Offline support", detail: "decision", date: null }],
        },
        refresh: vi.fn(),
      };
    }
    return { data: undefined, refresh: vi.fn() };
  },
}));
const update = vi.hoisted(() => vi.fn());
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => update }));
vi.mock("~/state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/session")>();
  return {
    ...actual,
    useEnvironmentScope: () => true,
  };
});

it.each(["Lobu", "Honcho"])(
  "opens %s overview, links configured settingsUrl, refreshes diagnostics, and saves three-state availability clearing onDemand",
  async (label) => {
    update.mockClear();
    refreshDiagnostics.mockClear();
    openInSystemBrowser.mockClear();
    const id = label.toLowerCase();
    const environmentId = EnvironmentId.make("test-machine");
    const entry = {
      enabled: false,
      onDemand: true,
      settingsUrl: `https://${id}.example.test/dashboard`,
      transport: { type: "stdio", command: "node", args: [id], env: [] },
    };
    const environment = {
      environmentId,
      label: "Desk",
      serverConfig: {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          mcpServers: { lobu: entry, honcho: entry },
        },
      },
    } as unknown as EnvironmentPresentation;
    await using _screen = await render(<EnvironmentMemorySettings environment={environment} />);
    await expect.element(page.getByText("Auto (most available usage)")).toBeVisible();

    // Refresh diagnostics button
    await page.getByRole("button", { name: "Refresh" }).click();
    expect(refreshDiagnostics).toHaveBeenCalledOnce();

    // Toggle availability from the row
    await page.getByRole("combobox", { name: `Availability for ${label}` }).click();
    await page.getByRole("option", { name: "Always" }).click();
    expect(update).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [id]: {
              enabled: true,
              settingsUrl: entry.settingsUrl,
              transport: entry.transport,
            },
          },
        },
      },
    });

    // Open Overview dialog, click configured settingsUrl link, and toggle availability to Off
    await page.getByRole("button", { name: `Inspect ${label}` }).click();
    const dialog = page.getByRole("dialog", { name: label });
    await expect.element(dialog).toBeVisible();
    await expect.element(page.getByText("Offline support")).toBeVisible();
    await expect
      .element(page.getByText(label === "Lobu" ? "Memory records" : "Sessions", { exact: true }))
      .toBeVisible();

    await dialog.getByRole("button", { name: "Open in browser" }).click();
    expect(openInSystemBrowser).toHaveBeenCalledWith(entry.settingsUrl);

    const trigger = dialog.getByRole("combobox", { name: `Availability for ${label}` });
    await trigger.click();
    await page.getByRole("option", { name: "Off" }).click();

    expect(update).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [id]: {
              enabled: false,
              settingsUrl: entry.settingsUrl,
              transport: entry.transport,
            },
          },
        },
      },
    });
  },
);
