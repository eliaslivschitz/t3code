import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BeadsProjectTasks } from "@t3tools/contracts/beads";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  ProjectTasksDom,
  type ProjectDirectoryDensity,
  type ProjectDirectorySort,
  type ProjectWorkView,
} from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { projectTaskLabels } from "@t3tools/shared/projectTasksCopy";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useState, type ComponentProps } from "react";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

const quietHours = { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 };
const quietUsage = {
  totalTokens: 0,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  totalTurns: 0,
  measuredTurns: 0,
  completeTurns: 0,
  pricedTurns: 0,
  costUsd: null,
  reportedCostUsd: null,
  estimatedCostUsd: null,
};

function dashboardThread(threadId: string, title: string, topic: string | null = null) {
  return {
    threadId: ThreadId.make(threadId),
    title,
    topic,
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    usage: quietUsage,
    hours: quietHours,
  };
}

const settled = { state: "settled" as const, note: null };

type Props = ComponentProps<typeof ProjectDashboardDom>;

function dashboard(threads: ProjectDashboard["threads"], extras: Partial<Props> = {}) {
  return (
    <ProjectDashboardDom
      title="Workspace"
      environmentLabel="Local"
      data={{ usage: quietUsage, hours: quietHours, threads }}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mSource)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      showUsage
      onToggleUsage={vi.fn()}
      renderLink={(target, children, className) => (
        <a className={className} href={"#" + target.threadId}>
          {children}
        </a>
      )}
      {...extras}
    />
  );
}

it("starts with every topic closed and opens one from its row", async () => {
  await using screen = await render(
    dashboard([dashboardThread("one", "Build installer", "Android")]),
  );
  const row = screen.getByRole("button", { name: /^Android/ });
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
  await row.click();
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(screen.getByRole("link", { name: /Build installer/ }))
    .toHaveAttribute("href", "#one");
  await row.click();
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
});

