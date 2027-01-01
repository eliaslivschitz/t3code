import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { THREAD_TOPIC_MAX_LENGTH } from "@t3tools/shared/projectDashboardCopy";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import { ProjectDashboardScreen, ProjectPickerDirectory } from "./ProjectDashboardScreen";
import { ProjectDirectoryScreen } from "./ProjectDirectoryScreen";

// The real project atoms import the native connection runtime, which this jsdom file does not load.
vi.mock("../../state/projects", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    projectEnvironment: {
      organizingTopics: () => Atom.make(false),
      organizeTopics: { label: "organize" },
      setThreadTopic: { label: "move" },
      renameTopic: { label: "rename" },
      readFile: () => null,
    },
  };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: {
      markedThreadsAtom: Atom.make([]),
      standingThreadsAtom: Atom.make([]),
    },
    threadEnvironment: { setSettingsThread: { label: "move thread" } },
  };
});
const {
  dispatch,
  readPreview,
  selectTab,
  visit,
  scopes,
  prompt,
  alert,
  sheet,
  rename,
  editTask,
  scheduled,
  stored,
  tasks,
  newThread,
} = vi.hoisted(() => ({
  newThread: vi.fn(),
  dispatch: vi.fn(),
  readPreview: vi.fn(() => ({ data: { sessions: [] } })),
  selectTab: vi.fn(),
  visit: vi.fn(() => null as string | null),
  scopes: { operate: false },
  prompt: vi.fn(),
  alert: vi.fn(),
  sheet: vi.fn(),
  rename: vi.fn(() => Promise.resolve()),
  editTask: vi.fn(),
  scheduled: {
    tasks: [] as Array<{ id: string; title: string; projectId: string; enabled: boolean }>,
  },
  stored: new Map<string, string>(),
  tasks: {
    projectId: "project",
    state: "running",
    error: null,
    truncated: false,
    branchesError: null,
    closedError: null,
    tasks: [
      {
        id: "t3-a1",
        title: "Branch links",
        status: "closed",
        priority: 1,
        issueType: "task",
        assignee: null,
        ownerCloses: false,
        waitingOwner: false,
      },
    ],
    branches: [
      { branch: "feat/open", state: "open", abandonReason: null },
      { branch: "feat/old", state: "abandoned", abandonReason: "superseded" },
    ].map((link) => ({
      ...link,
      issueId: "t3-a1",
      linkedAt: "2026-12-14T00:00:00.000Z",
      linkedByThreadId: null,
    })),
  },
}));
// The real store opens SQLite through Expo, which this jsdom file does not load.
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      stored.set(key, value);
    },
  },
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) =>
    options.map((option) => (
      <button key={option.value} onClick={() => onSelect(option.value)}>
        {option.label}
      </button>
    )),
}));
function body({ children }: { children?: ReactNode }) {
  return children;
}
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch }),
  useIsFocused: () => true,
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock("react-native", () => ({
  View: body,
  ScrollView: body,
  // React Native hands a press to the innermost pressable only.
  Pressable: ({
    children,
    onPress,
    accessible,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessible?: boolean;
    accessibilityLabel?: string;
  }) =>
    accessible === false ? (
      <div onClick={onPress}>{children}</div>
    ) : (
      <button
        aria-label={accessibilityLabel}
        onClick={(event) => {
          event.stopPropagation();
          onPress();
        }}
      >
        {children}
      </button>
    ),
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  Alert: { prompt, alert },
  ActionSheetIOS: { showActionSheetWithOptions: sheet },
}));
vi.mock("../../state/workspace", () => ({
  useWorkspaceState: () => ({
    environments: [
      { environmentId: "remote", environmentLabel: "Remote box", connectionState: "connected" },
    ],
  }),
}));
vi.mock("../settings/scheduled-task-editor-state", () => ({
  startScheduledTaskEditor: editTask,
}));
vi.mock("../settings/scheduledTaskDraft", () => ({
  editDraft: (task: { id: string }) => ({ task }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { label: string }) =>
    command.label === "rename" ? rename : () => Promise.resolve(),
}));
vi.mock("../../components/ui/Chip", () => ({
  Chip: ({
    label,
    detail,
    onPress,
    selected,
  }: {
    label: string;
    detail?: string;
    onPress?: () => void;
    selected?: boolean;
  }) => (
    <button aria-pressed={selected || undefined} onClick={onPress}>
      {label}
      {detail}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => selectTab,
}));
vi.mock("./projectHeader", () => ({
  useOpenProjectCheckout: () => vi.fn(),
  useProjectHeaderData: () => ({
    checkouts: [],
    repo: { branch: "main" },
    openPullRequests: [],
    worktreeCount: 0,
    subtitle: "Remote box · main",
  }),
  useNewProjectThread: () => newThread,
  useProjectThreadFilter: () => null,
  projectHeaderActions: (
    labels: { newThread: string; projectSettings: string },
    onNewThread: () => void,
    onSettings: () => void,
  ) => [
    { icon: "plus", accessibilityLabel: labels.newThread, onPress: onNewThread },
    { icon: "gearshape", accessibilityLabel: labels.projectSettings, onPress: onSettings },
  ],
}));
vi.mock("./ProjectsFleetStrip", () => ({ ProjectsFleetStrip: () => null }));
vi.mock("./projectVisitStore", () => ({
  useMobileProjectVisitBaseline: () => visit(),
  MobileProjectVisitRecorder: () => null,
}));
vi.mock("./ProjectOpenWaMcpSection", () => ({
  ProjectSettingsSheet: ({
    open,
    topics,
  }: {
    open: boolean;
    topics?: { onExpandAll: () => void; onCollapseAll: () => void };
  }) =>
    open ? (
      <div>
        Settings sheet
        {topics ? (
          <>
            <button onClick={topics.onExpandAll}>Expand all topics</button>
            <button onClick={topics.onCollapseAll}>Collapse all topics</button>
          </>
        ) : null}
      </div>
    ) : null,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({
    label,
    description,
    detail,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    label: string;
    description?: string;
    detail?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      data-description={description}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
      {detail}
    </button>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    detail,
  }: {
    label: string;
    description?: string;
    detail?: string;
  }) => (
    <span data-row={label} data-description={description} data-detail={detail}>
      {label}
      {description}
    </span>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({
    title,
    children,
    hidden,
  }: {
    title?: string;
    children?: ReactNode;
    hidden?: boolean;
  }) =>
    hidden ? null : (
      <>
        {title}
        {children}
      </>
    ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: body }));
vi.mock("../../components/ui/SemanticZoomPinchContainer", () => ({
  SemanticZoomPinchContainer: body,
}));
vi.mock("./useProjectDirectoryDensity", () => ({
  useProjectDirectoryDensityPreference: () => ["full", vi.fn()] as const,
}));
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
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShells: () => [],
  useEnvironmentServerConfig: () => null,
  useEnvironmentSupportsStandingThreads: () => true,
  useProjects: () => [
    {
      id: "a",
      environmentId: "local",
      title: "Alpha",
      workspaceRoot: "/work/alpha",
      createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      scripts: [],
    },
    {
      id: "z",
      environmentId: "local",
      title: "Zulu",
      workspaceRoot: "/work/bee",
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      scripts: [],
    },
  ],
}));
vi.mock("../../state/project-grouping", () => ({
  useMobileProjectGroupingSettings: () => ({
    sidebarProjectGroupingMode: "separate",
    sidebarProjectGroupingOverrides: {},
  }),
}));
vi.mock("./projectDirectoryFilter", () => ({
  useProjectDirectoryThreadFilter: () => ({
    activeTitle: null,
    canRestore: false,
    isSelected: () => false,
    select: () => undefined,
    clear: () => undefined,
    restore: () => undefined,
  }),
}));
vi.mock("../../state/preview", () => ({ previewEnvironment: { list: readPreview } }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) =>
    query ?? { data: null, error: null, isPending: false, refresh: () => undefined },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => null },
  useEnvironmentSessionState: () => ({
    data: { authenticated: true, sessionId: "device-session" },
  }),
  useEnvironmentScope: (_: string, scope: string) =>
    scope === "orchestration:operate" && scopes.operate,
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
              threadId: "settled",
              title: "Settled thread",
              settled: true,
              archivedAt: null,
              updatedAt: "2026-08-01T00:00:00.000Z",
              usage,
              hours,
            },
            {
              threadId: "thread",
              title: "Selected thread",
              topic: "Billing",
              archivedAt: null,
              updatedAt: "2026-08-02T00:00:00.000Z",
              usage,
              hours,
            },
            {
              threadId: "archived",
              title: "Archived thread",
              topic: "Billing",
              archivedAt: "2026-07-02T00:00:00.000Z",
              updatedAt: "2026-07-02T00:00:00.000Z",
              usage,
              hours,
            },
          ],
        },
      };
    },
    scheduledTasksLive: () => ({ data: scheduled }),
    beadsTasks: () => ({ data: tasks, error: null, isPending: false, refresh: () => undefined }),
    beadsBranchAction: { label: "branch" },
    beadsOwnerAction: { label: "owner" },
  },
}));

