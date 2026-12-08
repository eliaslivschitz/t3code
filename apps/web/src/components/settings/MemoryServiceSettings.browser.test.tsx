import "~/index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { EnvironmentPresentation } from "~/state/environments";
import { render } from "../../../test/render";
import { EnvironmentMemorySettings } from "./MemoryServiceSettings";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));
vi.mock("~/browser/useOpenInSystemBrowser", () => ({
  useOpenInSystemBrowser: () => vi.fn(),
}));
vi.mock("~/state/server", () => ({
  EMPTY_SERVER_PROVIDERS: [],
  serverEnvironment: {
    updateSettings: {},
    memoryOverview: () => null,
    memoryDiagnostics: () => null,
  },
}));
vi.mock("~/state/environments", () => ({
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("~/textGenerators", () => ({
  useTextGenerationTargets: () => ({ providers: [], entries: [] }),
}));
vi.mock("./useScopedSettings", () => ({
  useScopedSettings: () => DEFAULT_SERVER_SETTINGS,
  useUpdateScopedSettings: () => vi.fn(),
}));
vi.mock("./useScopedModelAvailability", () => ({
  useScopedModelDisabledReason: () => () => null,
}));
vi.mock("./settingsSearch", () => ({
  useSearchableSetting: () => (id: string) => ({ id, title: id }),
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      total: 12,
      peers: null,
      recent: [{ title: "Offline support", detail: "decision", date: null }],
    },
    refresh: vi.fn(),
  }),
}));
const update = vi.hoisted(() => vi.fn());
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => update }));
vi.mock("~/state/session", () => ({ useEnvironmentScope: () => true }));

it.each(["Lobu", "Honcho"])(
  "opens %s overview and saves three-state availability clearing onDemand",
  async (label) => {
    update.mockClear();
    const id = label.toLowerCase();
    const environmentId = EnvironmentId.make("test-machine");
    const entry = {
      enabled: false,
      onDemand: true,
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
    await page.getByRole("button", { name: `Inspect ${label}` }).click();
    await expect.element(page.getByRole("dialog", { name: label })).toBeVisible();
    await expect.element(page.getByText("Offline support")).toBeVisible();
    await expect
      .element(page.getByText(label === "Lobu" ? "Memory records" : "Sessions", { exact: true }))
      .toBeVisible();

    const trigger = page
      .getByRole("dialog", { name: label })
      .getByRole("combobox", { name: `Availability for ${label}` });
    await trigger.click();
    await page.getByRole("option", { name: "Off" }).click();

    expect(update).toHaveBeenCalledWith({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [id]: {
              enabled: false,
              onDemand: false,
              transport: entry.transport,
            },
          },
        },
      },
    });
  },
);
