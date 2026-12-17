import { describe, expect, it } from "@effect/vitest";

import {
  projectThreadContentPresentation,
  threadSyncStatusLabel,
} from "./threadContentPresentation";

describe("thread content presentation", () => {
  it("renders cached detail while its environment reconnects", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: true,
        cacheRead: true,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "ready" });
  });

  it.each(["error", "offline", "reconnecting"] as const)(
    "explains uncached detail while %s",
    (connectionState) => {
      expect(
        projectThreadContentPresentation({
          hasDetail: false,
          detailError: null,
          detailDeleted: false,
          cacheRead: true,
          connectionState,
        }),
      ).toEqual({
        kind: "unavailable",
        title: "Messages not cached",
        detail: "Reconnect this environment to load the conversation.",
      });
    },
  );

  it("waits for the local read before reporting a cache miss", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        cacheRead: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "loading" });
  });

  it("withholds empty/unavailable placeholders and hides 'Loading messages…' during warm refresh", () => {
    const presentation = projectThreadContentPresentation({
      hasDetail: false,
      detailError: null,
      detailDeleted: false,
      cacheRead: true,
      warmRefresh: true,
      connectionState: "connected",
    });
    expect(presentation).toEqual({ kind: "loading" });
    expect(
      threadSyncStatusLabel("synchronizing", presentation.kind, false, undefined, true),
    ).toBeNull();
    expect(threadSyncStatusLabel("synchronizing", presentation.kind, false, undefined, false)).toBe(
      "Loading messages…",
    );
  });
});