it("hides usage metrics, opens project settings behind the gear action, and opens threads on their own environment", async () => {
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
    expect(container.textContent).not.toContain("Token usage and cost");
    expect(container.textContent).not.toContain("Settings sheet");
    // The bar offers a new draft thread for the project, then its settings.
    expect(directoryBar.actions?.map((action) => action.icon)).toEqual(["plus", "gearshape"]);
    await act(() => directoryBar.actions?.[0]?.onPress());
    expect(newThread).toHaveBeenCalledTimes(1);
    await act(() => directoryBar.actions?.[1]?.onPress());
    expect(container.textContent).toContain("Settings sheet");
    expect(readPreview).not.toHaveBeenCalled();
    // Status reads under the title, never pinned across from it.
    const live = container.querySelector('[data-row="Selected thread"]');
    expect(live?.getAttribute("data-detail")).toBeNull();
    expect(live?.getAttribute("data-description")).toContain("Open");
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
    // An archived thread still opens, but never asks for a browser preview.
    await press("Archived thread");
    await press("Open thread");
    expect(dispatch).toHaveBeenLastCalledWith({
      name: "Thread",
      params: { environmentId: "remote", threadId: "archived" },
    });
    expect(readPreview).not.toHaveBeenCalledWith({
      environmentId: "remote",
      input: { threadId: "archived" },
    });
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows the since-visit strip when this session still has an earlier stamp", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  visit.mockReturnValue("2026-01-01T00:00:00.000Z");
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <ProjectDashboardScreen
          route={{ params: { environmentId: "remote", projectId: "project" } }}
        />,
      ),
    );
    expect(container.textContent).toContain("Since your last visit");
    expect(container.textContent).toContain("Updated");
    expect(container.textContent).toContain("Selected thread");
    // Lane and topic filters are gone; every topic opens or closes at once from project settings.
    const buttons = () => [...container.querySelectorAll("button")].map((node) => node.textContent);
    expect(buttons().some((label) => label?.startsWith("Open"))).toBe(false);
    await act(() => directoryBar.actions?.[1]?.onPress());
    expect(buttons()).toEqual(expect.arrayContaining(["Expand all topics", "Collapse all topics"]));
  } finally {
    visit.mockReturnValue(null);
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("hides topics without open threads behind the open chip and opens the pulse drawers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const press = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.startsWith(label),
    );
    expect(button).toBeDefined();
    await act(() => button!.click());
  };
  try {
    await act(() =>
      root.render(
        <ProjectDashboardScreen
          route={{ params: { environmentId: "remote", projectId: "project" } }}
        />,
      ),
    );
    expect(container.textContent).toContain("Settled thread");
    // The one open thread keeps Billing; Other holds only a settled one.
    await press("1open");
    expect(container.textContent).not.toContain("Settled thread");
    expect(container.textContent).toContain("Billing");
    await press("1open");
    expect(container.textContent).toContain("Settled thread");
    await press("0Needs you");
    expect(container.textContent).toContain("Nothing waiting on you");
    await press("0Needs you");
    expect(container.textContent).not.toContain("Nothing waiting on you");
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("preserves picker order and selects the displayed project's environment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSelect = vi.fn();
  const rows = ["Zulu", "Alpha"].map((environmentLabel) => ({
    title: "Shared repository",
    environmentLabel,
    project: {
      id: ProjectId.make("same-id"),
      environmentId: EnvironmentId.make(environmentLabel),
      title: "Repository",
      workspaceRoot: "/work/repo",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  }));
  const render = (disabled: boolean) =>
    act(() =>
      root.render(<ProjectPickerDirectory rows={rows} onSelect={onSelect} disabled={disabled} />),
    );
  try {
    await render(true);
    const [first, second] = container.querySelectorAll("button");
    expect([
      first?.getAttribute("data-description"),
      second?.getAttribute("data-description"),
    ]).toEqual(["Zulu · /work/repo", "Alpha · /work/repo"]);
    expect(first?.disabled).toBe(true);
    await act(() => first!.click());
    expect(onSelect).not.toHaveBeenCalled();
    await render(false);
    await act(() => second!.click());
    expect(onSelect).toHaveBeenCalledWith(rows[1]?.project);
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
    await act(() => directoryBar.actions?.at(-1)?.onPress());
    expect(container.querySelector("input")).not.toBeNull();
    await act(() => fieldChange("bee"));
    expect(titles()).toEqual(["Zulu"]);
    await act(() => directoryBar.actions?.at(-1)?.onPress());
    expect(container.querySelector("input")).toBeNull();
    expect(titles()).toEqual(["Alpha", "Zulu"]);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("renames a topic from its own button, refuses names the server rejects, and hides empty tasks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scopes.operate = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <ProjectDashboardScreen
          route={{ params: { environmentId: "remote", projectId: "project" } }}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Scheduled tasks");
    expect(
      container.querySelector('button[aria-label^="Rename topic"][aria-label*="Other"]'),
    ).toBeNull();
    const renameButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Rename topic \u2068Billing\u2069"]',
    );
    expect(renameButton?.textContent).toBe("Rename");
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Billing"]');
    expect(toggle?.contains(renameButton)).toBe(false);
    await act(() => renameButton!.click());
    expect(prompt).toHaveBeenCalledOnce();
    const [, , actions] = prompt.mock.calls[0] as unknown as [
      string,
      undefined,
      ReadonlyArray<{ onPress?: (value?: string) => void }>,
    ];
    const confirm = actions[1]!.onPress!;
    const tooLong = "x".repeat(THREAD_TOPIC_MAX_LENGTH + 1);
    await act(() => confirm(tooLong));
    expect(alert).toHaveBeenLastCalledWith(
      "Rename topic",
      "Enter a topic name of up to 58 characters on one line.",
      [expect.objectContaining({ text: "OK" })],
    );
    const [, , buttons] = alert.mock.lastCall as unknown as [
      string,
      string,
      ReadonlyArray<{ onPress?: () => void }>,
    ];
    // OK reopens the prompt with what the reader typed, so the draft is not lost.
    await act(() => buttons[0]!.onPress!());
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.lastCall?.[4]).toBe(tooLong);
    await act(() => confirm("two\u0007bell"));
    expect(alert).toHaveBeenCalledTimes(2);
    expect(rename).not.toHaveBeenCalled();
    await act(() => confirm("   "));
    expect(alert).toHaveBeenCalledTimes(2);
    await act(() => confirm("  Payments "));
    expect(rename).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { projectId: "project", from: "Billing", to: "Payments" },
    });
  } finally {
    scopes.operate = false;
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("opens a project's scheduled task in the task editor", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scheduled.tasks = [
    { id: "task-1", title: "Nightly digest", projectId: "project", enabled: false },
    { id: "task-2", title: "Elsewhere", projectId: "other", enabled: true },
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <ProjectDashboardScreen
          route={{ params: { environmentId: "remote", projectId: "project" } }}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Elsewhere");
    const task = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Nightly digest",
    );
    expect(task?.getAttribute("data-description")).toBe("Paused");
    await act(() => task!.click());
    expect(editTask).toHaveBeenCalledWith({
      environmentId: "remote",
      environmentLabel: "Remote box",
      draft: { task: scheduled.tasks[0] },
    });
    expect(dispatch).toHaveBeenLastCalledWith({ name: "SettingsScheduledTaskEdit" });
  } finally {
    scheduled.tasks = [];
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers Abandon and Restore in the tasks view only to a client that may operate", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const labels = () => [...container.querySelectorAll("button")].map((node) => node.textContent);
  async function press(label: string) {
    const button = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.startsWith(label),
    );
    expect(button).toBeDefined();
    await act(() => button!.click());
  }
  try {
    for (const operate of [false, true]) {
      scopes.operate = operate;
      await act(() =>
        root.render(
          <ProjectDashboardScreen
            key={String(operate)}
            route={{ params: { environmentId: "remote", projectId: "project" } }}
          />,
        ),
      );
      await press("Tasks");
      expect(container.textContent).not.toContain("Selected thread");
      await press("Branch links");
      expect(container.textContent).toContain("feat/open");
      expect(container.textContent).toContain("superseded");
      expect(labels().includes("Abandon")).toBe(operate);
      expect(labels().includes("Restore")).toBe(operate);
    }
  } finally {
    scopes.operate = false;
    stored.clear();
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
