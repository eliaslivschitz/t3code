import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BeadsProjectStatus, BeadsThreadIssue } from "@t3tools/contracts/beads";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
} from "@t3tools/client-runtime/thread-message-jump";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { GitActionsControl } from "../GitActionsControl";
import { beadsPrimaryFor } from "./BeadsThreadControl";
import { ThreadBeadsPanel } from "./ThreadBeadsPanel";

const status: VcsStatusResult = {
  isRepo: true,
  hasPrimaryRemote: false,
  isDefaultRef: false,
  refName: "feature/beads",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [{ path: "a.txt", insertions: 1, deletions: 0 }],
    insertions: 1,
    deletions: 0,
  },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

const restart = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success" })));
const ownerAction = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success" })));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

vi.mock("~/state/use-atom-command", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/use-atom-command")>();
  return {
    ...actual,
    useAtomCommand: ((command, options) =>
      typeof options === "object" && options.label === "restart beads"
        ? restart
        : typeof options === "object" && options.label === "change a bead as the owner"
          ? ownerAction
          : actual.useAtomCommand(command, options)) as typeof actual.useAtomCommand,
  };
});

vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useEnvironmentSettings: () => true,
}));

let beadsStatus: BeadsProjectStatus | null = null;

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: beadsStatus ?? {
      ...status,
      sources: [],
      versionControlSystems: [],
      sourceControlProviders: [],
    },
    refresh: () => {},
  }),
}));

vi.mock("~/state/sourceControlActions", () => ({
  useGitStackedAction: () => ({ run: vi.fn() }),
  useSourceControlActionRunning: vi.fn(),
  useVcsInitAction: vi.fn(),
  useVcsPullAction: vi.fn(),
  useSourceControlPublishRepositoryAction: () => ({
    isAllowed: true,
    isPending: false,
    run: vi.fn(),
  }),
}));

const projectId = ProjectId.make("project:beads");
const beadsDir = "/repo/.beads";
const threadRef = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") };
const threadKey = scopedThreadKey(threadRef);
const fromLogin = MessageId.make("message:login-redirect");

const task = (
  fields: Omit<BeadsThreadIssue, "issueType" | "assignee" | "ownerCloses" | "waitingOwner"> & {
    readonly ownerCloses?: boolean;
  },
): BeadsThreadIssue => ({
  issueType: "task",
  assignee: null,
  ownerCloses: false,
  waitingOwner: false,
  ...fields,
});

/** A task row's name: its title, then its status and priority. The gap between them is not fixed. */
const taskRow = (title: string, status: string, priority: number) =>
  new RegExp(`${title}\\s*${status} · P${priority}`);

const tasks: ReadonlyArray<BeadsThreadIssue> = [
  task({
    id: "t3-a1",
    title: "Fix the login redirect",
    status: "in_progress",
    priority: 1,
    sourceMessageId: fromLogin,
  }),
  task({
    id: "t3-a2",
    title: "Add a regression test",
    status: "open",
    priority: 2,
    sourceMessageId: fromLogin,
  }),
  task({
    id: "t3-a3",
    title: "Write the release note",
    status: "blocked",
    priority: 3,
    sourceMessageId: null,
  }),
  task({
    id: "t3-a4",
    title: "Ship the login fix",
    status: "closed",
    priority: 2,
    sourceMessageId: fromLogin,
  }),
];

const running: BeadsProjectStatus = {
  projectId,
  state: "running",
  error: null,
  beadsDir,
  counts: null,
  ready: [],
  thread: [...tasks],
};

const threadControl = (beads: BeadsProjectStatus | null, onOpen = () => {}) => (
  <GitActionsControl
    threadRef={threadRef}
    target={{ key: "repo", cwd: "/repo", name: "Repo" }}
    showChanges={false}
    primary={beadsPrimaryFor(beads, onOpen, threadRef)}
  />
);

it("puts Beads in the main button and keeps every Git action one click away", async () => {
  const onOpen = vi.fn();
  await using _screen = await render(threadControl(running, onOpen));

  const beads = page.getByRole("button", { name: /^Beads/ });
  await expect.element(beads).toBeVisible();
  expect(beads.element().textContent).toBe("Beads 3 open");
  expect(page.getByRole("button", { name: "Commit", exact: true }).query()).toBeNull();

  await beads.click();
  expect(onOpen).toHaveBeenCalled();
  await expect
    .element(page.getByRole("menuitem", { name: /Fix the login redirect/ }))
    .toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Beads settings" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Refresh" }).click();

  await page.getByRole("button", { name: "Git action options" }).click();
  await expect.element(page.getByRole("group", { name: /Git.*feature\/beads/ })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Commit", exact: true })).toBeVisible();
});

it("lists this thread's tasks by status, with no issue id on screen", async () => {
  await using _screen = await render(threadControl(running));
  await page.getByRole("button", { name: /^Beads/ }).click();

  await expect.element(page.getByRole("group", { name: "This thread" })).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Done" })).toBeVisible();
  await expect
    .element(
      page.getByRole("menuitem", { name: taskRow("Fix the login redirect", "In progress", 1) }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: taskRow("Add a regression test", "Open", 2) }))
    .toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: taskRow("Write the release note", "Blocked", 3) }))
    .toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: taskRow("Ship the login fix", "Done", 2) }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("t3-a1");
});

it("opens the prompt a task came from without writing to the clipboard", async () => {
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  await using _screen = await render(threadControl(running));
  await page.getByRole("button", { name: /^Beads/ }).click();

  await page
    .getByRole("menuitem", { name: taskRow("Fix the login redirect", "In progress", 1) })
    .click();

  expect(pendingThreadMessageJump(threadKey)).toBe(fromLogin);
  expect(writeText).not.toHaveBeenCalled();
  finishThreadMessageJump(threadKey);
  writeText.mockRestore();
});

