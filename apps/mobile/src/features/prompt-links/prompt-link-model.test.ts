import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { describe, expect, it } from "vite-plus/test";

import {
  linkedThreadDraftAction,
  promptLinkMobilePath,
  promptLinkSearchFromParams,
  stepPendingPromptLink,
} from "./prompt-link-model";
import { openPromptLinkInPlus } from "./plusPromptLink";

it("names a thread as this app's links do and leaves the query as written", () => {
  const query = "?prompt=%D7%A9%20a%2Bb+c%26d&model=5";
  expect(promptLinkMobilePath(`/new${query}`)).toBe(`/new${query}`);
  expect(promptLinkMobilePath(`/env/thread${query}`)).toBe(`/threads/env/thread${query}`);
  expect(promptLinkMobilePath(`/new/thread${query}`)).toBe(`/threads/new/thread${query}`);
});

it("hands Lite's links to T3Code+ as written, and says why it could not", async () => {
  const opened: string[] = [];
  const open = (openPromptLink: (url: string) => Promise<void>) =>
    openPromptLinkInPlus({ openPromptLink }, "/env/thread?prompt=a%2Bb+c%26d");
  expect(await open(async (url) => void opened.push(url))).toBe("opened");
  expect(opened).toEqual(["t3code://threads/env/thread?prompt=a%2Bb+c%26d"]);
  const missing = Object.assign(new Error("missing"), { code: "plus_missing" });
  expect(await open(() => Promise.reject(missing))).toBe("plus-missing");
  expect(await open(() => Promise.reject(new Error("denied")))).toBe("failed");
  expect(await openPromptLinkInPlus({}, "/new?prompt=x")).toBe("lite-outdated");
});

describe("promptLinkSearchFromParams", () => {
  it("round-trips decoded route params into the shared parser", () => {
    const search = promptLinkSearchFromParams({
      prompt: "Fix the bug & add tests = done?",
      repo: ["pingdotgg/t3code", "ignored/second"],
      provider: "codex",
      screen: "NewTask",
    });

    expect(parseNewThreadLink(search ?? "")).toEqual({
      ok: true,
      value: {
        kind: "new",
        prompt: { text: "Fix the bug & add tests = done?", hiddenCharacters: 0 },
        repository: {
          host: "github.com",
          path: "pingdotgg/t3code",
          url: "https://github.com/pingdotgg/t3code",
        },
        provider: "codex",
        model: null,
      },
    });
  });
});

describe("stepPendingPromptLink", () => {
  const waiting = "repo=t3tools%2Ft3code";

  it("holds a link on its screen until its target is ready, then resolves it once", () => {
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: false })).toEqual({
      pending: waiting,
      resolve: null,
    });
    expect(stepPendingPromptLink(waiting, { screenOnStack: true, ready: true })).toEqual({
      pending: null,
      resolve: waiting,
    });
  });
});

describe("linkedThreadDraftAction", () => {
  it("asks before replacing a draft that holds attachments, even with no or matching text", () => {
    expect(linkedThreadDraftAction("   ", "Hello", false)).toBe("fill");
    expect(linkedThreadDraftAction("Hello", "Hello", false)).toBe("keep");
    expect(linkedThreadDraftAction("", "Hello", true)).toBe("ask");
    expect(linkedThreadDraftAction("Hello", "Hello", true)).toBe("ask");
  });
});
