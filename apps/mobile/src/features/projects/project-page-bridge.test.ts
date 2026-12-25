import { expect, it } from "vite-plus/test";
import { isProjectPageUrl, parseProjectPageAction, projectPageOrigin } from "./project-page-bridge";

it("accepts both WebView forms of the local document origin and rejects other documents", () => {
  expect(isProjectPageUrl(projectPageOrigin)).toBe(true);
  expect(isProjectPageUrl(projectPageOrigin + "/")).toBe(true);
  for (const value of [
    "null",
    "about:blank",
    "https://example.com",
    projectPageOrigin + ".example/",
    projectPageOrigin + "/other",
  ]) {
    expect(isProjectPageUrl(value)).toBe(false);
  }
});

it("only accepts recognized project actions with appropriate identifiers", () => {
  expect(
    parseProjectPageAction('{"kind":"project","projectId":"one","environmentId":"desk"}'),
  ).toEqual({ kind: "project", projectId: "one", environmentId: "desk" });
  expect(parseProjectPageAction('{"kind":"thread","threadId":"t"}')).toEqual({
    kind: "thread",
    threadId: "t",
  });
  expect(parseProjectPageAction('{"kind":"settings"}')).toEqual({ kind: "settings" });
  expect(parseProjectPageAction('{"kind":"open-link","url":"https://grafana.example"}')).toEqual({
    kind: "open-link",
    url: "https://grafana.example",
  });
  for (const value of [
    "null",
    "bad",
    '{"kind":"navigate","url":"https://example.com"}',
    '{"kind":"project","projectId":"one"}',
    '{"kind":"thread","threadId":9}',
    '{"kind":"open-link","url":"javascript:alert(1)"}',
    '{"kind":"open-link","url":"file:///etc/passwd"}',
    '{"kind":"open-link"}',
  ]) {
    expect(parseProjectPageAction(value)).toBe(null);
  }
});

it("takes the pulse, open-only and scheduled-task actions only when strictly shaped", () => {
  const parse = (action: object) => parseProjectPageAction(JSON.stringify(action));
  expect(parse({ kind: "open-only", openOnly: true })).toEqual({
    kind: "open-only",
    openOnly: true,
  });
  expect(parse({ kind: "open-only", openOnly: false })).toEqual({
    kind: "open-only",
    openOnly: false,
  });
  for (const filter of [null, "needsYou", "running", "prs", "history"]) {
    expect(parse({ kind: "pulse-filter", filter })).toEqual({ kind: "pulse-filter", filter });
  }
  expect(parse({ kind: "open-scheduled-task", taskId: "task-1" })).toEqual({
    kind: "open-scheduled-task",
    taskId: "task-1",
  });
  for (const action of [
    { kind: "open-only" },
    { kind: "open-only", openOnly: "true" },
    { kind: "open-only", openOnly: 1 },
    { kind: "pulse-filter" },
    { kind: "pulse-filter", filter: "everything" },
    { kind: "pulse-filter", filter: 3 },
    { kind: "open-scheduled-task" },
    { kind: "open-scheduled-task", taskId: "" },
    { kind: "open-scheduled-task", taskId: 7 },
  ]) {
    expect(parse(action)).toBe(null);
  }
});

it("drops the actions the single-column dashboard no longer has", () => {
  for (const kind of [
    "refresh",
    "usage",
    "expand",
    "preview",
    "organizeTopics",
    "moveThread",
    "renameTopic",
    "whatsapp",
    "task",
    "archive",
  ]) {
    expect(parseProjectPageAction(JSON.stringify({ kind, threadId: "t", taskId: "k" }))).toBe(null);
  }
});

it("takes the tasks view's actions only whole, with a one-line reason the server accepts", () => {
  const parse = (action: object) => parseProjectPageAction(JSON.stringify(action));
  const target = { issueId: "t3-a1", branch: "feat/tasks" };
  expect(parse({ kind: "work-view", view: "tasks" })).toEqual({ kind: "work-view", view: "tasks" });
  expect(parse({ kind: "tasks-refresh" })).toEqual({ kind: "tasks-refresh" });
  expect(parse({ kind: "branch-action", action: "restore", ...target })).toEqual({
    kind: "branch-action",
    action: "restore",
    ...target,
  });
  expect(
    parse({ kind: "branch-action", action: "abandon", reason: "superseded", ...target }),
  ).toEqual({ kind: "branch-action", action: "abandon", reason: "superseded", ...target });
  for (const action of [
    { kind: "work-view", view: "board" },
    { kind: "work-view" },
    { kind: "branch-action", action: "abandon", ...target },
    { kind: "branch-action", action: "abandon", reason: "   ", ...target },
    { kind: "branch-action", action: "abandon", reason: "x".repeat(201), ...target },
    { kind: "branch-action", action: "abandon", reason: "two\nlines", ...target },
    { kind: "branch-action", action: "abandon", reason: "bell\u0007", ...target },
    { kind: "branch-action", action: "delete", ...target },
    { kind: "branch-action", action: "restore", issueId: "", branch: "feat/tasks" },
    { kind: "branch-action", action: "restore", issueId: "t3-a1" },
  ]) {
    expect(parse(action)).toBe(null);
  }
});

it("takes a project selection toggle only with a selection key", () => {
  const parse = (action: object) => parseProjectPageAction(JSON.stringify(action));
  expect(parse({ kind: "toggle-project", selectionKey: "scope-1" })).toEqual({
    kind: "toggle-project",
    selectionKey: "scope-1",
  });
  expect(parse({ kind: "toggle-project" })).toBe(null);
  expect(parse({ kind: "toggle-project", selectionKey: "" })).toBe(null);
  expect(parse({ kind: "toggle-project", selectionKey: 3 })).toBe(null);
});

it("accepts only known project directory densities", () => {
  const parse = (action: object) => parseProjectPageAction(JSON.stringify(action));
  for (const density of ["icon", "compact", "full", "expanded"]) {
    expect(parse({ kind: "density", density })).toEqual({ kind: "density", density });
  }
  for (const action of [
    { kind: "density" },
    { kind: "density", density: "tiny" },
    { kind: "density", density: 2 },
  ]) {
    expect(parse(action)).toBe(null);
  }
});
