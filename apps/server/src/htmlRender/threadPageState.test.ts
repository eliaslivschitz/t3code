import { describe, expect, it } from "@effect/vitest";
import { THREAD_PAGE_MESSAGE_RECORD } from "@t3tools/contracts/threadPage";

import {
  applyAcks,
  applyConcierge,
  beginFlush,
  completeFlush,
  emptyPage,
  failFlush,
  MAX_BATCH_ATTEMPTS,
  readStoredPage,
  recordInteraction,
  unansweredEvents,
  viewState,
  writeStoredPage,
  type StoredPage,
} from "./threadPageState.ts";

const declared = [
  { id: "Q1", label: "Release path" },
  { id: "FIX-51", label: undefined },
];
const known = new Set(declared.map((item) => item.id));

const record = (
  page: StoredPage,
  id: string,
  itemId: string,
  kind: "emoji" | "comment" | "answer" | "clear" | "tap" | "hold",
  value: string,
  speech?: { attached?: string; pending?: string },
) => {
  const result = recordInteraction(page, { id, itemId, kind, value }, speech, known, 1_000);
  if (result._tag !== "Recorded") throw new Error(result._tag);
  return result.page;
};

/** What the concierge is given when it starts on this interaction. */
const turnOn = (page: StoredPage, id: string) => ({
  page,
  events: page.events.filter((event) => event.id === id),
});