it("lists only the open threads of a topic while still counting the settled ones", async () => {
  await using screen = await render(
    dashboard(
      [
        dashboardThread("open", "Open work", "App"),
        dashboardThread("done", "Finished work", "App"),
        dashboardThread("old", "Old work", "Archive"),
        dashboardThread("older", "Older work", "Archive"),
      ],
      { marks: { done: settled, old: settled, older: settled } },
    ),
  );
  const app = screen.getByRole("button", { name: /^App/ });
  expect(app.element().textContent).toMatch(/1 open · 1 settled/);
  await app.click();
  await expect.element(screen.getByRole("link", { name: /Open work/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Finished work/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Archive/ }).click();
  await expect.element(screen.getByRole("link", { name: /Old work.*Settled/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Older work/ })).toBeVisible();
});

it("draws thread rows as plain rows when the host renders links as buttons", async () => {
  await using screen = await render(
    dashboard([dashboardThread("one", "Billing notes", "Billing")], {
      renderLink: (_target, children, className) => (
        <button type="button" className={className}>
          {children}
        </button>
      ),
    }),
  );
  await screen.getByRole("button", { name: /^Billing (?!notes)/ }).click();
  await expect.element(screen.getByRole("button", { name: /Billing notes/ })).toBeVisible();
  const style = getComputedStyle(document.querySelector<HTMLElement>(".pd-thread-row")!);
  expect([style.borderTopWidth, style.paddingInlineStart, style.textAlign]).toEqual([
    "0px",
    "0px",
    "start",
  ]);
});

it("says what is missing while the full read is pending, without inventing a share", async () => {
  const threads = [dashboardThread("one", "Only thread", "App")];
  await using screen = await render(dashboard(threads, { detailPending: true }));
  await expect.element(screen.getByText("Not loaded")).toBeVisible();
  expect(screen.getByRole("button", { name: /^App/ }).element().textContent).toMatch(
    /more not loaded/,
  );
  expect(screen.container.textContent).not.toContain("%");
  await screen.rerender(dashboard(threads));
  await expect.element(screen.getByText("Not loaded")).not.toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("more not loaded");
});

it("shows the project's own total, which its rows do not add up to, and flags a partial price", async () => {
  const threads = [
    {
      ...dashboardThread("one", "One", "App"),
      usage: { ...quietUsage, totalTokens: 500, costUsd: 0.1, estimatedCostUsd: 0.1 },
    },
  ];
  const usage = {
    ...quietUsage,
    totalTokens: 1600,
    totalTurns: 3,
    measuredTurns: 3,
    pricedTurns: 3,
    costUsd: 0.5,
    estimatedCostUsd: 0.5,
  };
  const totals = (change: Partial<ProjectDashboard["usage"]>) =>
    dashboard(threads, { data: { usage: { ...usage, ...change }, hours: quietHours, threads } });
  // A free model reports a cost of zero, and the rest of the total is still an estimate.
  await using screen = await render(totals({ reportedCostUsd: 0 }));
  const line = () => document.querySelector(".pd-totals")?.textContent;
  expect(line()).toBe("1.6K tokens · ~$0.50");
  // What the provider reported counts in the total, and a total with no estimate has no mark.
  await screen.rerender(totals({ costUsd: 0.75, reportedCostUsd: 0.25 }));
  expect(line()).toBe("1.6K tokens · ~$0.75");
  await screen.rerender(totals({ reportedCostUsd: 0.5, estimatedCostUsd: null }));
  expect(line()).toBe("1.6K tokens · $0.50");
  await screen.rerender(totals({ pricedTurns: 2 }));
  expect(line()).toBe("1.6K tokens · ~$0.50 (partial)");
  await screen.rerender(dashboard(threads));
  expect(line()).toBeUndefined();
});

it("keeps the settings button in the heading of a full page", async () => {
  const onOpenSettings = vi.fn();
  await using screen = await render(dashboard([], { onOpenSettings }));
  await screen.getByRole("button", { name: "Project settings" }).click();
  expect(onOpenSettings).toHaveBeenCalledOnce();
});

it("opens a quiet page straight on the pulse strip with no heading or header buttons", async () => {
  await using screen = await render(
    dashboard([dashboardThread("one", "Build installer", "App")], {
      quiet: true,
      status: "Disconnected",
      onOpenSettings: vi.fn(),
    }),
  );
  expect(document.querySelector("h1, .pd-heading, .pd-refresh")).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Project settings" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Disconnected")).toBeVisible();
  expect(document.querySelector(".pd-pulse-strip")).not.toBeNull();
});

const needsYouMark = { state: "input" as const, note: null };
const workingMark = { state: "working" as const, note: null };

