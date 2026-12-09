import { ThreadId } from "@t3tools/contracts";
import {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  type ProjectDirectorySort,
} from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { mFallback } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useState, type ComponentProps } from "react";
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
    const counts = projectCountLabels(mFallback);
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
                  activeLabel: counts.activeNow(2),
                  waitingLabel: counts.needsYou(1),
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
  expect(first.element().textContent).toMatch(/2 active now/);
  expect(first.element().textContent).toMatch(/1 needs you/);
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

function settledMarks(threads: readonly { readonly threadId: string }[]) {
  return Object.fromEntries(
    threads.map((thread) => [thread.threadId, { state: "settled" as const, note: null }]),
  );
}

function dashboardThread(
  threadId: string,
  title: string,
  updatedAt: string,
  topic: string | null = null,
  source: "t3" | "bb" = "t3",
) {
  return {
    threadId: ThreadId.make(threadId),
    title,
    source,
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
  await screen.getByRole("button", { name: isolated("Move to", "Android") }).click();
  expect(onMove).toHaveBeenCalledWith(ThreadId.make("billing"), "Android");
  await screen.getByRole("button", { name: isolated("Rename topic", "Billing") }).click();
  await screen.getByRole("textbox", { name: "Topic name" }).fill("Payments");
  await screen.getByRole("button", { name: "Rename", exact: true }).click();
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

/** An accessible name whose user text sits inside Unicode isolates. */
function isolated(prefix: string, text: string) {
  return `${prefix} \u2068${text}\u2069`;
}

function renderDashboard(
  threads: ReturnType<typeof dashboardThread>[],
  extras: Partial<
    Pick<
      ComponentProps<typeof ProjectDashboardDom>,
      "searchHotkey" | "onMoveThread" | "onRenameTopic" | "locale" | "marks" | "lastVisitedAt"
    >
  > = {},
) {
  return (
    <ProjectDashboardDom
      title="Workspace"
      workspaceRoot="/workspace"
      environmentLabel="Local"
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
      {...extras}
    />
  );
}

function topicRows(topic: string) {
  return document.querySelectorAll(`section[data-topic="${topic}"] .pd-thread`).length;
}

it("caps a long topic and shows the rest from its own Show more", async () => {
  const records = (topic: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      dashboardThread(
        `bb:${topic}${index}`,
        `${topic} ${index}`,
        "2024-01-02T00:00:00Z",
        topic,
        "bb",
      ),
    );
  const live = dashboardThread("live", "Batch live", "2024-01-01T00:00:00.000Z", "Batch");
  const marks = { live: { state: "settled" as const, note: null } };
  await using screen = await render(renderDashboard([...records("Batch", 44), live], { marks }));
  await expect.element(screen.getByRole("button", { name: "All topics" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Batch" }))
    .toHaveAttribute("aria-expanded", "true");
  expect(screen.container.querySelectorAll(".pd-thread").length).toBe(40);
  await screen.getByRole("button", { name: /Show more/ }).click();
  expect(screen.container.querySelectorAll(".pd-thread").length).toBe(45);
  // BB records have nothing to focus, so focus skips to the first revealed row that does.
  await expect.element(screen.getByRole("link", { name: "Batch live" })).toHaveFocus();
  await screen.rerender(renderDashboard(records("Archive", 45)));
  await screen.getByRole("button", { name: /Show more/ }).click();
  // With none, it lands on the topic's own toggle rather than the page.
  await expect.element(screen.getByRole("button", { name: "Archive", exact: true })).toHaveFocus();
});

it("lets a lane or topic choice lapse once nothing is left in it", async () => {
  const threads = [
    dashboardThread("billing", "Billing notes", "2026-02-01T00:00:00.000Z", "Billing"),
    dashboardThread("android", "Android layout", "2026-01-01T00:00:00.000Z", "Android"),
  ];
  const waiting = { billing: { state: "input" as const, note: null } };
  await using screen = await render(renderDashboard(threads, { marks: waiting }));
  const android = screen.getByRole("link", { name: "Android layout" });
  await screen.getByRole("button", { name: /Needs you/ }).click();
  await expect.element(android).not.toBeInTheDocument();
  await screen.rerender(renderDashboard(threads, { marks: {} }));
  await expect.element(android).toBeVisible();
  // A new thread needing the reader does not narrow the list again on its own.
  await screen.rerender(renderDashboard(threads, { marks: waiting }));
  await expect.element(android).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "All 2", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  const billingChip = [
    ...screen.container.querySelectorAll<HTMLButtonElement>(".pd-topic-nav button"),
  ].find((button) => button.textContent?.includes("Billing"));
  billingChip?.click();
  await expect.element(android).not.toBeInTheDocument();
  const search = screen.getByRole("searchbox", { name: "Search threads" });
  await search.fill("android");
  await expect.element(android).toBeVisible();
  await search.fill("");
  await expect.element(android).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "All topics" }))
    .toHaveAttribute("aria-pressed", "true");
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
  await using screen = await render(renderDashboard(threads, { marks: settledMarks(threads) }));
  const zebra = screen.getByRole("button", { name: "Zebra" });
  await expect.element(zebra).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("link", { name: "Zebra unique" })).not.toBeInTheDocument();
  await screen.getByRole("searchbox", { name: "Search threads" }).fill("zebra");
  await expect.element(zebra).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("link", { name: "Zebra unique" })).toBeVisible();
});

