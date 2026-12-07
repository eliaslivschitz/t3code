import { ThreadId, type TopGitIntakePreviewEvent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { hasNavigableTopGitPreviewTarget, reduceTopGitIntakePreviews } from "./topGit.ts";

const makePreview = (
  previewId: string,
  phase: TopGitIntakePreviewEvent["phase"],
  topics: TopGitIntakePreviewEvent["topics"] = [],
): TopGitIntakePreviewEvent => ({
  previewId,
  threadId: ThreadId.make("thread-1"),
  sourceEventId: `evt-${previewId}`,
  phase,
  requiresConfirm: phase === "awaiting-confirm",
  questions: [],
  topics,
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

  it("retains completed done previews that target another thread until dismissed and caps retained done cards", () => {
    const routedTopic = (targetThreadId: string): TopGitIntakePreviewEvent["topics"][number] => ({
      id: "topic-2",
      title: "Split task",
      excerpt: "Split task",
      kind: "technical",
      targetAction: "new-thread",
      targetThreadId: ThreadId.make(targetThreadId),
      confidence: 0.96,
    });

    const selfDone = makePreview("preview-self", "done", [routedTopic("thread-1")]);
    expect(hasNavigableTopGitPreviewTarget(selfDone)).toBe(false);
    expect(reduceTopGitIntakePreviews([], selfDone)).toEqual([]);

    let list: readonly TopGitIntakePreviewEvent[] = [];
    list = reduceTopGitIntakePreviews(list, makePreview("preview-1", "routing"));
    const done1 = makePreview("preview-1", "done", [routedTopic("thread-2")]);
    expect(hasNavigableTopGitPreviewTarget(done1)).toBe(true);
    list = reduceTopGitIntakePreviews(list, done1);
    expect(list.map((item) => `${item.previewId}:${item.phase}`)).toEqual(["preview-1:done"]);

    list = reduceTopGitIntakePreviews(
      list,
      makePreview("preview-2", "done", [routedTopic("thread-3")]),
    );
    list = reduceTopGitIntakePreviews(
      list,
      makePreview("preview-3", "done", [routedTopic("thread-4")]),
    );
    list = reduceTopGitIntakePreviews(
      list,
      makePreview("preview-4", "done", [routedTopic("thread-5")]),
    );
    expect(list.map((item) => item.previewId)).toEqual(["preview-2", "preview-3", "preview-4"]);

    list = reduceTopGitIntakePreviews(list, makePreview("preview-3", "dismissed"));
    expect(list.map((item) => item.previewId)).toEqual(["preview-2", "preview-4"]);
  });
});
