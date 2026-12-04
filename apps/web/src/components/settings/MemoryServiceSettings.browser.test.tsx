import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import type { EnvironmentPresentation } from "~/state/environments";
import { render } from "../../../test/render";
import { MemoryServiceSettings } from "./MemoryServiceSettings";

vi.mock("~/state/server", () => ({
  serverEnvironment: { updateSettings: {}, memoryOverview: () => null },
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

it.each(["Lobu", "Honcho"])("changes only the selected %s connection", async (label) => {
  update.mockClear();
  const id = label.toLowerCase();
  const environmentId = EnvironmentId.make("test-machine");
  const entry = {
    enabled: true,
    transport: { type: "stdio", command: "node", args: [id], env: [] },
  };
  const environment = {
    environmentId,
    label: "Desk",
    serverConfig: { settings: { mcpServers: { lobu: entry, honcho: entry } } },
  } as unknown as EnvironmentPresentation;
  await using _screen = await render(<MemoryServiceSettings environment={environment} />);
  await page.getByRole("button", { name: label }).click();
  await expect.element(page.getByRole("dialog", { name: label })).toBeVisible();
  await expect.element(page.getByText("Offline support")).toBeVisible();
  await expect
    .element(page.getByText(label === "Lobu" ? "Memory records" : "Sessions", { exact: true }))
    .toBeVisible();
  await page.getByRole("switch", { name: "Enabled" }).click();
  expect(update).toHaveBeenCalledWith({
    environmentId,
    input: { patch: { mcpServers: { [id]: { ...entry, enabled: false } } } },
  });
});