it("lets a search open a topic the reader closed, and a close under that search hold", async () => {
  const threads = [
    dashboardThread("zebra", "Zebra unique", "2024-01-01T00:00:00.000Z", "Zebra"),
    dashboardThread("yak", "Yak notes", "2024-01-02T00:00:00.000Z", "Yak"),
  ];
  await using screen = await render(renderDashboard(threads));
  const zebra = screen.getByRole("button", { name: "Zebra", exact: true });
  await expect.element(zebra).toHaveAttribute("aria-expanded", "true");
  await zebra.click();
  await expect.element(zebra).toHaveAttribute("aria-expanded", "false");
  const search = screen.getByRole("searchbox", { name: "Search threads" });
  await search.fill("zebra");
  await expect.element(zebra).toHaveAttribute("aria-expanded", "true");
  await zebra.click();
  await expect.element(zebra).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByRole("link", { name: "Zebra unique" })).not.toBeInTheDocument();
  await search.fill("");
  await expect.element(zebra).toHaveAttribute("aria-expanded", "false");
});

it("gives every open topic its own Show more instead of feeding the first topic", async () => {
  const rows = (topic: string, count: number) =>
    Array.from({ length: count }, (_, at) =>
      dashboardThread(`${topic}-${at}`, `${topic} ${at}`, "2026-01-01T00:00:00.000Z", topic),
    );
  await using screen = await render(
    renderDashboard([...rows("Alpha", 30), ...rows("Beta", 20), ...rows("Gamma", 3)]),
  );
  expect([topicRows("Alpha"), topicRows("Beta"), topicRows("Gamma")]).toEqual([30, 7, 3]);
  const more = screen.getByRole("button", { name: /Show more/ });
  expect(more.element().textContent).toBe("Show more 13");
  expect(more.element().closest("section")?.getAttribute("data-topic")).toBe("Beta");
  await more.click();
  expect([topicRows("Alpha"), topicRows("Beta"), topicRows("Gamma")]).toEqual([30, 20, 3]);
  // The button left with the last rows; focus went to the first row it revealed.
  const betaLinks = document.querySelectorAll('section[data-topic="Beta"] .pd-thread-link');
  expect(document.activeElement).toBe(betaLinks[7]);
  const beta = screen.getByRole("button", { name: "Beta", exact: true });
  await beta.click();
  await expect.element(beta).toHaveAttribute("aria-expanded", "false");
  expect(topicRows("Beta")).toBe(0);
});

