import {
  type BeadsProjectStatus,
  type BeadsThreadIssue,
  MessageId,
  ProjectId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { buildThreadBeadsMenu, type ThreadBeadsMenuLabels } from "./useThreadBeadsMenu";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
// The hook's data and navigation imports load React Native; the menu builder under test needs none of them.
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("gt-react-native", () => ({ useGT: () => () => "" }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => () => Promise.resolve() }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: () => {} }));
vi.mock("../../lib/scopedEntities", () => ({ scopedThreadKey: () => "" }));

const projectId = ProjectId.make("project:beads");
const fromLogin = MessageId.make("message:login-redirect");

const issue = (
  fields: Omit<BeadsThreadIssue, "issueType" | "assignee" | "ownerCloses"> & {
    readonly ownerCloses?: boolean;
  },
): BeadsThreadIssue => ({
  issueType: "task",
  assignee: null,
  ownerCloses: false,
  ...fields,
});

const threadIssues: ReadonlyArray<BeadsThreadIssue> = [
  issue({
    id: "t3-a1",
    title: "Fix the login redirect",
    status: "in_progress",
    priority: 1,
    sourceMessageId: fromLogin,
  }),
  issue({
    id: "t3-a2",
    title: "Add a regression test",
    status: "open",
    priority: 2,
    sourceMessageId: fromLogin,
  }),
  issue({
    id: "t3-a3",
    title: "Write the release note",
    status: "blocked",
    priority: 3,
    sourceMessageId: null,
  }),
  issue({
    id: "t3-a4",
    title: "Ship the login fix",
    status: "closed",
    priority: 2,
    sourceMessageId: fromLogin,
  }),
];

const running = (thread: ReadonlyArray<BeadsThreadIssue>): BeadsProjectStatus => ({
  projectId,
  state: "running",
  error: null,
  beadsDir: "/repo/.beads",
  counts: null,
  ready: [],
  thread: [...thread],
});

const labels: ThreadBeadsMenuLabels = {
  beads: "Beads",
  openCount: (count) => `${count} open`,
  thisThread: "This thread",
  noTasks: "No tasks from this thread yet",
  open: "Open",
  inProgress: "In progress",
  blocked: "Blocked",
  deferred: "Deferred",
  done: "Done",
  cannotOpen: "Beads cannot open this database",
  notRunning: "Beads is not running",
  startsLater: "It starts the next time a thread or agent uses it.",
  refresh: "Refresh",
  settings: "Beads settings",
  youClose: "You close it",
  goToPrompt: "Go to its prompt",
  closeTask: "Close task",
  reopenTask: "Reopen task",
  letAgentsClose: "Let agents close it",
};

const gitMenu: AppBarMenu = {
  title: "Git controls",
  icon: "arrow.triangle.branch",
  items: [
    { id: "git-status", title: "feature/beads", subtitle: "1 change", onPress: () => {} },
    { id: "git-commit", title: "Commit", onPress: () => {} },
  ],
};

function menuFor(
  status: BeadsProjectStatus,
  options: {
    readonly flattenSections?: boolean;
    readonly git?: AppBarMenu | null;
    readonly canClose?: boolean;
  } = {},
) {
  const onOwnerAction = vi.fn();
  const callbacks = {
    onOpenMessage: vi.fn(),
    onRefresh: vi.fn(),
    onSettings: vi.fn(),
    onRestart: vi.fn(),
    onOwnerAction: options.canClose === false ? null : onOwnerAction,
  };
  const menu = buildThreadBeadsMenu({
    status,
    gitMenu: options.git === undefined ? gitMenu : options.git,
    labels,
    flattenSections: options.flattenSections,
    ...callbacks,
  });
  return { menu, ...callbacks, onOwnerAction };
}

/** Every row at every depth, so a check cannot miss a row nested in a group. */
function rowsOf(items: ReadonlyArray<AppBarMenuItem>): ReadonlyArray<AppBarMenuItem> {
  return items.flatMap((item) => ("items" in item ? [item, ...rowsOf(item.items)] : [item]));
}

function itemById(items: ReadonlyArray<AppBarMenuItem>, id: string): AppBarMenuItem {
  const found = rowsOf(items).find((item) => item.id === id);
  if (found === undefined) throw new Error(`No row ${id}`);
  return found;
}

it("lists tasks, then Git, then the footer, with the open count on the button", () => {
  const { menu } = menuFor(running(threadIssues));
  expect(menu.items.map((item) => item.id)).toEqual([
    "beads-thread",
    "beads-done",
    "thread-git-submenu",
    "beads-footer",
  ]);
  expect(menu.status).toBe("3 open");
});

it("names no issue id in any subtitle", () => {
  const { menu } = menuFor(running(threadIssues));
  const subtitles = rowsOf(menu.items).flatMap((item) =>
    "subtitle" in item && item.subtitle !== undefined ? [item.subtitle] : [],
  );
  expect(subtitles).toContain("In progress · P1");
  expect(subtitles.some((subtitle) => subtitle.includes("t3-"))).toBe(false);
});

it("opens a task's prompt when pressed, and disables one with no source message", () => {
  const { menu, onOpenMessage } = menuFor(running(threadIssues));
  const task = itemById(menu.items, "beads-task:t3-a1");
  expect(task).toMatchObject({ disabled: false });
  if (!("onPress" in task)) throw new Error("A task is a row");
  task.onPress();
  expect(onOpenMessage).toHaveBeenCalledWith(fromLogin);

  expect(itemById(menu.items, "beads-task:t3-a3")).toMatchObject({ disabled: true });
});

