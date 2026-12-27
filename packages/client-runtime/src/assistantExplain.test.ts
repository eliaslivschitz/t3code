import { describe, expect, it } from "vite-plus/test";

import { latestSideChatExplainReply } from "./assistantExplain.ts";

describe("latestSideChatExplainReply", () => {
  it("ignores forked parent assistant messages before the side chat prompt", () => {
    expect(
      latestSideChatExplainReply([
        { item: { type: "assistant_message", status: "completed", text: "Parent history" } },
        { item: { type: "user_message", status: "completed", text: "Explain Fold" } },
      ]),
    ).toBeNull();
  });

  it("returns the latest reply after the last user message with streaming status", () => {
    expect(
      latestSideChatExplainReply([
        { item: { type: "assistant_message", status: "completed", text: "Parent history" } },
        { item: { type: "user_message", status: "completed", text: "Explain Fold" } },
        {
          item: {
            type: "assistant_message",
            status: "in_progress",
            text: "Fold is the phone...",
          },
        },
      ]),
    ).toEqual({ text: "Fold is the phone...", streaming: true });

    expect(
      latestSideChatExplainReply([
        { item: { type: "user_message", status: "completed", text: "Explain Fold" } },
        { item: { type: "assistant_message", status: "completed", text: "First explanation" } },
        { item: { type: "user_message", status: "completed", text: "Give an example" } },
        { item: { type: "assistant_message", status: "completed", text: "Example reply" } },
      ]),
    ).toEqual({ text: "Example reply", streaming: false });
  });
});