describe("thread page interactions", () => {
  it("records a retried interaction once and refuses items the page does not declare", () => {
    const page = record(emptyPage, "r-00000001", "FIX-51", "emoji", "👍");
    const again = { id: "r-00000001", itemId: "FIX-51", kind: "emoji", value: "👍" } as const;
    expect(recordInteraction(page, again, undefined, known, 2_000)._tag).toBe("Duplicate");
    const stranger = { ...again, id: "r-00000002", itemId: "OTHER-THREAD" };
    expect(recordInteraction(page, stranger, undefined, known, 2_000)._tag).toBe("UnknownItem");
  });

  it("has nothing to send after the reader takes back what was never sent", () => {
    let page = record(emptyPage, "r-00000001", "FIX-51", "comment", "do this on mobile too");
    page = record(page, "r-00000002", "FIX-51", "emoji", "👎");
    page = record(page, "r-00000003", "FIX-51", "clear", "r-00000001");
    page = record(page, "r-00000004", "FIX-51", "clear", "👎");
    // A press with nothing said is for the concierge, not something to wake the agent for.
    page = record(page, "r-00000005", "Q1", "tap", "");
    page = record(page, "r-00000006", "Q1", "answer", "Ship it");
    page = record(page, "r-00000007", "Q1", "answer", "Wait");
    expect(
      viewState(page, declared, 1_000).items.find((item) => item.itemId === "Q1"),
    ).toMatchObject({ answer: "Wait", unsentAnswerId: "r-00000007", pending: true });
    page = record(page, "r-00000008", "Q1", "clear", "r-00000007");
    // On another device, which still showed it.
    page = record(page, "r-00000009", "Q1", "clear", "r-00000007");
    expect(viewState(page, declared, 1_000)).toMatchObject({ pending: 0 });
    expect(beginFlush(page, declared, "thread_page_ack")).toBeUndefined();
  });

  it("goes back to the answer the agent has, and tells it of one taken back too late", () => {
    const answered = record(emptyPage, "r-00000001", "Q1", "answer", "Ship it");
    const leaving = beginFlush(answered, declared, "thread_page_ack")!;
    // Changed while the first one is on its way: that message stays as it is.
    const changed = record(leaving, "r-00000002", "Q1", "answer", "Wait");
    expect(changed.flushing).toEqual(leaving.flushing);
    const sent = completeFlush(changed, 2_000);
    const undone = record(sent, "r-00000003", "Q1", "clear", "r-00000002");
    expect(viewState(undone, declared, 2_000).items[0]).toMatchObject({
      answer: "Ship it",
      status: "sent",
      pending: false,
    });

    const late = record(sent, "r-00000004", "Q1", "clear", "r-00000001");
    expect(viewState(late, declared, 2_000).items[0]!.answer).toBeUndefined();
    expect(beginFlush(late, declared, "thread_page_ack")!.flushing!.text).toContain(
      "cleared the answer",
    );
  });

  it("sends one batch, the same bytes on retry, and keeps what arrived meanwhile", () => {
    let page = record(emptyPage, "r-00000001", "FIX-51", "comment", "also on mobile");
    page = record(page, "r-00000002", "Q1", "answer", "Ship it");
    page = record(page, "r-00000003", "Q1", "hold", "", {
      attached: "this one first",
      pending: "I think we are close",
    });
    const begun = beginFlush(page, declared, "thread_page_ack")!;
    // Page order, not click order; every spoken word verbatim. The thread shows the first part.
    const [shown, forAgent] = begun.flushing!.text.split(THREAD_PAGE_MESSAGE_RECORD);
    expect(shown).toBe(
      [
        "- Release path: Ship it · 👆 · 🎤 “I think we are close” · 🎤 “this one first”",
        "- FIX-51: “also on mobile”",
      ].join("\n"),
    );
    expect(forAgent!.indexOf("- Q1 (Release path):")).toBeLessThan(forAgent!.indexOf("- FIX-51:"));
    expect(forAgent).toContain('"this one first"');
    expect(forAgent).toContain('"I think we are close"');
    expect(forAgent).toContain(`passing batchId "${begun.flushing!.batchId}"`);

    // The dispatch failed and the reader reacted again: the retry is the stored batch, untouched.
    const failed = record({ ...begun, sendFailed: true }, "r-00000004", "FIX-51", "emoji", "👍");
    const retried = beginFlush(failed, declared, "thread_page_ack")!;
    expect(retried.flushing).toEqual(begun.flushing);

    const sent = completeFlush(retried, 5_000);
    const state = viewState(sent, declared, 5_000);
    expect(state.sendFailed).toBe(false);
    expect(state.items.find((item) => item.itemId === "Q1")).toMatchObject({
      status: "sent",
      pending: false,
    });
    expect(state.items.find((item) => item.itemId === "FIX-51")).toMatchObject({ pending: true });
    expect(state.pending).toBe(1);
    expect(beginFlush(sent, declared, "thread_page_ack")!.flushing!.batchId).not.toBe(
      begun.flushing!.batchId,
    );
  });

  it("forwards up to what the concierge saw, a silent press included", () => {
    // Its own turn failed, so the concierge never decided on it; it must not arrive after the rest.
    let page = record(emptyPage, "r-00000000", "FIX-51", "comment", "an older remark");
    page = record(page, "r-00000001", "Q1", "tap", "");
    const quiet = { replies: [], patches: [], remember: undefined };
    page = applyConcierge(
      page,
      turnOn(page, "r-00000001"),
      { ...quiet, forwardMessage: "The reader approved the release path.", forwardNow: true },
      declared,
      1_500,
    );
    // Arrived while the concierge was answering; it has not decided anything about this one.
    page = record(page, "r-00000002", "FIX-51", "comment", "wait for me");
    const begun = beginFlush(page, declared, "thread_page_ack", new Set(["r-00000001"]))!;
    expect(begun.flushing!.eventIds).toEqual(["r-00000000", "r-00000001"]);
    expect(begun.flushing!.text).toContain("The reader approved the release path.");
    expect(begun.flushing!.text).not.toContain("wait for me");
    const sent = completeFlush(begun, 2_000);
    expect(sent.forwards).toEqual([]);
    expect(viewState(sent, declared, 2_000)).toMatchObject({ pending: 1 });

    // A summary of interactions that were already sent has no message left to ride on.
    const late = applyConcierge(
      sent,
      turnOn(sent, "r-00000001"),
      { ...quiet, forwardMessage: "Late.", forwardNow: false },
      declared,
      2_500,
    );
    expect(late.forwards).toEqual([]);

    // A choice is not the concierge's to answer or to send, unless something was said with it.
    const chosen = record(emptyPage, "r-00000003", "Q1", "answer", "Ship it");
    expect(unansweredEvents(chosen, 1_000)).toEqual([]);
    const argued = record(chosen, "r-00000004", "Q1", "answer", "Wait", { attached: "why now?" });
    expect(unansweredEvents(argued, 1_000).map(({ id }) => id)).toEqual(["r-00000004"]);
  });

  it("keeps what was said with a reaction the reader took back", () => {
    let page = record(emptyPage, "r-00000001", "Q1", "emoji", "👍", { attached: "only on web" });
    page = record(page, "r-00000002", "Q1", "clear", "👍");
    const text = beginFlush(page, declared, "thread_page_ack")!.flushing!.text;
    expect(text).toContain('took back "👍"');
    expect(text).toContain('"only on web"');
  });

  it("answers the oldest interactions first and gives up on a batch the thread keeps refusing", () => {
    let page = emptyPage;
    for (let index = 0; index < 14; index += 1) {
      page = record(page, `r-${String(index).padStart(8, "0")}`, "Q1", "tap", "");
    }
    expect(unansweredEvents(page, 1_000)[0]!.id).toBe("r-00000000");

    let stuck = beginFlush(
      record(emptyPage, "r-00000001", "Q1", "comment", "go"),
      declared,
      "thread_page_ack",
    )!;
    const first = stuck.flushing!.batchId;
    for (let attempt = 0; attempt < MAX_BATCH_ATTEMPTS; attempt += 1) stuck = failFlush(stuck);
    expect(stuck.flushing).toBeUndefined();
    expect(beginFlush(stuck, declared, "thread_page_ack")!.flushing!.batchId).not.toBe(first);
  });

  it("survives a round trip through the sidecar and starts over from an unreadable one", () => {
    const page = record(emptyPage, "r-00000001", "FIX-51", "emoji", "👍");
    expect(readStoredPage(writeStoredPage(page))).toEqual(page);
    expect(readStoredPage("{not json")).toEqual(emptyPage);
  });

  it("shows the agent's answer on the item and reports ids it cannot place", () => {
    const page = record(emptyPage, "r-00000001", "FIX-51", "emoji", "👍");
    const acked = applyAcks(
      page,
      [
        { itemId: "FIX-51", status: "done", note: "merged" },
        { itemId: "NOPE", status: "done" },
      ],
      known,
    );
    expect(acked.unknown).toEqual(["NOPE"]);
    expect(viewState(acked.page, declared, 1_000).items[0]).toMatchObject({
      status: "done",
      note: "merged",
    });

    // The reader followed up before the agent finished: the first batch's answer is not the
    // second's, and the follow-up does not inherit the old note.
    const firstBatch = completeFlush(beginFlush(page, declared, "thread_page_ack")!, 2_000);
    const first = firstBatch.items["FIX-51"]!.batchId!;
    const followed = record(
      applyAcks(firstBatch, [{ itemId: "FIX-51", status: "handling", note: "on it" }], known, first)
        .page,
      "r-00000002",
      "FIX-51",
      "comment",
      "and the tests",
    );
    const secondBatch = completeFlush(beginFlush(followed, declared, "thread_page_ack")!, 3_000);
    expect(secondBatch.items["FIX-51"]).toMatchObject({ status: "sent" });
    expect(secondBatch.items["FIX-51"]!.note).toBeUndefined();
    const lateAck = applyAcks(secondBatch, [{ itemId: "FIX-51", status: "done" }], known, first);
    expect(lateAck.stale).toEqual(["FIX-51"]);
    expect(lateAck.page.items["FIX-51"]).toMatchObject({ status: "sent" });
  });

  it("keeps the concierge's reply and patches, and drops a patch for an item that is gone", () => {
    const page = record(emptyPage, "r-00000001", "FIX-51", "tap", "");
    expect(viewState(page, declared, 1_000).items[0]).toMatchObject({ thinking: true });
    const answered = applyConcierge(
      page,
      turnOn(page, "r-00000001"),
      {
        replies: [{ itemId: "FIX-51", text: "סימנתי" }],
        patches: [
          { id: "p1", itemId: "FIX-51", op: "addClass", value: "picked" },
          { id: "p2", itemId: "GONE", op: "addClass", value: "picked" },
        ],
        forwardMessage: undefined,
        remember: undefined,
        forwardNow: false,
      },
      declared,
      2_000,
    );
    const state = viewState(answered, declared, 2_000);
    expect(state.items[0]).toMatchObject({ reply: "סימנתי", thinking: false, failed: false });
    expect(state.patches.map((patch) => patch.id)).toEqual(["p1"]);
    // What it said holds until the agent has answered what it was about, in words or not.
    const send = (from: StoredPage) =>
      completeFlush(beginFlush(from, declared, "thread_page_ack")!, 3_000);
    const ack = (from: StoredPage) =>
      applyAcks(from, [{ itemId: "FIX-51", status: "handling" }], known).page;
    const replyOn = (from: StoredPage) => viewState(from, declared, 3_000).items[0]!.reply;
    expect(replyOn(ack(answered))).toBe("סימנתי");
    const sent = send(record(answered, "r-00000003", "FIX-51", "comment", "and the tests"));
    expect(replyOn(sent)).toBe("סימנתי");
    expect(replyOn(ack(sent))).toBeUndefined();
    // Nor does it come back with what the reader sends after that.
    const later = send(record(ack(sent), "r-00000004", "FIX-51", "emoji", "👍"));
    expect(replyOn(later)).toBeUndefined();

    // The reader chose while the concierge was still writing. Its words may be about another choice,
    // so nothing comes of them and it is asked again.
    const chosen = record(page, "r-00000002", "FIX-51", "answer", "Later");
    const words = {
      replies: [{ itemId: "FIX-51", text: "Now, then." }],
      patches: [{ id: "p1", itemId: "FIX-51", op: "addClass", value: "picked" } as const],
      forwardMessage: undefined,
      remember: undefined,
      forwardNow: false,
    };
    expect(applyConcierge(chosen, turnOn(page, "r-00000001"), words, declared, 2_000)).toBe(chosen);
    expect(viewState(chosen, declared, 2_000).items[0]).toMatchObject({
      answer: "Later",
      thinking: true,
    });
    // A choice made before it started is one it knew of.
    const inTime = applyConcierge(chosen, turnOn(chosen, "r-00000001"), words, declared, 2_000);
    expect(viewState(inTime, declared, 2_000).items[0]).toMatchObject({ reply: "Now, then." });

    const silent = applyConcierge(page, turnOn(page, "r-00000001"), "failed", declared, 2_000);
    expect(viewState(silent, declared, 2_000).items[0]).toMatchObject({
      thinking: false,
      failed: true,
    });
    // The same answer asked for twice is drawn once.
    expect(viewState(answered, declared, 2_000).revision).toBe(state.revision);
    expect(viewState(silent, declared, 2_000).revision).not.toBe(state.revision);
  });
});
