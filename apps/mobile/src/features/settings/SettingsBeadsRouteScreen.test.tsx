import type { BeadsStatus } from "@t3tools/contracts/beads";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    status: {
      data: null as BeadsStatus | null,
      error: null as string | null,
      isPending: false,
    },
  },
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ ...mocks.status, refresh: vi.fn() }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => ({}),
    beadsStatus: () => ({}),
    beadsRestart: { permissionAtom: () => ({}) },
  },
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children, AppTextInput: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./components/SettingsSwitchRow", () => ({ SettingsSwitchRow: () => null }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({ title: "Filter", icon: "line", items: [] }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [{ environmentId: "local", label: "Local" }],
  }),
}));

import { SettingsBeadsRouteScreen } from "./SettingsBeadsRouteScreen";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

describe("SettingsBeadsRouteScreen", () => {
  it("shows a failed status as an error, not as an empty project list", () => {
    mocks.status = {
      data: null,
      error: "Beads is not available on this server.",
      isPending: false,
    };
    act(() => root.render(<SettingsBeadsRouteScreen />));

    expect(container.textContent).toContain("Could not load Beads");
    expect(container.textContent).toContain("Beads is not available on this server.");
    expect(container.textContent).not.toContain("No projects on this environment yet.");
  });

  it("tells loading apart from a real empty list", () => {
    mocks.status = { data: null, error: null, isPending: true };
    act(() => root.render(<SettingsBeadsRouteScreen />));
    expect(container.textContent).toContain("Loading Beads…");
    expect(container.textContent).not.toContain("No projects on this environment yet.");

    mocks.status = {
      data: {
        enabled: true,
        binary: { path: "/usr/local/bin/bd", version: "1.0.0", doltFound: true },
        projects: [],
      },
      error: null,
      isPending: false,
    };
    act(() => root.render(<SettingsBeadsRouteScreen />));
    expect(container.textContent).toContain("No projects on this environment yet.");
    expect(container.textContent).not.toContain("Could not load Beads");
  });
});
