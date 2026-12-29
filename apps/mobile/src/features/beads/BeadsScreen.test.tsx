import type { BeadsProjectStatus, BeadsStatus } from "@t3tools/contracts/beads";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Key = { readonly key: string };
interface QueryView {
  readonly data: unknown;
  readonly error: string | null;
}

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    queries: new Map<string, QueryView>(),
    environments: [] as Array<{
      environmentId: string;
      environmentLabel: string;
      isEnabled: boolean;
      connectionState: string;
    }>,
    refreshed: [] as string[],
    onRefresh: null as (() => void) | null,
    openSettings: vi.fn(),
    navigate: vi.fn(),
    copy: vi.fn(),
  },
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("@effect/atom-react", async () => {
  const { createContext } = await import("react");
  const { AsyncResult } = await import("effect/reactivity");
  return {
    RegistryContext: createContext({
      get: (atom: Key) => {
        const query = mocks.queries.get(atom.key);
        return query?.data ? AsyncResult.success(query.data) : AsyncResult.initial(true);
      },
      refresh: (atom: Key) => mocks.refreshed.push(atom.key),
    }),
  };
});
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    beadsStatus: ({ environmentId }: { environmentId: string }) => ({
      key: `status:${environmentId}`,
    }),
    beadsProjectStatus: (target: { environmentId: string; input: { projectId: string } }) => ({
      key: `project:${target.environmentId}:${target.input.projectId}`,
    }),
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: Key) => ({
    data: null,
    error: null,
    ...mocks.queries.get(atom.key),
    refresh: vi.fn(),
  }),
}));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => mocks.environments,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: mocks.copy }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: mocks.openSettings }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: {
    label: string;
    description?: string;
    detail?: string;
    onPress: () => void;
  }) => (
    <button onClick={props.onPress}>
      {[props.label, props.description, props.detail].filter(Boolean).join(" | ")}
    </button>
  ),
}));
vi.mock("../../components/ui/RefreshControl", () => ({
  RefreshControl: (props: { onRefresh: () => void }) => {
    mocks.onRefresh = props.onRefresh;
    return null;
  },
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: (props: { children?: ReactNode; refreshControl?: ReactNode }) => (
    <>
      {props.refreshControl}
      {props.children}
    </>
  ),
}));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: (props: { title?: string; children?: ReactNode }) => (
    <section>
      {props.title ? <h2>{props.title}</h2> : null}
      {props.children}
    </section>
  ),
}));

import { BeadsScreen } from "./BeadsScreen";

const binary = { path: "/usr/local/bin/bd", version: "1.0.0", doltFound: true };

function status(projects: BeadsStatus["projects"], enabled = true): BeadsStatus {
  return { enabled, binary, projects };
}

function summary(projectId: string, name: string, state: BeadsStatus["projects"][number]["state"]) {
  return { projectId, name, state, error: null, beadsDir: `/repo/${name}/.beads` } as never;
}

function projectStatus(projectId: string, ready: BeadsProjectStatus["ready"]): BeadsProjectStatus {
  return {
    projectId,
    state: "running",
    error: null,
    beadsDir: null,
    counts: { ready: ready.length, inProgress: 1 },
    ready,
    thread: [],
  } as never;
}

