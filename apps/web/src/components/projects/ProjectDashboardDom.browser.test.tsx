import { ThreadId } from "@t3tools/contracts";
import {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  type ProjectDirectorySort,
} from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { mFallback } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useState } from "react";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

it("keeps BB records inspectable while opening live T3 threads", async () => {
  const hours = { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 };
  const usage = {
    totalTokens: 42,
    inputTokens: 40,
    outputTokens: 2,
    cachedInputTokens: null,
    cacheCreationTokens: null,
    reasoningTokens: null,
    totalTurns: 2,
    measuredTurns: 1,
    completeTurns: 1,
    pricedTurns: 1,
    costUsd: 0.1,
    reportedCostUsd: null,
    estimatedCostUsd: 0.1,
  };
  const preview = vi.fn();
  const thread = {
    threadId: ThreadId.make("bb:old"),
    title: "Earlier research",
    source: "bb" as const,
    updatedAt: "2025-01-01T12:00:00Z",
    archivedAt: null,
    usage,
    hours,
  };
  await using screen = await render(
    <ProjectDashboardDom
      title="Workspace"
      workspaceRoot="/workspace"
      environmentLabel="Local"
      data={{
        usage,
        hours,
        threads: [
          thread,
          {
            ...thread,
            threadId: ThreadId.make("mobile"),
            source: "t3",
            topic: "Android",
            title: "Build installer",
          },
        ],
        history: {
          bbStatus: "included",
          bbThreads: 1,
          firstActivityAt: thread.updatedAt,
          lastActivityAt: thread.updatedAt,
        },
      }}
      liveThreads={[{ id: "current", title: "Build", state: "approval" }]}
      tasks={[]}
      taskStatus={null}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mFallback)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      renderLink={(target, children) => <a href={"#" + target.kind}>{children}</a>}
      renderThreadPreview={preview}
    />,
  );
  await expect
    .element(screen.getByRole("link", { name: /Build.*Waiting for approval/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Earlier research" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Android" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Other" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Thread details.*Earlier research/ }))
    .not.toBeInTheDocument();
  const detail = screen.getByRole("button", { name: /Thread details.*Build installer/ });
  await detail.click();
  await expect.element(detail).toHaveAttribute("aria-expanded", "true");
  expect(preview).toHaveBeenCalledWith("mobile");
  await screen.getByRole("searchbox", { name: "Search threads" }).fill("absent");
  await expect.element(screen.getByText("No matching threads.")).toBeVisible();
});

it("opens every local thread before usage arrives", async () => {
  const hours = { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 };
  const usage = {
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
  const thread = {
    threadId: ThreadId.make("open"),
    title: "Homepage",
    source: "t3" as const,
    updatedAt: "2026-04-02T00:00:00.000Z",
    archivedAt: null,
    usage,
    hours,
  };
  const onOpenSettings = vi.fn();
  await using screen = await render(
    <ProjectDashboardDom
      title="Beingyou"
      workspaceRoot="/work"
      environmentLabel="Legion"
      data={{
        usage,
        hours,
        threads: [
          thread,
          {
            ...thread,
            threadId: ThreadId.make("old"),
            title: "Footer",
            archivedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }}
      detailPending
      marks={{
        open: { state: "approval", note: null },
        old: { state: "archived", note: null },
      }}
      client={{ name: "Beingyou", unread: 2, lastMessage: "The footer is still wrong." }}
      tasks={[]}
      taskStatus={null}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mFallback)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      onOpenSettings={onOpenSettings}
      renderLink={(target, children, className) => (
        <a
          className={className}
          href={"#" + ("threadId" in target ? target.threadId : target.kind)}
        >
          {children}
        </a>
      )}
    />,
  );
  await expect.element(screen.getByRole("heading", { level: 1, name: "Beingyou" })).toBeVisible();
  expect(document.querySelector(".pd-conversation")).toBeNull();
  await expect
    .element(screen.getByRole("link", { name: /Beingyou.*The footer is still wrong/ }))
    .toHaveAttribute("href", "#whatsapp");
  await screen.getByRole("button", { name: "Project settings" }).click();
  expect(onOpenSettings).toHaveBeenCalledOnce();
  await expect.element(screen.getByRole("link", { name: "Homepage" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Footer" })).toBeVisible();
  await expect.element(screen.getByText("Usage loads in the background.")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Unavailable")).not.toBeInTheDocument();
  expect(document.querySelector(".pd-loading-frame")).toBeNull();
  await screen.getByRole("button", { name: /Needs you/ }).click();
  await expect.element(screen.getByRole("link", { name: "Homepage" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Footer" })).not.toBeInTheDocument();
});

it("opens projects by recent activity and searches folder names without exposing paths in cards", async () => {
  const icon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  function Directory() {
    const [query, setQuery] = useState<string | null>(null);
    const [sort, setSort] = useState<ProjectDirectorySort>("recent");
    const labels = projectDashboardLabels(mFallback);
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
          groups={[
            {
              environmentId: "local",
              label: "Legion",
              projects: [
                {
                  id: "a",
                  title: "Archive",
                  workspaceRoot: "/private/research",
                  createdAt: "2024-01-01",
                  threadCount: 0,
                },
                {
                  id: "b",
                  title: "Studio",
                  workspaceRoot: "/private/work",
                  lastActiveAt: "2026-01-01",
                  threadCount: 7,
                  activeCount: 2,
                  waitingCount: 1,
                  iconDataUrl: icon,
                },
              ],
            },
          ]}
          locale="en-US"
          labels={projectDashboardLabels(mFallback)}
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
  const first = screen.getByRole("link").first();
  await expect.element(first).toHaveAttribute("href", "#b");
  expect(first.element().textContent).toMatch(/Active now.*2/);
  expect(first.element().textContent).toMatch(/Needs you.*1/);
  expect(first.element().textContent).toMatch(/Threads.*7/);
  expect(first.element().textContent).toMatch(/Last activity/);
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
  expect(archive.element().textContent).toMatch(/Last activity/);
  expect(archive.element().textContent).toMatch(/year/i);
  await expect.element(screen.getByRole("link", { name: /Studio/ })).not.toBeInTheDocument();
  await searchButton.click();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /Studio/ })).toBeVisible();
});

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

function dashboardThread(
  threadId: string,
  title: string,
  updatedAt: string,
  topic: string | null = null,
) {
  return {
    threadId: ThreadId.make(threadId),
    title,
    source: "t3" as const,
    topic,
    updatedAt,
    archivedAt: null,
    usage: quietUsage,
    hours: quietHours,
  };
}

it("groups topics, records a move or rename, and summarizes what changed since the last visit", async () => {
  const onMove = vi.fn();
  const onRename = vi.fn();
  const onOrganize = vi.fn();
  await using screen = await render(
    <ProjectDashboardDom
      title="Workspace"
      workspaceRoot="/workspace"
      environmentLabel="Local"
      searchHotkey
      lastVisitedAt="2026-01-01T00:00:00.000Z"
      onOrganizeTopics={onOrganize}
      onMoveThread={onMove}
      onRenameTopic={onRename}
      marks={{
        billing: { state: "settled", note: null },
        android: { state: "input", note: null },
      }}
      data={{
        usage: quietUsage,
        hours: quietHours,
        threads: [
          dashboardThread("other", "Open question", "2026-09-01T00:00:00.000Z"),
          dashboardThread("billing", "Billing notes", "2026-08-01T00:00:00.000Z", "Billing"),
          dashboardThread("android", "Android layout", "2026-07-01T00:00:00.000Z", "Android"),
          dashboardThread("old", "Old note", "2025-01-01T00:00:00.000Z", "Billing"),
        ],
      }}
      tasks={[]}
      taskStatus={null}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mFallback)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      renderLink={(target, children, className) => (
        <a
          className={className}
          href={"#" + ("threadId" in target ? target.threadId : target.kind)}
        >
          {children}
        </a>
      )}
    />,
  );
  expect([...document.querySelectorAll(".pd-topic-name")].map((node) => node.textContent)).toEqual([
    "Android",
    "Billing",
    "Other",
  ]);
  await expect
    .element(screen.getByRole("heading", { name: "Since your last visit" }))
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Billing notes/ }).first()).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: /Updated.*Old note/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /Updated.*Billing notes/ })).toBeVisible();
  const nav = document.querySelector(".pd-topic-nav");
  const android = [...(nav?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Android"),
  );
  android?.click();
  await expect.element(screen.getByRole("heading", { name: "Billing" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Android" })).toBeVisible();
  await screen.getByRole("button", { name: "All topics" }).click();
  await screen.getByRole("button", { name: /Move to topic.*Billing notes/ }).click();
  await screen.getByRole("button", { name: "Move Android" }).click();
  expect(onMove).toHaveBeenCalledWith(ThreadId.make("billing"), "Android");
  await screen.getByRole("button", { name: "Rename topic Billing" }).click();
  await screen.getByRole("textbox", { name: "Topic name" }).fill("Payments");
  await screen.getByRole("button", { name: "Rename" }).click();
  expect(onRename).toHaveBeenCalledWith("Billing", "Payments");
  await screen.getByRole("button", { name: "Organize into topics" }).click();
  expect(onOrganize).toHaveBeenCalledOnce();
  await userEvent.keyboard("/");
  const search = screen.getByRole("searchbox", { name: "Search threads" });
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("zzzz");
  await expect.element(screen.getByText("No matching threads.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(screen.getByRole("link", { name: "Old note" })).toBeVisible();
});

function renderDashboard(
  threads: ReturnType<typeof dashboardThread>[],
  extras: { readonly searchHotkey?: boolean } = {},
) {
  return (
    <ProjectDashboardDom
      title="Workspace"
      workspaceRoot="/workspace"
      environmentLabel="Local"
      searchHotkey={extras.searchHotkey}
      data={{ usage: quietUsage, hours: quietHours, threads }}
      tasks={[]}
      taskStatus={null}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mFallback)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      renderLink={(target, children, className) => (
        <a
          className={className}
          href={"#" + ("threadId" in target ? target.threadId : target.kind)}
        >
          {children}
        </a>
      )}
    />
  );
}

it("keeps one row budget and folds topics only when there are many of them", async () => {
  const threads = Array.from({ length: 45 }, (_, index) =>
    dashboardThread("batch-" + index, "Batch row " + index, "2024-01-01T00:00:00.000Z", "Batch"),
  );
  await using screen = await render(renderDashboard(threads));
  await expect.element(screen.getByRole("button", { name: "All topics" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Batch" }))
    .toHaveAttribute("aria-expanded", "true");
  expect(screen.container.querySelectorAll(".pd-thread").length).toBe(40);
  await screen.getByRole("button", { name: /Show more/ }).click();
  expect(screen.container.querySelectorAll(".pd-thread").length).toBe(45);
});

it("opens a collapsed topic when the search matches a thread inside it", async () => {
  const threads = [
    dashboardThread("zebra", "Zebra unique", "2024-01-01T00:00:00.000Z", "Zebra"),
    ...Array.from({ length: 10 }, (_, index) =>
      dashboardThread(
        "quiet-" + index,
        "Quiet " + index,
        "2024-01-02T00:00:00.000Z",
        "Quiet " + index,
      ),
    ),
  ];
  await using screen = await render(renderDashboard(threads));
  const zebra = screen.getByRole("button", { name: "Zebra" });
  await expect.element(zebra).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("link", { name: "Zebra unique" })).not.toBeInTheDocument();
  await screen.getByRole("searchbox", { name: "Search threads" }).fill("zebra");
  await expect.element(zebra).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("link", { name: "Zebra unique" })).toBeVisible();
});

it("leaves the topic list in place when the selected topic disappears", async () => {
  const billing = dashboardThread(
    "billing",
    "Billing notes",
    "2026-08-01T00:00:00.000Z",
    "Billing",
  );
  const other = dashboardThread("other", "Open question", "2026-09-01T00:00:00.000Z");
  await using screen = await render(renderDashboard([billing, other]));
  const billingChip = [...screen.container.querySelectorAll(".pd-topic-nav button")].find(
    (button) => button.textContent?.includes("Billing"),
  );
  billingChip?.click();
  await expect.element(screen.getByRole("link", { name: "Open question" })).not.toBeInTheDocument();
  await screen.rerender(renderDashboard([other]));
  await expect.element(screen.getByText("No matching threads.")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: "Open question" })).toBeVisible();
});

it("ignores slash while typing and still opens search from a shifted slash", async () => {
  await using screen = await render(
    <>
      <input aria-label="Notes" />
      <div contentEditable="true" role="textbox" aria-label="Draft" />
      <dialog />
      {renderDashboard(
        [dashboardThread("one", "Only thread", "2026-01-01T00:00:00.000Z", "Notes")],
        { searchHotkey: true },
      )}
    </>,
  );
  const search = screen.getByRole("searchbox", { name: "Search threads" });
  const notes = screen.getByRole("textbox", { name: "Notes" });
  notes
    .element()
    .dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
  await expect.element(search).not.toHaveFocus();
  screen
    .getByRole("textbox", { name: "Draft" })
    .element()
    .dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
  await expect.element(search).not.toHaveFocus();
  const blocked = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  blocked.preventDefault();
  document.body.dispatchEvent(blocked);
  await expect.element(search).not.toHaveFocus();
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "/", shiftKey: true, bubbles: true, cancelable: true }),
  );
  await expect.element(search).toHaveFocus();
  search.element().blur();
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }),
  );
  await expect.element(search).not.toHaveFocus();
  dialog.remove();
});

