import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import { ProjectDirectoryScreen, ProjectDashboardScreen } from "./ProjectDashboardScreen";

const { dispatch, readPreview } = vi.hoisted(() => ({
  dispatch: vi.fn(),
  readPreview: vi.fn(() => ({ data: { sessions: [] } })),
}));
function body({ children }: { children?: ReactNode }) {
  return children;
}
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch }),
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock("react-native", () => ({
  View: body,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, description }: { label: string; description?: string }) => (
    <>
      {label}
      {description}
    </>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: body }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: body }));
let fieldChange: (value: string) => void;
vi.mock("../../components/ui/SearchField", () => ({
  SearchField: ({ onChangeText }: { onChangeText: (value: string) => void }) => {
    fieldChange = onChangeText;
    return <input aria-label="Search projects" />;
  },
}));
let directoryBar: Pick<AppBarProps, "menus" | "actions">;
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: (props: Pick<AppBarProps, "menus" | "actions"> & { children: ReactNode }) => {
    directoryBar = props;
    return props.children;
  },
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShells: () => [],
  useProjects: () => [
    {
      id: "a",
      environmentId: "local",
      title: "Alpha",
      workspaceRoot: "/work/alpha",
      createdAt: "2024-01-01",
    },
    {
      id: "z",
      environmentId: "local",
      title: "Zulu",
      workspaceRoot: "/work/bee",
      createdAt: "2025-01-01",
    },
  ],
}));
vi.mock("../../state/preview", () => ({ previewEnvironment: { list: readPreview } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) =>
    query ?? { data: null, error: null, isPending: false, refresh: () => undefined },
}));
vi.mock("../../state/session", () => ({
  useEnvironmentSessionState: () => ({
    data: { authenticated: true, sessionId: "device-session" },
  }),
  useEnvironmentScope: () => false,
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    projectDashboard: () => {
      const usage = {
        totalTokens: 12,
        inputTokens: 10,
        outputTokens: 2,
        cachedInputTokens: null,
        cacheCreationTokens: 0,
        reasoningTokens: null,
        completeTurns: 1,
        measuredTurns: 1,
        totalTurns: 2,
        pricedTurns: 2,
        costUsd: 3,
        reportedCostUsd: 1,
        estimatedCostUsd: 2,
      };
      const hours = { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 };
      return {
        data: {
          usage,
          hours,
          threads: [
            {
              threadId: "bb:old",
              title: "BB archive",
              source: "bb",
              archivedAt: null,
              usage,
              hours,
            },
            { threadId: "thread", title: "Selected thread", archivedAt: null, usage, hours },
          ],
        },
      };
    },
    scheduledTasksLive: () => ({ data: { tasks: [] } }),
  },
}));

it("reveals missing usage and mixed prices before opening a thread on its own environment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  async function press(label: string) {
    const button = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.startsWith(label),
    );
    expect(button).toBeDefined();
    await act(() => button!.click());
  }
  try {
    await act(() =>
      root.render(
        <ProjectDashboardScreen
          route={{
            params: { environmentId: "remote", projectId: "project" },
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("Approximately $3.00 (partial data)");
    expect(container.textContent).not.toContain("Reasoning tokens");
    await press("Token usage and cost");
    expect(container.textContent).toContain("Reasoning tokensUnavailable");
    expect(container.textContent).toContain("Cache creation0");
    expect(container.textContent).toContain("Reported cost$1.00");
    expect(container.textContent).toContain("Estimated cost$2.00");
    expect(readPreview).not.toHaveBeenCalled();
    await press("BB archive");
    expect(readPreview).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Open thread");
    await press("Selected thread");
    expect(readPreview).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { threadId: "thread" },
    });
    await press("Open thread");
    expect(dispatch).toHaveBeenCalledWith({
      name: "Thread",
      params: { environmentId: "remote", threadId: "thread" },
    });
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("filters and orders project rows from the directory app bar", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const titles = () => Array.from(container.querySelectorAll("button"), (row) => row.textContent);
  try {
    await act(() => root.render(<ProjectDirectoryScreen />));
    expect(titles()).toEqual(["Zulu", "Alpha"]);
    const byName = directoryBar.menus?.[0]?.items.find((item) => item.id === "name");
    if (!byName || !("onPress" in byName)) throw new Error("Missing name sort");
    await act(byName.onPress);
    expect(titles()).toEqual(["Alpha", "Zulu"]);
    expect(container.querySelector("input")).toBeNull();
    await act(() => directoryBar.actions?.[0]?.onPress());
    expect(container.querySelector("input")).not.toBeNull();
    await act(() => fieldChange("bee"));
    expect(titles()).toEqual(["Zulu"]);
    await act(() => directoryBar.actions?.[0]?.onPress());
    expect(container.querySelector("input")).toBeNull();
    expect(titles()).toEqual(["Alpha", "Zulu"]);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