it("toggles a focused drawer from each pulse tile", async () => {
  const fresh = "2099-01-01T00:00:00.000Z";
  const recent = (id: string, title: string) => ({
    ...dashboardThread(id, title, "App"),
    updatedAt: fresh,
  });
  await using screen = await render(
    dashboard(
      [recent("ask", "Needs a reply"), recent("run", "Busy build"), recent("fin", "Done")],
      {
        quiet: true,
        marks: { ask: needsYouMark, run: workingMark, fin: settled },
        openPullRequests: [{ threadId: "run", number: 42, title: "Ship the page", state: "open" }],
      },
    ),
  );
  const tile = (name: RegExp) => screen.getByRole("button", { name, pressed: false });
  await tile(/^Needs you/).click();
  await expect.element(screen.getByRole("link", { name: /Needs a reply/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Busy build/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Running/ }).click();
  await expect.element(screen.getByRole("link", { name: /Busy build/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Needs a reply/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Open PRs/ }).click();
  await expect.element(screen.getByRole("link", { name: /Ship the page/ })).toBeVisible();
  const settledTile = screen.getByRole("button", { name: /^7d settled/ });
  await settledTile.click();
  await expect.element(settledTile).toHaveAttribute("aria-pressed", "true");
  expect(document.querySelector(".pd-live-box")).not.toBeNull();
  await settledTile.click();
  await expect.element(settledTile).toHaveAttribute("aria-pressed", "false");
  expect(document.querySelector('.pd-live-box[data-open="true"]')).toBeNull();
});

it("hides all-settled topics behind the open chip and restores them with Show all", async () => {
  await using screen = await render(
    dashboard(
      [
        dashboardThread("live", "Live work", "Active"),
        dashboardThread("old", "Old work", "Archive"),
      ],
      { quiet: true, marks: { old: settled } },
    ),
  );
  const chip = screen.getByRole("button", { name: /^1 open/ });
  await expect.element(screen.getByRole("button", { name: /^Archive/ })).toBeVisible();
  await chip.click();
  await expect.element(screen.getByRole("button", { name: /^Archive/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /^Active/ })).toBeVisible();
  await chip.click();
  await expect.element(screen.getByRole("button", { name: /^Archive/ })).toBeVisible();
});

it("shows Show all when every topic is settled and the chip is on", async () => {
  await using screen = await render(
    dashboard([dashboardThread("old", "Old work", "Archive")], {
      quiet: true,
      marks: { old: settled },
    }),
  );
  await screen.getByRole("button", { name: /^0 open/ }).click();
  await expect.element(screen.getByText("All topics are settled.")).toBeVisible();
  await screen.getByRole("button", { name: "Show all" }).click();
  await expect.element(screen.getByRole("button", { name: /^Archive/ })).toBeVisible();
});

it("shows an empty project without automations", async () => {
  await using screen = await render(dashboard([]));
  await expect.element(screen.getByText("No threads yet.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Automations/ })).not.toBeInTheDocument();
});

it("explains empty standing threads and points to the checkout that has some", async () => {
  const onOpenCheckout = vi.fn();
  const elsewhere = {
    environmentId: "vps",
    projectId: "p",
    label: "1 standing on VPS",
    path: null,
  };
  const watch = {
    id: "watch",
    title: "Nightly check",
    updatedAt: "2026-01-01T00:00:00.000Z",
    mark: { state: "open" as const, note: null },
    schedule: null,
    nextRunAt: null,
    paused: false,
  };
  await using screen = await render(dashboard([]));
  const heading = screen.getByRole("heading", { name: /^Standing threads/ });
  const none = screen.getByText(/^None yet/);
  await expect.element(screen.getByText("No threads yet.")).toBeVisible();
  await expect.element(heading).not.toBeInTheDocument();
  await screen.rerender(dashboard([], { standingThreads: [] }));
  await expect.element(none).toBeVisible();
  await screen.rerender(dashboard([], { standingThreads: [watch] }));
  await expect.element(heading).toHaveTextContent("Standing threads 1");
  await expect.element(none).not.toBeInTheDocument();
  await screen.rerender(
    dashboard([], { standingThreads: [], standingElsewhere: [elsewhere], onOpenCheckout }),
  );
  await expect.element(none).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "1 standing on VPS" }).click();
  expect(onOpenCheckout).toHaveBeenCalledWith(elsewhere);
});

it("opens projects by recent activity and searches folder names without exposing paths in cards", async () => {
  const icon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  function Directory() {
    const [query, setQuery] = useState<string | null>(null);
    const [sort, setSort] = useState<ProjectDirectorySort>("recent");
    const labels = projectDashboardLabels(mSource);
    const counts = projectCountLabels(mSource);
    return (
      <>
        <ProjectDirectoryActions
          labels={labels}
          query={query}
          sort={sort}
          onQueryChange={setQuery}
          onSortChange={setSort}
        />
        <ProjectDirectoryDom
          query={query ?? ""}
          sort={sort}
          projects={[
            {
              environmentId: "local",
              id: "a",
              title: "Archive",
              workspaceRoot: "/private/research",
              createdAt: "2024-01-01",
              threadCount: 0,
            },
            {
              environmentId: "local",
              id: "b",
              title: "Studio",
              workspaceRoot: "/private/work",
              lastActiveAt: "2026-01-01",
              threadCount: 7,
              activeCount: 2,
              waitingCount: 1,
              activeLabel: counts.activeNow(2),
              waitingLabel: counts.needsYou(1),
              iconDataUrl: icon,
            },
          ]}
          locale="en-US"
          labels={projectDashboardLabels(mSource)}
          renderLink={(target, children, className) => (
            <a href={"#" + target.projectId} className={className}>
              {children}
            </a>
          )}
        />
      </>
    );
  }
  await using screen = await render(<Directory />);
  // Both projects were last worked on long ago, so they wait under the collapsed Earlier section.
  await expect.element(screen.getByRole("link").first()).not.toBeInTheDocument();
  await screen.getByText("Earlier").click();
  const first = screen.getByRole("link").first();
  await expect.element(first).toHaveAttribute("href", "#b");
  expect(first.element().textContent).toMatch(/2 active now/);
  expect(first.element().textContent).toMatch(/1 needs you/);
  expect(first.element().textContent).toMatch(/Threads.*7/);
  expect(first.element().querySelector("time")?.getAttribute("dateTime")).toBe("2026-01-01");
  await expect.element(screen.getByRole("heading", { name: "Legion" })).not.toBeInTheDocument();
  expect(first.element().querySelector("img")?.getAttribute("src")).toBe(icon);
  await expect.element(screen.getByText("/private/work")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Sort by" }).click();
  await page.getByRole("menuitemradio", { name: "Project name" }).click();
  await expect.element(first).toHaveAttribute("href", "#a");
  const searchButton = screen.getByRole("button", { name: "Search projects" });
  await searchButton.click();
  await screen.getByRole("searchbox", { name: "Search projects" }).fill("research");
  const archive = screen.getByRole("link", { name: /Archive/ });
  await expect.element(archive).toBeVisible();
  expect(archive.element().querySelector("time")?.getAttribute("dateTime")).toBe("2024-01-01");
  expect(archive.element().textContent).toMatch(/year/i);
  await expect.element(screen.getByRole("link", { name: /Studio/ })).not.toBeInTheDocument();
  await searchButton.click();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /Studio/ })).toBeVisible();
});