it("shows an empty project without search or topic controls", async () => {
  await using screen = await render(
    <ProjectDashboardDom
      title="Workspace"
      workspaceRoot="/workspace"
      environmentLabel="Local"
      data={{ usage: quietUsage, hours: quietHours, threads: [] }}
      tasks={[]}
      taskStatus={null}
      status={null}
      error={null}
      locale="en"
      labels={projectDashboardLabels(mFallback)}
      refreshDisabled={false}
      onRefresh={vi.fn()}
      renderLink={(target, children) => <a href={"#" + target.kind}>{children}</a>}
    />,
  );
  await expect.element(screen.getByText("No threads yet.")).toBeVisible();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Organize into topics" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("heading", { name: "Since your last visit" }))
    .not.toBeInTheDocument();
});

it("keeps a narrow RTL page inside its column when titles and topics are long", async () => {
  const hebrew =
    "סידור מחדש של לוח הפרויקטים כדי שאפשר יהיה לקרוא נושאים ארוכים בלי שהשורה תברח מהמסך";
  const packed = "https://reviews.example.com/projects/dashboard/" + "segment-".repeat(6);
  const threads = [
    dashboardThread("he", hebrew, "2026-08-01T00:00:00.000Z", hebrew),
    dashboardThread("url", packed, "2026-07-01T00:00:00.000Z", "Notes"),
    ...Array.from({ length: 40 }, (_, index) =>
      dashboardThread("t" + index, "Thread " + index, "2026-01-01T00:00:00.000Z", "נושא " + index),
    ),
  ];
  await using screen = await render(
    <div dir="rtl" style={{ width: 320 }}>
      <ProjectDashboardDom
        title={hebrew}
        workspaceRoot="/workspace"
        environmentLabel="מחשב מקומי"
        data={{ usage: quietUsage, hours: quietHours, threads }}
        tasks={[]}
        taskStatus={null}
        status={null}
        error={null}
        locale="he"
        labels={projectDashboardLabels(mFallback)}
        refreshDisabled={false}
        onRefresh={vi.fn()}
        renderLink={(target, children, className) => (
          <a
            className={className}
            href={"#" + ("threadId" in target ? target.threadId : target.kind)}
          >
            {children}
          </a>
        )}
      />
    </div>,
  );
  const root = document.querySelector(".pd-dashboard");
  expect(root).not.toBeNull();
  expect(root!.scrollWidth).toBeLessThanOrEqual(root!.clientWidth + 1);
  const title = screen.getByRole("heading", { level: 1 });
  await expect.element(title).toHaveAttribute("dir", "auto");
  const topic = document.querySelector(".pd-topic-name");
  expect(topic?.getAttribute("dir")).toBe("auto");
  expect(topic!.scrollWidth).toBeLessThanOrEqual(topic!.clientWidth + 1);
  await expect.element(screen.getByRole("heading", { name: "Other" })).not.toBeInTheDocument();
});
