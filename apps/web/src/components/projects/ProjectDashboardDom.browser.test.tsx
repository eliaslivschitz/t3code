import { ThreadId } from "@t3tools/contracts";
import { ProjectDashboardDom, ProjectDirectoryDom } from "@t3tools/project-dashboard-dom";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { mFallback } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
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
        threads: [thread],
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
  const detail = screen.getByRole("button", { name: /Thread details.*Earlier research/ });
  await detail.click();
  await expect.element(detail).toHaveAttribute("aria-expanded", "true");
  expect(preview).not.toHaveBeenCalled();
  await screen.getByRole("searchbox", { name: "Search threads" }).fill("absent");
  await expect.element(screen.getByText("No matching threads.")).toBeVisible();
});

it("opens projects by recent activity and searches folder names without exposing paths in cards", async () => {
  const icon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  await using screen = await render(
    <ProjectDirectoryDom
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
    />,
  );
  const first = screen.getByRole("link").first();
  await expect.element(first).toHaveAttribute("href", "#b");
  expect(first.element().textContent).toMatch(/Active now.*2/);
  expect(first.element().textContent).toMatch(/Threads.*T3.*7/);
  expect(first.element().querySelector("img")?.getAttribute("src")).toBe(icon);
  await expect.element(screen.getByText("/private/work")).not.toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Sort by" }).selectOptions("name");
  await expect.element(first).toHaveAttribute("href", "#a");
  await screen.getByRole("searchbox", { name: "Search projects" }).fill("research");
  await expect
    .element(screen.getByRole("link", { name: /Archive.*Last activity.*Jan 1, 2024/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("link", { name: /Studio/ })).not.toBeInTheDocument();
});