it("keeps a narrow RTL page inside its column when titles and topics are long", async () => {
  const hebrew =
    "סידור מחדש של לוח הפרויקטים כדי שאפשר יהיה לקרוא נושאים ארוכים בלי שהשורה תברח מהמסך";
  const packed = "https://reviews.example.com/projects/dashboard/" + "segment-".repeat(6);
  const threads = [dashboardThread("he", hebrew, hebrew), dashboardThread("url", packed, "Notes")];
  const labels = projectDashboardLabels(mSource);
  await using screen = await render(
    <div dir="rtl" style={{ width: 320 }}>
      {dashboard(threads, {
        title: hebrew,
        locale: "he",
        labels,
        data: {
          usage: quietUsage,
          hours: quietHours,
          threads,
        },
      })}
    </div>,
  );
  await screen.getByRole("button", { name: new RegExp("^" + hebrew) }).click();
  await screen.getByRole("button", { name: /^Notes/ }).click();
  await expect.element(screen.getByRole("link", { name: new RegExp(hebrew) })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /reviews\.example\.com/ })).toBeVisible();
  await expect.element(screen.getByRole("heading", { level: 1 })).toHaveAttribute("dir", "auto");
  const root = document.querySelector<HTMLElement>(".pd-dashboard")!;
  const bounds = root.getBoundingClientRect();
  expect(bounds.width).toBeLessThanOrEqual(321);
  const measured = root.querySelectorAll<HTMLElement>(
    "h1, .pd-pulse-strip, .pd-work-bar, .pd-group-row, .pd-group-name, .pd-thread-row",
  );
  expect(measured.length).toBeGreaterThan(6);
  for (const node of measured) {
    const rect = node.getBoundingClientRect();
    expect(rect.left, node.className).toBeGreaterThanOrEqual(bounds.left - 1);
    expect(rect.right, node.className).toBeLessThanOrEqual(bounds.right + 1);
  }
  const topic = [...root.querySelectorAll(".pd-group-name")].find(
    (node) => node.textContent === hebrew,
  );
  expect(topic?.getAttribute("dir")).toBe("auto");
});

