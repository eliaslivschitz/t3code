import { ThreadId } from "@t3tools/contracts";
import {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  type ProjectDirectorySort,
} from "@t3tools/project-dashboard-dom";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { mFallback } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { useState } from "react";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { page } from "vite-plus/test/browser";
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
  const detail = screen.getByRole("button", { name: /Thread details.*Earlier research/ });
  await detail.click();
  await expect.element(detail).toHaveAttribute("aria-expanded", "true");
  expect(preview).not.toHaveBeenCalled();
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
  const conversation = document.querySelector(".pd-conversation");
  expect(conversation?.getAttribute("data-conversation-scope")).toBe("project");
  expect(conversation?.querySelector("button, textarea, iframe")).toBeNull();
  await expect.element(screen.getByRole("heading", { level: 2, name: "Conversation" })).toBeVisible();
  await expect.element(screen.getByText("The footer is still wrong.")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Homepage" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Footer" })).toBeVisible();
  await expect.element(screen.getByText("Usage loads in the background.")).toBeVisible();
  await expect.element(screen.getByText("Unavailable")).not.toBeInTheDocument();
  expect(document.querySelector(".pd-loading-frame")).toBeNull();
  await screen.getByRole("button", { name: /Needs you/ }).click();
  await expect.element(screen.getByRole("link", { name: "Homepage" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Footer" })).not.toBeInTheDocument();
});

it("shows one project's OpenWA address in the conversation and edits only when allowed", async () => {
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
  const labels = projectDashboardLabels(mFallback);
  function slot(editable: boolean) {
    return (
      <ProjectDashboardDom
        title="Safety"
        workspaceRoot="/safety"
        environmentLabel="Local"
        data={{ usage, hours, threads: [] }}
        tasks={[]}
        taskStatus={null}
        status={null}
        error={null}
        locale="en"
        labels={labels}
        refreshDisabled={false}
        onRefresh={() => {}}
        renderLink={(_target, children) => <span>{children}</span>}
        openWa={{ url: "http://127.0.0.1:2785/mcp", label: "OpenWA", editable }}
      />
    );
  }
  {
    await using readOnly = await render(slot(false));
    const locked = document.querySelector(".pd-conversation");
    expect(locked?.textContent).toContain("http://127.0.0.1:2785/mcp");
    expect(locked?.querySelector("button")).toBeNull();
    void readOnly;
  }
  {
    await using editable = await render(slot(true));
    const open = document.querySelector(".pd-conversation");
    expect(open?.querySelector("button")?.textContent).toBe("OpenWA");
    expect(open?.querySelector("iframe, textarea")).toBeNull();
    void editable;
  }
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
  expect(first.element().textContent).toMatch(/Threads.*T3.*7/);
  expect(first.element().querySelector("img")?.getAttribute("src")).toBe(icon);
  await expect.element(screen.getByText("/private/work")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Sort by" }).click();
  await page.getByRole("menuitemradio", { name: "Project name" }).click();
  await expect.element(first).toHaveAttribute("href", "#a");
  const searchButton = screen.getByRole("button", { name: "Search projects" });
  await searchButton.click();
  await screen.getByRole("searchbox", { name: "Search projects" }).fill("research");
  await expect
    .element(screen.getByRole("link", { name: /Archive.*Last activity.*Jan 1, 2024/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Studio/ })).not.toBeInTheDocument();
  await searchButton.click();
  await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("link", { name: /Studio/ })).toBeVisible();
});