it("opens only the topics with unfinished or new threads in a large project", async () => {
  const names = ["Alpha", "Beta", "Gamma", "Delta", "Echo", "Foxtrot", "Golf"];
  const threads = names.flatMap((topic) =>
    Array.from({ length: 12 }, (_, at) =>
      dashboardThread(`${topic}-${at}`, `${topic} ${at}`, "2026-01-01T00:00:00.000Z", topic),
    ),
  );
  threads.push(dashboardThread("Golf-new", "Golf new", "2026-04-01T00:00:00.000Z", "Golf"));
  await using screen = await render(
    renderDashboard(threads, {
      marks: { ...settledMarks(threads), "Beta-3": { state: "input", note: null } },
      lastVisitedAt: "2026-03-01T00:00:00.000Z",
    }),
  );
  const open = [...document.querySelectorAll<HTMLElement>("section.pd-topic")]
    .filter((section) => section.querySelector(".pd-thread"))
    .map((section) => section.dataset.topic);
  expect(open).toEqual(["Beta", "Golf"]);
  expect(screen.container.querySelectorAll(".pd-thread").length).toBeLessThanOrEqual(40);
  const alpha = screen.getByRole("button", { name: "Alpha", exact: true });
  await expect.element(alpha).toHaveAttribute("aria-expanded", "false");
  await alpha.click();
  expect(topicRows("Alpha")).toBe(12);
});

it("offers Move only on live threads, never on BB records", async () => {
  await using screen = await render(
    renderDashboard(
      [
        dashboardThread("live", "Live work", "2026-02-01T00:00:00.000Z", "Alpha"),
        dashboardThread("bb:old", "Archived research", "2026-01-01T00:00:00.000Z", "Alpha", "bb"),
      ],
      { onMoveThread: vi.fn() },
    ),
  );
  await expect.element(screen.getByText("Archived research")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Move to topic.*Live work/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Move to topic.*Archived research/ }))
    .not.toBeInTheDocument();
});