it("gives task rows no icon", () => {
  const { menu } = menuFor(running(threadIssues));
  for (const id of ["beads-task:t3-a1", "beads-task:t3-a2", "beads-task:t3-a4"]) {
    expect(itemById(menu.items, id)).not.toHaveProperty("icon");
  }
});

it("labels each task with its status and priority", () => {
  const { menu } = menuFor(running(threadIssues));
  expect(itemById(menu.items, "beads-task:t3-a1")).toMatchObject({
    title: "Fix the login redirect",
    subtitle: "In progress · P1",
  });
  expect(itemById(menu.items, "beads-task:t3-a4")).toMatchObject({ subtitle: "Done · P2" });
});

it("on Android, shows This thread and Done as disabled headings over flat tasks", () => {
  const { menu } = menuFor(running(threadIssues), { flattenSections: true });
  expect(itemById(menu.items, "beads-thread-heading")).toMatchObject({
    title: "This thread",
    disabled: true,
  });
  expect(itemById(menu.items, "beads-done-heading")).toMatchObject({
    title: "Done",
    disabled: true,
  });
  expect(menu.items.map((item) => item.id)).not.toContain("beads-thread");
  expect(menu.items.map((item) => item.id)).not.toContain("beads-done");
  expect(itemById(menu.items, "beads-task:t3-a1")).toBeDefined();
});

it("nests Git as one row titled with its branch and state", () => {
  const { menu } = menuFor(running(threadIssues));
  expect(itemById(menu.items, "thread-git-submenu")).toMatchObject({
    title: "Git controls · feature/beads · 1 change",
    items: gitMenu.items,
  });
});

it("keeps Refresh and Settings together in a quiet footer", () => {
  const { menu, onRefresh, onSettings } = menuFor(running(threadIssues));
  const footer = itemById(menu.items, "beads-footer");
  expect(footer).toMatchObject({ inline: true });
  if (!("items" in footer)) throw new Error("The footer holds rows");
  expect(footer.items.map((item) => item.id)).toEqual(["beads-refresh", "beads-settings"]);
  const [refresh, settings] = footer.items;
  if (refresh === undefined || settings === undefined || !("onPress" in refresh)) {
    throw new Error("The footer rows are pressable");
  }
  if (!("onPress" in settings)) throw new Error("The settings row is pressable");
  refresh.onPress();
  settings.onPress();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onSettings).toHaveBeenCalledOnce();
});

it("says so in a disabled row when this thread has made no tasks yet", () => {
  const { menu } = menuFor(running([]));
  expect(itemById(menu.items, "beads-empty")).toMatchObject({
    title: "No tasks from this thread yet",
    disabled: true,
  });
  expect(menu.status).toBe("Beads");
});

it("shows a stopped Beads with its error, and restarts it when pressed", () => {
  const { menu, onRestart } = menuFor({
    ...running([]),
    state: "failed",
    error: "bd serve exited: dolt not found",
  });
  const down = itemById(menu.items, "beads-down");
  expect(down).toMatchObject({
    title: "Beads is not running",
    subtitle: "bd serve exited: dolt not found",
  });
  if (!("onPress" in down)) throw new Error("The down row is pressable");
  down.onPress();
  expect(onRestart).toHaveBeenCalledOnce();
});

it("names an embedded database and opens Beads settings from it", () => {
  const { menu, onSettings, onRestart } = menuFor({
    ...running([]),
    state: "embedded",
    error: "uses embedded Dolt",
  });
  const down = itemById(menu.items, "beads-down");
  expect(down).toMatchObject({ title: "Beads cannot open this database" });
  if (!("onPress" in down)) throw new Error("The down row is pressable");
  down.onPress();
  expect(onSettings).toHaveBeenCalledOnce();
  expect(onRestart).not.toHaveBeenCalled();
});

it("gives a task only the owner closes its prompt and a close, and a closed one a reopen", () => {
  const voice = issue({
    id: "t3-voice",
    title: "Live voice",
    status: "open",
    priority: 1,
    sourceMessageId: fromLogin,
    ownerCloses: true,
  });
  const done = { ...voice, id: "t3-voice-old", status: "closed" };
  const { menu, onOpenMessage, onOwnerAction } = menuFor(running([voice, done]));
  const row = itemById(menu.items, "beads-task:t3-voice");
  expect(row.title).toBe("Live voice · Open · P1 · You close it");
  const prompt = itemById(menu.items, "beads-task:t3-voice:prompt");
  const close = itemById(menu.items, "beads-task:t3-voice:close");
  expect(close.title).toBe("Close task");
  if ("onPress" in prompt) prompt.onPress();
  if ("onPress" in close) close.onPress();
  expect(onOpenMessage).toHaveBeenCalledWith(fromLogin);
  expect(onOwnerAction).toHaveBeenCalledWith(voice, "close");
  const reopen = itemById(menu.items, "beads-task:t3-voice-old:reopen");
  const release = itemById(menu.items, "beads-task:t3-voice:release");
  if ("onPress" in reopen) reopen.onPress();
  if ("onPress" in release) release.onPress();
  expect(onOwnerAction).toHaveBeenCalledWith(done, "reopen");
  expect(onOwnerAction).toHaveBeenCalledWith(voice, "release");
  expect(itemById(menu.items, "beads-task:t3-voice-old:reopen").title).toBe("Reopen task");
});

it("keeps an owner-closes task a plain row for a client that may not close it", () => {
  const voice = issue({
    id: "t3-voice",
    title: "Live voice",
    status: "open",
    priority: 1,
    sourceMessageId: fromLogin,
    ownerCloses: true,
  });
  const { menu } = menuFor(running([voice]), { canClose: false });
  const row = itemById(menu.items, "beads-task:t3-voice");
  expect("items" in row).toBe(false);
  expect(row).toMatchObject({ subtitle: "Open · P1 · You close it" });
});
