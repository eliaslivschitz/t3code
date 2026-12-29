import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BeadsStatus } from "@t3tools/contracts/beads";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { BeadsSettings } from "./BeadsSettings";

const query = vi.hoisted(() => ({
  current: { data: null as BeadsStatus | null, error: null as string | null, isPending: false },
}));

vi.mock("~/state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/server")>();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      beadsStatus: () => "beads-status",
      beadsRestart: { permissionAtom: () => allowed },
    },
  };
});
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({ ...query.current, refresh: vi.fn() }),
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useEnvironmentSettings: () => DEFAULT_SERVER_SETTINGS,
}));
vi.mock("./SettingsScopeContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({ environment: { environmentId: EnvironmentId.make("desk") } }),
}));
vi.mock("./settingsSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./settingsSearch")>()),
  useSearchableSetting: () => (id: string) => ({ id, title: id }),
}));

it("shows a failed status as an error, not as an empty project list", async () => {
  query.current = {
    data: null,
    error: "Beads is not available on this server.",
    isPending: false,
  };
  await using _screen = await render(<BeadsSettings />);

  await expect.element(page.getByText("Could not load Beads")).toBeVisible();
  await expect.element(page.getByText("Beads is not available on this server.")).toBeVisible();
  expect(page.getByText("No projects on this environment yet.").query()).toBeNull();
});

it("tells loading apart from a real empty list", async () => {
  query.current = { data: null, error: null, isPending: true };
  {
    await using _screen = await render(<BeadsSettings />);
    await expect.element(page.getByText("Loading Beads…")).toBeVisible();
    expect(page.getByText("No projects on this environment yet.").query()).toBeNull();
  }

  query.current = {
    data: {
      enabled: true,
      binary: { path: "/usr/local/bin/bd", version: "1.0.0", doltFound: true },
      projects: [],
    },
    error: null,
    isPending: false,
  };
  await using _screen = await render(<BeadsSettings />);
  await expect.element(page.getByText("No projects on this environment yet.")).toBeVisible();
  expect(page.getByText("Could not load Beads").query()).toBeNull();
});