it("matches project names the way the reader's language folds case", async () => {
  await using screen = await render(
    <ProjectDirectoryDom
      query="izmir"
      sort="recent"
      projects={[
        {
          environmentId: "local",
          id: "izmir",
          title: "İzmir ofisi",
          workspaceRoot: "/work/office",
        },
        { environmentId: "local", id: "other", title: "Ankara", workspaceRoot: "/work/ankara" },
      ]}
      locale="tr"
      labels={projectDashboardLabels(mSource)}
      renderLink={(target, children, className) => (
        <a href={"#" + target.projectId} className={className}>
          {children}
        </a>
      )}
    />,
  );
  await expect.element(screen.getByRole("link", { name: /İzmir ofisi/ })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Ankara/ })).not.toBeInTheDocument();
});

const taskLabels = projectTaskLabels(mSource);

function projectTasks(fields: Partial<BeadsProjectTasks> = {}): BeadsProjectTasks {
  const task = (id: string, title: string, status: string) => ({
    id,
    title,
    status,
    priority: 1,
    issueType: "task",
    assignee: null,
    ownerCloses: true,
    waitingOwner: false,
  });
  const link = (issueId: string, branch: string, state: "open" | "abandoned") => ({
    issueId,
    branch,
    state,
    abandonReason: state === "abandoned" ? "superseded" : null,
    linkedAt: "2026-12-14T00:00:00.000Z",
    linkedByThreadId: null,
  });
  return {
    projectId: ProjectId.make("project"),
    state: "running",
    error: null,
    truncated: false,
    branchesError: null,
    closedError: null,
    tasks: [task("t-1", "תצוגת משימות", "in_progress"), task("t-2", "Old attempt", "closed")],
    branches: [link("t-1", "feat/tasks", "open"), link("t-2", "feat/old", "abandoned")],
    ...fields,
  };
}

function TasksPage(props: {
  readonly data: BeadsProjectTasks;
  readonly canChange: boolean;
  readonly onBranchAction: () => void;
}) {
  const [view, setView] = useState<ProjectWorkView>("topics");
  return dashboard([dashboardThread("one", "Build installer", "Android")], {
    work: {
      view,
      onView: setView,
      labels: taskLabels,
      tasks: (
        <ProjectTasksDom
          {...props}
          pending={false}
          error={null}
          locale="en"
          labels={taskLabels}
          canRefresh
          onRefresh={vi.fn()}
          onCloseTask={vi.fn()}
          onKeepTask={vi.fn()}
        />
      ),
    },
  });
}

it("switches to tasks, keeps done ones behind a toggle, and abandons only with a reason", async () => {
  const onBranchAction = vi.fn();
  await using screen = await render(
    <TasksPage data={projectTasks()} canChange onBranchAction={onBranchAction} />,
  );
  await screen.getByRole("button", { name: "Tasks" }).click();
  await expect.element(screen.getByRole("button", { name: /^Android/ })).not.toBeInTheDocument();
  const row = screen.getByRole("button", { name: /תצוגת משימות/ });
  await expect.element(row).toBeVisible();
  expect(row.element().textContent).toMatch(/You close it · 1 branch · 0 merged · 1 open/);
  await expect.element(screen.getByText("תצוגת משימות")).toHaveAttribute("dir", "auto");
  await row.click();
  await expect.element(screen.getByText("feat/tasks")).toHaveAttribute("dir", "ltr");

  await screen.getByRole("button", { name: "Abandon" }).click();
  const reason = screen.getByRole("textbox", { name: taskLabels.abandonReason });
  const submit = screen.getByRole("button", { name: "Abandon" });
  await expect.element(submit).toBeDisabled();
  await reason.fill("   ");
  await expect.element(submit).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(reason).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Abandon" }).click();
  await screen.getByRole("textbox", { name: taskLabels.abandonReason }).fill(" superseded ");
  await screen.getByRole("button", { name: "Abandon" }).click();
  expect(onBranchAction).toHaveBeenCalledExactlyOnceWith({
    action: "abandon",
    issueId: "t-1",
    branch: "feat/tasks",
    reason: "superseded",
  });

  // A closed task no longer says the owner closes it, and Restore stays in reach.
  await expect.element(screen.getByText("Old attempt")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Show recently done/ }).click();
  const done = screen.getByRole("button", { name: /Old attempt/ });
  await expect.element(done).toBeVisible();
  expect(done.element().textContent).not.toMatch(/You close it/);
  await done.click();
  await expect.element(screen.getByRole("button", { name: "Restore" })).toBeVisible();
  await screen.getByRole("button", { name: /Hide recently done/ }).click();
  await expect.element(screen.getByText("Old attempt")).not.toBeInTheDocument();

  await screen.rerender(
    <TasksPage data={projectTasks()} canChange={false} onBranchAction={onBranchAction} />,
  );
  await expect.element(screen.getByText("feat/tasks")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Abandon" })).not.toBeInTheDocument();
});

