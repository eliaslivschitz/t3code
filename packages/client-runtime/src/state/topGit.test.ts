import { ThreadId, type TopGitIntakePreviewEvent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { reduceTopGitIntakePreviews } from "./topGit.ts";

const makePreview = (
  previewId: string,
  phase: TopGitIntakePreviewEvent["phase"],
): TopGitIntakePreviewEvent => ({
  previewId,
  threadId: ThreadId.make("thread-1"),
  sourceEventId: `evt-${previewId}`,
  phase,
  requiresConfirm: phase === "awaiting-confirm",
  questions: [],
  topics: [],
  summary: null,
  updatedAt: "2026-12-07T10:00:00.000Z",
});

describe("reduceTopGitIntakePreviews", () => {
  it("keeps another message's awaiting-confirm card when a later message finishes done", () => {
    let list: readonly TopGitIntakePreviewEvent[] = [];
    list = reduceTopGitIntakePreviews(list, makePreview("preview-a", "awaiting-confirm"));
    list = reduceTopGitIntakePreviews(list, makePreview("preview-b", "triaging"));
    expect(list.map((item) => item.previewId)).toEqual(["preview-a", "preview-b"]);

    list = reduceTopGitIntakePreviews(list, makePreview("preview-b", "done"));
    expect(list.map((item) => item.previewId)).toEqual(["preview-a"]);
    expect(list[0]?.phase).toBe("awaiting-confirm");

    list = reduceTopGitIntakePreviews(list, makePreview("preview-a", "routing"));
    expect(list).toHaveLength(1);
    expect(list[0]?.phase).toBe("routing");

    list = reduceTopGitIntakePreviews(list, makePreview("preview-a", "dismissed"));
    expect(list).toEqual([]);
  });
});
