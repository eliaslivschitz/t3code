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
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
      }),
    ).toEqual({ kind: "ready" });
  });

  it("explains uncached detail while disconnected instead of loading forever", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "error",
      }),
    ).toEqual({
      kind: "unavailable",
      title: "Messages not cached",
      detail: "Reconnect this environment to load the conversation.",
    });
  });

  it("withholds empty/unavailable placeholders and hides 'Loading messages…' during warm refresh", () => {
    const presentation = projectThreadContentPresentation({
      hasDetail: false,
      detailError: null,
      detailDeleted: false,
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
