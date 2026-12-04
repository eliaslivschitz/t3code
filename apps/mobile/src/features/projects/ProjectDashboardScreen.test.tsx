import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ProjectDashboardScreen } from "./ProjectDashboardScreen";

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
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: body }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/preview", () => ({ previewEnvironment: { list: readPreview } }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: (query: unknown) => query }));
vi.mock("../../state/session", () => ({
  useEnvironmentSessionState: () => ({
    data: { authenticated: true, sessionId: "device-session" },
  }),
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