let root: Root;
let container: HTMLDivElement;
const render = () => act(() => root.render(<BeadsScreen workspace />));
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((element) => element.textContent?.includes(text))!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.queries = new Map();
  mocks.environments = [
    {
      environmentId: "local",
      environmentLabel: "Local",
      isEnabled: true,
      connectionState: "connected",
    },
  ];
  mocks.refreshed = [];
  mocks.onRefresh = null;
  mocks.openSettings.mockReset();
  mocks.navigate.mockReset();
  mocks.copy.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("BeadsScreen", () => {
  it("shows loading until the status answers", () => {
    render();
    expect(container.textContent).toContain("Loading Beads…");
    expect(container.textContent).not.toContain("No project has a Beads database yet");
  });

  it("shows a failed status with its error, never as an empty list", () => {
    mocks.queries.set("status:local", { data: null, error: "Unknown method beads.status" });
    render();
    expect(container.textContent).toContain("Could not load Beads");
    expect(container.textContent).toContain("Unknown method beads.status");
    expect(container.textContent).not.toContain("No project has a Beads database yet");
  });

  it("says Beads is off and offers its settings", () => {
    mocks.queries.set("status:local", { data: status([], false), error: null });
    render();
    expect(container.textContent).toContain("Beads is off");
    act(() => button("Beads settings").click());
    expect(mocks.openSettings).toHaveBeenCalledWith(expect.anything(), "SettingsBeads");
  });

  it("says bd is missing, apart from Beads being off", () => {
    mocks.queries.set("status:local", {
      data: { ...status([]), binary: { path: null, version: null, doltFound: false } },
      error: null,
    });
    render();
    expect(container.textContent).toContain("bd not found");
    expect(container.textContent).not.toContain("Beads is off");
  });

  it("says no project has a database yet, with a way to create one", () => {
    mocks.queries.set("status:local", {
      data: status([summary("p1", "web", "not-initialized"), summary("p2", "api", "off")]),
      error: null,
    });
    render();
    expect(container.textContent).toContain("No project has a Beads database yet");
    expect(container.textContent).not.toContain("web");
    act(() => button("Beads settings").click());
    expect(mocks.openSettings).toHaveBeenCalledWith(expect.anything(), "SettingsBeads");
  });

  it("lists a loaded project's ready beads with counts, and copies a bead's id on tap", () => {
    mocks.queries.set("status:local", {
      data: status([summary("p1", "web", "running"), summary("p2", "docs", "not-initialized")]),
      error: null,
    });
    mocks.queries.set("project:local:p1", {
      data: projectStatus("p1", [
        { id: "web-1", title: "Fix login", status: "open", priority: 0 } as never,
        { id: "web-2", title: "Polish header", status: "open", priority: 2 } as never,
      ]),
      error: null,
    });
    render();
    const text = container.textContent!;
    expect(text).toContain("web");
    expect(text).not.toContain("docs");
    expect(text).toContain("2 ready · 1 in progress");
    expect(text.indexOf("Fix login")).toBeLessThan(text.indexOf("Polish header"));
    expect(text).toContain("P0 · web-1");

    act(() => button("Fix login").click());
    expect(mocks.copy).toHaveBeenCalledWith("web-1", expect.anything());
    act(() => button("Open project").click());
    expect(mocks.navigate).toHaveBeenCalledWith("ProjectDashboard", {
      environmentId: "local",
      projectId: "p1",
    });
  });

  it("shows one project's failure beside another project's beads, and a slow one as loading", () => {
    mocks.queries.set("status:local", {
      data: status([
        summary("p1", "web", "running"),
        summary("p2", "api", "failed"),
        summary("p3", "slow", "stopped"),
      ]),
      error: null,
    });
    mocks.queries.set("project:local:p1", {
      data: projectStatus("p1", [{ id: "web-1", title: "Fix login", priority: 1 } as never]),
      error: null,
    });
    mocks.queries.set("project:local:p2", { data: null, error: "bd serve exited with code 1" });
    render();
    const sections = [...container.querySelectorAll("section")].map((s) => s.textContent!);
    expect(sections).toHaveLength(3);
    expect(sections[0]).toContain("Fix login");
    expect(sections[1]).toContain("Could not load beads");
    expect(sections[1]).toContain("bd serve exited with code 1");
    expect(sections[1]).not.toContain("No ready beads");
    expect(sections[2]).toContain("Loading beads…");
  });

  it("labels sections by environment when several are connected, and refreshes them all", () => {
    mocks.environments = [
      ...mocks.environments,
      {
        environmentId: "vps",
        environmentLabel: "VPS",
        isEnabled: true,
        connectionState: "connected",
      },
      {
        environmentId: "off",
        environmentLabel: "Off",
        isEnabled: true,
        connectionState: "disconnected",
      },
    ];
    mocks.queries.set("status:local", {
      data: status([summary("p1", "web", "running")]),
      error: null,
    });
    mocks.queries.set("status:vps", { data: status([], false), error: null });
    render();
    expect(container.textContent).toContain("web · Local");
    expect(container.textContent).toContain("VPS");
    expect(container.textContent).toContain("Beads is off");

    act(() => mocks.onRefresh!());
    expect(mocks.refreshed).toEqual(["status:local", "project:local:p1", "status:vps"]);
  });
});