it("says why a failed read lists nothing instead of claiming there are no tasks", async () => {
  await using screen = await render(
    <ProjectTasksDom
      data={projectTasks({ error: "Beads answered HTTP 500.", tasks: [], branches: [] })}
      pending={false}
      error={null}
      locale="en"
      labels={taskLabels}
      canChange
      canRefresh={false}
      onRefresh={vi.fn()}
      onBranchAction={vi.fn()}
      onCloseTask={vi.fn()}
      onKeepTask={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("Beads answered HTTP 500.")).toBeVisible();
  await expect.element(screen.getByText(taskLabels.noTasks)).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: taskLabels.refreshTasks }))
    .toBeDisabled();
});

it("scales icon size and card detail across semantic zoom levels and responds to pinch wheel", async () => {
  function DirectoryHarness() {
    const [density, setDensity] = useState<ProjectDirectoryDensity>("full");
    return (
      <ProjectDirectoryDom
        density={density}
        onDensityChange={setDensity}
        locale="en"
        labels={projectDashboardLabels(mSource)}
        projects={[
          {
            id: ProjectId.make("p1"),
            environmentId: "env-1",
            title: "t3code",
            workspaceRoot: "/work/t3code",
            createdAt: "2099-01-01T00:00:00.000Z",
            threadCount: 12,
            activeCount: 2,
            activeLabel: "2 active now",
            machines: ["Legion7i"],
          },
        ]}
        renderLink={(_target, children, className) => (
          <button type="button" className={className}>
            {children}
          </button>
        )}
      />
    );
  }

  await using screen = await render(<DirectoryHarness />);
  const directory = () => document.querySelector<HTMLElement>(".pd-directory")!;
  const iconWidth = () =>
    document.querySelector<HTMLElement>(".pd-tile-icon")!.getBoundingClientRect().width;

  expect(directory().dataset.density).toBe("full");
  const fullIconWidth = iconWidth();
  expect(document.querySelector(".pd-tile-extra")).toBeNull();

  // Zoom in (ctrl+wheel up / spread) -> expanded with bigger icon and extra machine/path details
  directory().dispatchEvent(
    new WheelEvent("wheel", { ctrlKey: true, deltaY: -60, bubbles: true, cancelable: true }),
  );
  await expect.element(screen.getByText("Legion7i")).toBeVisible();
  expect(directory().dataset.density).toBe("expanded");
  expect(iconWidth()).toBeGreaterThan(fullIconWidth);
  expect(document.querySelector(".pd-tile-extra")).not.toBeNull();

  // Zoom out three steps -> full -> compact -> icon tile grid
  for (const expected of ["full", "compact", "icon"] as const) {
    directory().dispatchEvent(
      new WheelEvent("wheel", { ctrlKey: true, deltaY: 60, bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => {
      expect(directory().dataset.density).toBe(expected);
    });
  }
  expect(iconWidth()).toBeGreaterThan(fullIconWidth);
  await expect.element(screen.getByText("t3code")).toBeVisible();
});
