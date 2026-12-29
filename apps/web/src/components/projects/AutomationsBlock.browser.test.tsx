import type { ProjectAndroidRelease } from "@t3tools/contracts/projectDashboard";
import { AutomationsBlock } from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

const PLUS_SHA = "aaaaaaa1111111111111111111111111111111111";
const TRIED_SHA = "bbbbbbb2222222222222222222222222222222222";
const LITE_CERT = "cd".repeat(32);

const release: ProjectAndroidRelease = {
  title: "Personal Android build",
  home: "C:\\Users\\dev\\repo\\apps\\mobile\\android",
  updatedAt: "2026-12-10T12:00:00.000Z",
  status: "failed",
  watcherRunning: true,
  lastCompletedSha: PLUS_SHA,
  lastAttemptedSha: TRIED_SHA,
  plus: { lastVersionCode: 50, installedVersionCode: 49, installed: true },
  lite: { lastVersionCode: 32, installedVersionCode: null, installed: false },
  failure: { stage: "planner", message: "Gradle could not resolve the plan" },
  signing: {
    plus: { present: true, storeFile: "plus-upload.jks", certSha256: null },
    lite: { present: true, storeFile: "lite-upload.p12", certSha256: LITE_CERT },
  },
};

const labels = projectDashboardLabels(mSource);

it("starts collapsed and shows the release facts once opened", async () => {
  await using screen = await render(
    <AutomationsBlock release={release} labels={labels} locale="en" />,
  );
  expect(document.querySelector(".pd-automation-row")).toBeNull();
  expect(document.querySelector(".pd-automation-status")?.textContent).toBe("Failed");

  await userEvent.click(screen.getByRole("button", { name: /Automations/ }));

  const failure = document.querySelector(".pd-automation-failure");
  expect(failure?.textContent).toBe("planner · Gradle could not resolve the plan");
  const facts = document.querySelector(".pd-automation-facts")?.textContent ?? "";
  expect(facts).toContain("aaaaaaa");
  expect(facts).toContain("bbbbbbb");
  expect(facts).not.toContain(PLUS_SHA);
  expect(facts).toContain("v50 · installed v49");
  expect(facts).toContain("v32 · not installed");
  expect(facts).toContain("lite-upload.p12 · cdcdcdcd…cdcdcdcd");
  expect(facts).toContain("plus-upload.jks");
  expect(facts).not.toContain("plus-upload.jks · ");
});

it("makes the row a button that opens the folder once", async () => {
  const onOpenHome = vi.fn();
  await using screen = await render(
    <AutomationsBlock release={release} labels={labels} locale="en" onOpenHome={onOpenHome} />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Automations/ }));

  await userEvent.click(
    page.getByRole("button", { name: /Open folder ·.*Personal Android build/ }),
  );
  expect(onOpenHome).toHaveBeenCalledOnce();
});

it("renders a static row when there is no folder action", async () => {
  await using screen = await render(
    <AutomationsBlock release={release} labels={labels} locale="en" />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Automations/ }));

  expect(document.querySelector(".pd-group-threads button")).toBeNull();
  expect(document.querySelector(".pd-automation-row")?.tagName).toBe("DIV");
});