it("keeps one topic editor open at a time and returns focus when it closes", async () => {
  const onMove = vi.fn();
  await using screen = await render(
    renderDashboard(
      [
        dashboardThread("billing", "Billing notes", "2026-02-01T00:00:00.000Z", "Billing"),
        dashboardThread("android", "Android layout", "2026-01-01T00:00:00.000Z", "Android"),
      ],
      { onMoveThread: onMove, onRenameTopic: vi.fn() },
    ),
  );
  const billing = screen.getByRole("button", { name: /Move to topic.*Billing notes/ });
  const android = screen.getByRole("button", { name: /Move to topic.*Android layout/ });
  const panel = screen.getByRole("group", { name: /Move to topic.*Billing notes/ });
  await billing.click();
  await expect.element(panel).toBeVisible();
  // Opening moves focus to the first topic in the panel.
  expect(document.activeElement?.textContent).toBe("Android");
  expect(panel.element().contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(billing).toHaveFocus();
  await billing.click();
  await expect.element(panel).toBeVisible();
  // A click on nothing focusable closes the panel and hands focus back to its trigger.
  document.body.click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(document.activeElement).toBe(billing.element());
  await billing.click();
  await android.click();
  await expect.element(billing).toHaveAttribute("aria-expanded", "false");
  await expect.element(android).toHaveAttribute("aria-expanded", "true");
  const rename = screen.getByRole("button", { name: isolated("Rename topic", "Billing") });
  await rename.click();
  await expect.element(android).toHaveAttribute("aria-expanded", "false");
  const field = screen.getByRole("textbox", { name: "Topic name" });
  await expect.element(field).toHaveFocus();
  // Clicking the page closes the rename form and returns focus to its pencil.
  screen.container.querySelector<HTMLElement>(".pd-thread-meta")?.click();
  await expect.element(field).not.toBeInTheDocument();
  expect(document.activeElement).toBe(rename.element());
  await rename.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  await expect.element(rename).toHaveFocus();
  expect(onMove).not.toHaveBeenCalled();
});

it("keeps a topic name the server would refuse in its field with an error", async () => {
  const onMove = vi.fn();
  const onRename = vi.fn();
  await using screen = await render(
    renderDashboard(
      [
        dashboardThread("billing", "Billing notes", "2026-02-01T00:00:00.000Z", "Billing"),
        dashboardThread("android", "Android layout", "2026-01-01T00:00:00.000Z", "Android"),
      ],
      { onMoveThread: onMove, onRenameTopic: onRename },
    ),
  );
  const message = "Enter a topic name of up to 58 characters on one line.";
  await screen.getByRole("button", { name: isolated("Rename topic", "Billing") }).click();
  const field = screen.getByRole("textbox", { name: "Topic name" });
  await field.fill("   ");
  await screen.getByRole("button", { name: "Rename", exact: true }).click();
  await expect.element(field).toBeVisible();
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
  await expect.element(field).toHaveAccessibleDescription(message);
  await expect.element(screen.getByRole("alert")).toHaveTextContent(message);
  expect(onRename).not.toHaveBeenCalled();
  await field.fill("Payments");
  await expect.element(field).not.toHaveAttribute("aria-invalid");
  await screen.getByRole("button", { name: "Rename", exact: true }).click();
  expect(onRename).toHaveBeenCalledWith("Billing", "Payments");
  await expect.element(field).not.toBeInTheDocument();

  await screen.getByRole("button", { name: /Move to topic.*Billing notes/ }).click();
  const fresh = screen.getByRole("textbox", { name: "New topic" });
  await fresh.fill("two\tlines");
  await screen.getByRole("button", { name: "Move", exact: true }).click();
  await expect.element(fresh).toHaveValue("two\tlines");
  await expect.element(fresh).toHaveFocus();
  await expect.element(fresh).toHaveAccessibleDescription(message);
  expect(onMove).not.toHaveBeenCalled();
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
  const billingChip = [
    ...screen.container.querySelectorAll<HTMLButtonElement>(".pd-topic-nav button"),
  ].find((button) => button.textContent?.includes("Billing"));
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
  for (const name of [hebrew, "Notes"]) {
    const toggle = screen.getByRole("button", { name, exact: true });
    if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  }
  await expect.element(screen.getByRole("link", { name: hebrew, exact: true })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: packed, exact: true })).toBeVisible();
  const title = screen.getByRole("heading", { level: 1 });
  await expect.element(title).toHaveAttribute("dir", "auto");
  const root = document.querySelector<HTMLElement>(".pd-dashboard")!;
  const bounds = root.getBoundingClientRect();
  expect(bounds.width).toBeLessThanOrEqual(321);
  const measured = root.querySelectorAll<HTMLElement>(
    "h1, .pd-topic-head, .pd-topic-name, .pd-thread, .pd-thread-link",
  );
  expect(measured.length).toBeGreaterThan(4);
  for (const node of measured) {
    const rect = node.getBoundingClientRect();
    expect(rect.left, node.className).toBeGreaterThanOrEqual(bounds.left - 1);
    expect(rect.right, node.className).toBeLessThanOrEqual(bounds.right + 1);
  }
  const topic = [...root.querySelectorAll(".pd-topic-name")].find(
    (node) => node.textContent === hebrew,
  );
  expect(topic?.getAttribute("dir")).toBe("auto");
  await expect.element(screen.getByRole("heading", { name: "Other" })).not.toBeInTheDocument();
});

it("matches project names the way the reader's language folds case", async () => {
  await using screen = await render(
    <ProjectDirectoryDom
      query="izmir"
      sort="recent"
      groups={[
        {
          environmentId: "local",
          label: "Legion",
          projects: [
            { id: "izmir", title: "İzmir ofisi", workspaceRoot: "/work/office" },
            { id: "other", title: "Ankara", workspaceRoot: "/work/ankara" },
          ],
        },
      ]}
      locale="tr"
      labels={projectDashboardLabels(mFallback)}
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
