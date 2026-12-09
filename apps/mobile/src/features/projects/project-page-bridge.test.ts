import { expect, it, vi } from "vite-plus/test";
import {
  dispatchProjectTopicAction,
  isProjectPageUrl,
  parseProjectPageAction,
  projectPageOrigin,
} from "./project-page-bridge";
import { THREAD_TOPIC_MAX_LENGTH } from "@t3tools/shared/projectDashboardCopy";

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

it("dispatches organize, move, and rename to the project commands", () => {
  const organize = vi.fn();
  const move = vi.fn();
  const rename = vi.fn();
  const commands = { organize, move, rename };
  dispatchProjectTopicAction({ kind: "organizeTopics" }, true, commands);
  dispatchProjectTopicAction(
    { kind: "moveThread", threadId: "thread-1", topic: "Billing" },
    true,
    commands,
  );
  dispatchProjectTopicAction(
    { kind: "moveThread", threadId: "thread-1", topic: null },
    true,
    commands,
  );
  dispatchProjectTopicAction(
    { kind: "renameTopic", from: "Billing", to: "Payments" },
    true,
    commands,
  );
  dispatchProjectTopicAction({ kind: "organizeTopics" }, false, commands);
  expect(organize).toHaveBeenCalledOnce();
  expect(move).toHaveBeenNthCalledWith(1, "thread-1", "Billing");
  expect(move).toHaveBeenNthCalledWith(2, "thread-1", null);
  expect(rename).toHaveBeenCalledWith("Billing", "Payments");
});

it("only accepts recognized project actions with appropriate identifiers", () => {
  expect(
    parseProjectPageAction('{"kind":"project","projectId":"one","environmentId":"desk"}'),
  ).toEqual({ kind: "project", projectId: "one", environmentId: "desk" });
  expect(parseProjectPageAction('{"kind":"organizeTopics"}')).toEqual({ kind: "organizeTopics" });
  expect(parseProjectPageAction('{"kind":"moveThread","threadId":"t","topic":"Billing"}')).toEqual({
    kind: "moveThread",
    threadId: "t",
    topic: "Billing",
  });
  expect(parseProjectPageAction('{"kind":"moveThread","threadId":"t","topic":null}')).toEqual({
    kind: "moveThread",
    threadId: "t",
    topic: null,
  });
  expect(parseProjectPageAction('{"kind":"renameTopic","from":"Billing","to":"Payments"}')).toEqual(
    {
      kind: "renameTopic",
      from: "Billing",
      to: "Payments",
    },
  );
  expect(parseProjectPageAction('{"kind":"moveThread","threadId":"t"}')).toBeNull();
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

it("rejects topic names the server would refuse and trims the rest", () => {
  const move = (topic: unknown) =>
    parseProjectPageAction(JSON.stringify({ kind: "moveThread", threadId: "t", topic }));
  const rename = (from: unknown, to: unknown) =>
    parseProjectPageAction(JSON.stringify({ kind: "renameTopic", from, to }));
  expect(move("  Billing ")).toEqual({ kind: "moveThread", threadId: "t", topic: "Billing" });
  for (const topic of [
    "",
    "   ",
    "two\nlines",
    "bell\u0007",
    "a".repeat(THREAD_TOPIC_MAX_LENGTH + 1),
    7,
  ]) {
    expect(move(topic)).toBeNull();
    expect(rename("Billing", topic)).toBeNull();
    expect(rename(topic, "Billing")).toBeNull();
  }
  expect(move("a".repeat(THREAD_TOPIC_MAX_LENGTH))).not.toBeNull();
  expect(
    parseProjectPageAction(JSON.stringify({ kind: "moveThread", threadId: "", topic: null })),
  ).toBeNull();
  expect(rename(" Billing", "Payments ")).toEqual({
    kind: "renameTopic",
    from: "Billing",
    to: "Payments",
  });
});
