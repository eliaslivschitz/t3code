import type { ThreadPageSpeech, ThreadPageState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadPageOutbox,
  splitThreadPageSpeech,
  trackHeardWords,
  type ThreadPageSendResult,
} from "./threadPageSpeech.ts";

describe("splitThreadPageSpeech", () => {
  it("attaches the words heard after the hold began, including ones the live text never showed", () => {
    let heard = trackHeardWords([], "ship it", 1_000);
    // The engine revised a word it had already shown; the earlier ones keep their time.
    heard = trackHeardWords(heard, "ship it but", 3_000);
    expect(
      splitThreadPageSpeech({
        transcript: "Ship it, but rename this one.",
        heard,
        voiced: [],
        heldSince: 2_500,
      }),
    ).toEqual({ attached: "but rename this one.", pending: "Ship it," });
  });

  it("ignores silence before a hold when there is no live text", () => {
    const transcript = "fix this bug";
    // A minute of reading in silence, then three seconds of holding and talking.
    const voiced = [60_500, 61_000, 61_500, 62_000];
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced, heldSince: 60_000 })).toEqual({
      attached: "fix this bug",
    });
    expect(
      splitThreadPageSpeech({
        transcript: "one two three four",
        heard: [],
        voiced: [1_000, 2_000, 61_000, 62_000],
        heldSince: 60_000,
      }),
    ).toEqual({ attached: "three four", pending: "one two" });
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced: [], heldSince: 5 })).toEqual({
      attached: transcript,
    });
    expect(splitThreadPageSpeech({ transcript, heard: [], voiced, heldSince: undefined })).toEqual({
      pending: transcript,
    });
  });
});

describe("createThreadPageOutbox", () => {
  const state = { revision: "r" } as ThreadPageState;
  const accepted: ThreadPageSendResult = { _tag: "Accepted", state };

  it("retries the same interaction with its speech, and sends after it", async () => {
    const calls: Array<string> = [];
    const speech: ThreadPageSpeech = { attached: "rename this" };
    let failures = 2;
    const outbox = createThreadPageOutbox({
      take: async (heldMs) => (heldMs === undefined ? undefined : speech),
      restore: () => calls.push("restore"),
      interact: async (interaction, said) => {
        calls.push(`interact ${interaction.id} ${said?.attached ?? "-"}`);
        return failures-- > 0 ? { _tag: "Rejected", retry: true } : accepted;
      },
      flush: async () => {
        calls.push("flush");
        return accepted;
      },
      onState: () => calls.push("state"),
      onRejected: () => calls.push("rejected"),
      newId: () => "new",
      wait: async () => {},
    });
    void outbox.interact({ id: "e1", itemId: "Q1", kind: "hold", value: "" }, 900);
    await outbox.flush();
    expect(calls).toEqual([
      "interact e1 rename this",
      "interact e1 rename this",
      "interact e1 rename this",
      "state",
      "flush",
      "state",
    ]);
  });

  it("gives the speech back when the interaction is refused for good", async () => {
    const restored: Array<ThreadPageSpeech> = [];
    const outbox = createThreadPageOutbox({
      take: async () => ({ pending: "and one more thing" }),
      restore: (speech) => restored.push(speech),
      interact: async () => ({ _tag: "Rejected", retry: false }),
      flush: async () => accepted,
      onState: () => {},
      onRejected: () => {},
      newId: () => "new",
      wait: async () => {},
    });
    await outbox.interact({ id: "e1", itemId: "gone", kind: "tap", value: "" }, undefined);
    expect(restored).toEqual([{ pending: "and one more thing" }]);
  });
});