it("asks for the same prompt from every task one message made", async () => {
  await using _screen = await render(threadControl(running));

  await page.getByRole("button", { name: /^Beads/ }).click();
  await page
    .getByRole("menuitem", { name: taskRow("Fix the login redirect", "In progress", 1) })
    .click();
  expect(pendingThreadMessageJump(threadKey)).toBe(fromLogin);
  finishThreadMessageJump(threadKey);

  await page.getByRole("button", { name: /^Beads/ }).click();
  await page.getByRole("menuitem", { name: taskRow("Add a regression test", "Open", 2) }).click();
  expect(pendingThreadMessageJump(threadKey)).toBe(fromLogin);
  finishThreadMessageJump(threadKey);
});

it("disables a task whose source message is unknown", async () => {
  await using _screen = await render(threadControl(running));
  await page.getByRole("button", { name: /^Beads/ }).click();

  const blocked = page.getByRole("menuitem", {
    name: taskRow("Write the release note", "Blocked", 3),
  });
  await expect.element(blocked).toHaveAttribute("aria-disabled", "true");
  expect(pendingThreadMessageJump(threadKey)).toBeNull();
});

it("says so when this thread has made no tasks yet", async () => {
  await using _screen = await render(threadControl({ ...running, thread: [] }));
  const beads = page.getByRole("button", { name: /^Beads/ });
  await expect.element(beads).toBeVisible();
  expect(beads.element().textContent).toBe("Beads");

  await beads.click();
  await expect
    .element(page.getByRole("menuitem", { name: "No tasks from this thread yet" }))
    .toHaveAttribute("aria-disabled", "true");
});

it("shows a stopped Beads server in the button and restarts it from its menu", async () => {
  const onOpen = vi.fn();
  await using _screen = await render(
    threadControl(
      {
        projectId,
        state: "failed",
        error: "bd serve exited: dolt not found",
        beadsDir,
        counts: null,
        ready: [],
        thread: [],
      },
      onOpen,
    ),
  );
  const beads = page.getByRole("button", { name: /^Beads/ });
  await expect.element(beads).not.toHaveTextContent("open");
  await beads.click();
  await expect.element(page.getByText("Beads is not running")).toBeVisible();
  await expect.element(page.getByText("bd serve exited: dolt not found")).toBeVisible();

  await page.getByRole("menuitem", { name: /^Beads is not running/ }).click();
  expect(restart).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { projectId },
  });
  await vi.waitFor(() => expect(onOpen).toHaveBeenCalled());
});

it("names an embedded-mode database and opens its settings instead of a generic failure", async () => {
  await using screen = await render(
    threadControl({
      projectId,
      state: "embedded",
      error:
        "The Beads database in /repo/.beads uses embedded Dolt, and bd serve needs Dolt server mode.",
      beadsDir,
      counts: null,
      ready: [],
      thread: [],
    }),
  );
  await page.getByRole("button", { name: /^Beads/ }).click();
  await expect.element(page.getByText("Beads cannot open this database")).toBeVisible();

  await page.getByRole("menuitem", { name: "Beads cannot open this database" }).click();
  expect(screen.router?.state.location.pathname).toBe("/settings/beads");
});

it.each([
  ["a project without a database", { ...running, state: "not-initialized" as const }],
  ["a project whose Beads status is still loading", null],
  ["Beads turned off", { ...running, state: "off" as const }],
])("keeps the Git quick action primary for %s", async (_name, beads) => {
  await using _screen = await render(threadControl(beads));
  expect(page.getByRole("button", { name: /^Beads/ }).query()).toBeNull();
  await expect.element(page.getByRole("group", { name: "Git actions for Repo" })).toBeVisible();
});

it("closes a task only the owner closes from its own submenu", async () => {
  const onOpen = vi.fn();
  const voice = task({
    id: "t3-voice",
    title: "Live voice",
    status: "open",
    priority: 1,
    sourceMessageId: fromLogin,
    ownerCloses: true,
  });
  await using _screen = await render(threadControl({ ...running, thread: [voice] }, onOpen));
  await page.getByRole("button", { name: /^Beads/ }).click();
  await page.getByRole("menuitem", { name: /Live voice\s*Open · P1 · You close it/ }).hover();
  // Opening the menu already refreshes once; the close must refresh again.
  const refreshesBefore = onOpen.mock.calls.length;
  await page.getByRole("menuitem", { name: "Close task" }).click();
  expect(ownerAction).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { projectId, issueId: "t3-voice", action: "close" },
  });
  await vi.waitFor(() => expect(onOpen.mock.calls.length).toBeGreaterThan(refreshesBefore));
});

it("shows the same tasks docked in the right panel, with the owner's close and reopen", async () => {
  const mine = task({
    id: "t3-a5",
    title: "Decide the rollout",
    status: "open",
    priority: 1,
    sourceMessageId: fromLogin,
    ownerCloses: true,
  });
  beadsStatus = { ...running, thread: [...tasks, mine] };
  await using _screen = await render(
    <ThreadBeadsPanel threadRef={threadRef} projectId={projectId} />,
  );

  await expect
    .element(
      page.getByRole("button", { name: taskRow("Fix the login redirect", "In progress", 1) }),
    )
    .toBeVisible();
  await page.getByRole("button", { name: /Decide the rollout/ }).click();
  await page.getByRole("menuitem", { name: "Close task" }).click();
  expect(ownerAction).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: { projectId, issueId: "t3-a5", action: "close" },
  });
  beadsStatus = running;
});
