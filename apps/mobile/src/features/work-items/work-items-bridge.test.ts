import { describe, expect, it } from "vite-plus/test";

import {
  isWorkItemsPageUrl,
  parseWorkItemsPageAction,
  workItemsPageOrigin,
} from "./work-items-bridge";

describe("work-items-bridge", () => {
  it("accepts only the bundled work-items origin URL", () => {
    expect(isWorkItemsPageUrl(workItemsPageOrigin)).toBe(true);
    expect(isWorkItemsPageUrl(`${workItemsPageOrigin}/`)).toBe(true);
    expect(isWorkItemsPageUrl(`${workItemsPageOrigin}/evil`)).toBe(false);
    expect(isWorkItemsPageUrl("https://example.com/")).toBe(false);
    expect(isWorkItemsPageUrl("javascript:alert(1)")).toBe(false);
  });

  it("parses valid bridge actions", () => {
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "ready" }))).toEqual({ kind: "ready" });
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "retry" }))).toEqual({ kind: "retry" });
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "dismissUndo" }))).toEqual({
      kind: "dismissUndo",
    });
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "dismissActionError" }))).toEqual({
      kind: "dismissActionError",
    });
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({
          kind: "toggle",
          environmentId: "env-1",
          id: "wi-1",
          status: "done",
        }),
      ),
    ).toEqual({
      kind: "toggle",
      environmentId: "env-1",
      id: "wi-1",
      status: "done",
    });
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({ kind: "delete", environmentId: "env-1", id: "wi-1" }),
      ),
    ).toEqual({ kind: "delete", environmentId: "env-1", id: "wi-1" });
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({ kind: "restore", environmentId: "env-1", id: "wi-1" }),
      ),
    ).toEqual({ kind: "restore", environmentId: "env-1", id: "wi-1" });
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({ kind: "expand", environmentId: "env-1", id: "wi-1" }),
      ),
    ).toEqual({ kind: "expand", environmentId: "env-1", id: "wi-1" });
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "collapse" }))).toEqual({
      kind: "collapse",
    });
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({ kind: "openThread", environmentId: "env-1", threadId: "thread-1" }),
      ),
    ).toEqual({ kind: "openThread", environmentId: "env-1", threadId: "thread-1" });
  });

  it("rejects malformed or invalid actions", () => {
    expect(parseWorkItemsPageAction("not-json")).toBeNull();
    expect(parseWorkItemsPageAction(JSON.stringify({ kind: "unknown" }))).toBeNull();
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({
          kind: "create",
          environmentId: "env-1",
          title: "Ship Phase 1B",
          home: { _tag: "environment" },
        }),
      ),
    ).toBeNull();
    expect(
      parseWorkItemsPageAction(
        JSON.stringify({ kind: "toggle", environmentId: "env-1", id: "wi-1", status: "bogus" }),
      ),
    ).toBeNull();
    expect(
      parseWorkItemsPageAction(JSON.stringify({ kind: "delete", environmentId: "", id: "wi-1" })),
    ).toBeNull();
    expect(
      parseWorkItemsPageAction(JSON.stringify({ kind: "openThread", environmentId: "env-1" })),
    ).toBeNull();
  });
});
