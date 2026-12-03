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
  for (const value of [
    "null",
    "bad",
    '{"kind":"navigate","url":"https://example.com"}',
    '{"kind":"project","projectId":"one"}',
    '{"kind":"thread","threadId":9}',
  ]) {
    expect(parseProjectPageAction(value)).toBe(null);
  }
});
