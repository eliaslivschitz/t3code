import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BeadsProjectStatus,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { GitActionsControl } from "../GitActionsControl";
import { beadsPrimaryFor } from "./BeadsThreadControl";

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

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { ...status, sources: [], versionControlSystems: [], sourceControlProviders: [] },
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
const running: BeadsProjectStatus = {
  projectId,
  state: "running",
  error: null,
  beadsDir,
  counts: { ready: 2, inProgress: 1 },
  ready: [
    {
      id: "t3-a1",
      title: "Fix the login redirect",
      status: "open",
      priority: 1,
      issueType: "bug",
      assignee: null,
    },
  ],
};

const threadControl = (beads: BeadsProjectStatus | null, onOpen = () => {}) => (
  <GitActionsControl
    threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
    target={{ key: "repo", cwd: "/repo", name: "Repo" }}
    showChanges={false}
    primary={beadsPrimaryFor(beads, onOpen)}
  />
);

it("puts Beads in the main button and keeps every Git action one click away", async () => {
  const onOpen = vi.fn();
  await using _screen = await render(threadControl(running, onOpen));

  const beads = page.getByRole("button", { name: /^Beads/ });
  await expect.element(beads).toBeVisible();
  expect(beads.element().textContent).toBe("Beads 2 ready · 1 active");
  expect(page.getByRole("button", { name: "Commit", exact: true }).query()).toBeNull();

  await beads.click();
  expect(onOpen).toHaveBeenCalled();
  await expect
    .element(page.getByRole("menuitem", { name: /Fix the login redirect/ }))
    .toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Beads settings" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Refresh" }).click();

  await page.getByRole("button", { name: "Git action options" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Commit", exact: true })).toBeVisible();
});

it("shows a stopped Beads server in the button and its menu", async () => {
  await using _screen = await render(
    threadControl({
      projectId,
      state: "failed",
      error: "bd serve exited: dolt not found",
      beadsDir,
      counts: null,
      ready: [],
    }),
  );
  const beads = page.getByRole("button", { name: /^Beads/ });
  await expect.element(beads).not.toHaveTextContent("ready");
  await beads.click();
  await expect.element(page.getByText("Beads is not running")).toBeVisible();
  await expect.element(page.getByText("bd serve exited: dolt not found")).toBeVisible();
});

it("names an embedded-mode database instead of a generic failure", async () => {
  await using _screen = await render(
    threadControl({
      projectId,
      state: "embedded",
      error:
        "The Beads database in /repo/.beads uses embedded Dolt, and bd serve needs Dolt server mode.",
      beadsDir,
      counts: null,
      ready: [],
    }),
  );
  await page.getByRole("button", { name: /^Beads/ }).click();
  await expect.element(page.getByText("Beads cannot open this database")).toBeVisible();
  await expect.element(page.getByText(/uses embedded Dolt/)).toBeVisible();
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
