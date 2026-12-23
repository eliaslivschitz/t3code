import { describe, expect, it } from "vite-plus/test";

import {
  coversPage,
  pagesOnScreen,
  restartReturnsTo,
  restartWhileIdle,
  updateChanges,
} from "./private-update-rules";

describe("a restart nobody asked for", () => {
  it("never happens while the app is in use, also when someone returns during the save", async () => {
    const steps: string[] = [];
    const run = (idle: boolean[]) =>
      restartWhileIdle({
        isIdle: () => idle.shift() === true,
        save: async () => void steps.push("save"),
        restart: async () => void steps.push("restart"),
      });

    expect(await run([false])).toBe(false);
    expect(steps).toEqual([]);
    expect(await run([true, false])).toBe(false);
    expect(steps).toEqual(["save"]);
    expect(await run([true, true])).toBe(true);
    expect(steps).toEqual(["save", "save", "restart"]);
  });

  it("leaves pages alone that can hold something unsent", () => {
    const returnsTo = (pathname: string, inUse = false) =>
      restartReturnsTo({ pathname, tab: "threads", inUse });

    expect(returnsTo("/")).toBe(true);
    expect(returnsTo("/threads/environment/thread")).toBe(true);
    // An open WhatsApp conversation, a draft, a form, a sheet over a chat.
    expect(returnsTo("/", true)).toBe(false);
    expect(returnsTo("/threads")).toBe(false);
    expect(returnsTo("/settings/hooks")).toBe(false);
    expect(returnsTo("/threads/environment/thread/git")).toBe(false);

    const home = { name: "Home" };
    const chat = { name: "Thread", params: { environmentId: "environment", threadId: "thread" } };
    const covers = (...routes: Parameters<typeof coversPage>[0]["routes"]) =>
      coversPage({ index: routes.length - 1, routes });
    expect(covers(home, chat, chat)).toBe(false);
    // The studio that opened the chat, and a new chat that is not sent yet.
    expect(covers(home, { name: "Studio" }, chat)).toBe(true);
    expect(covers(home, { name: "Thread", params: { draft: {} } }, chat)).toBe(true);
  });
});

it("tells what an update adds to the running version, by the page it changes", () => {
  const manifest = {
    extra: {
      t3Changes: [
        { c: "ddddddddd", s: "louder studio", p: ["studio"] },
        { c: "ccccccccc" },
        { c: "bbbbbbbbb", s: "faster chat list", p: ["whatsapp"] },
        { c: "aaaaaaaaa", s: "older", p: ["threads"] },
      ],
    },
  };
  const subjects = (version?: string) =>
    updateChanges(manifest, version).map((change) => change.subject);

  expect(subjects("2.6.2+aaaaaaaaa")).toEqual(["louder studio", "faster chat list"]);
  // The running build can be a commit that brought this app nothing.
  expect(subjects("2.6.2+ccccccccc")).toEqual(["louder studio"]);
  // The running build is not in the list, or it has no commit yet.
  expect(subjects("2.6.2+000000000")).toHaveLength(3);
  expect(subjects(undefined)).toHaveLength(3);
  expect(updateChanges({ extra: {} }, "2.6.2")).toEqual([]);

  expect(pagesOnScreen("/", "pullRequests")).toEqual(["pull-requests"]);
  expect(pagesOnScreen("/threads/environment/thread/files", "threads")).toContain("files");
});
