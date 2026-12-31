import { describe, expect, it } from "@effect/vitest";
import { NodeId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";
import { THREAD_PAGE_MESSAGE_RECORD } from "@t3tools/contracts/threadPage";
import * as DateTime from "effect/DateTime";

import { readThreadPageQuestions } from "./threadPageQuestions.ts";
import {
  applyAcks,
  beginFlush,
  chatAsks,
  chatQuestion,
  closingChat,
  completeFlush,
  emptyPage,
  failFlush,
  MAX_BATCH_ATTEMPTS,
  questionsForChat,
  readStoredPage,
  recordInteraction,
  settleChat,
  viewState,
  withChatQuestions,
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
  kind: "emoji" | "comment" | "answer" | "clear",
  value: string,
) => {
  const result = recordInteraction(page, { id, itemId, kind, value }, known, 1_000);
  if (result._tag !== "Recorded") throw new Error(result._tag);
  return result.page;
};

describe("thread page interactions", () => {
  it("records a retried interaction once and refuses items the page does not declare", () => {
    const page = record(emptyPage, "r-00000001", "FIX-51", "emoji", "👍");
    const again = { id: "r-00000001", itemId: "FIX-51", kind: "emoji", value: "👍" } as const;
    expect(recordInteraction(page, again, known, 2_000)._tag).toBe("Nothing");
    const stranger = { ...again, id: "r-00000002", itemId: "OTHER-THREAD" };
    expect(recordInteraction(page, stranger, known, 2_000)._tag).toBe("UnknownItem");
  });

  it("has nothing to send after the reader takes back what was never sent", () => {
    let page = record(emptyPage, "r-00000001", "FIX-51", "comment", "do this on mobile too");
    page = record(page, "r-00000002", "FIX-51", "emoji", "👎");
    page = record(page, "r-00000003", "FIX-51", "clear", "r-00000001");
    page = record(page, "r-00000004", "FIX-51", "clear", "👎");
    // An older app reports a press while its page microphone is open.
    const press = { id: "r-00000005", itemId: "Q1", kind: "tap", value: "" } as const;
    expect(recordInteraction(page, press, known, 1_000)._tag).toBe("Nothing");
    page = record(page, "r-00000006", "Q1", "answer", "Ship it");
    page = record(page, "r-00000007", "Q1", "answer", "Wait");
    expect(viewState(page, 1_000, []).items.find((item) => item.itemId === "Q1")).toMatchObject({
      answer: "Wait",
      unsentAnswerId: "r-00000007",
      pending: true,
    });
    page = record(page, "r-00000008", "Q1", "clear", "r-00000007");
    // On another device, which still showed it.
    page = record(page, "r-00000009", "Q1", "clear", "r-00000007");
    expect(viewState(page, 1_000, [])).toMatchObject({ pending: 0 });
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
    expect(viewState(undone, 2_000, []).items[0]).toMatchObject({
      answer: "Ship it",
      status: "sent",
      pending: false,
    });

    const late = record(sent, "r-00000004", "Q1", "clear", "r-00000001");
    expect(viewState(late, 2_000, []).items[0]!.answer).toBeUndefined();
    expect(beginFlush(late, declared, "thread_page_ack")!.flushing!.text).toContain(
      "cleared the answer",
    );
  });

  it("sends one batch, the same bytes on retry, and keeps what arrived meanwhile", () => {
    let page = record(emptyPage, "r-00000001", "FIX-51", "comment", "also on mobile");
    page = record(page, "r-00000002", "Q1", "answer", "Ship it");
    page = record(page, "r-00000003", "Q1", "emoji", "❤️");
    const begun = beginFlush(page, declared, "thread_page_ack")!;
    // Page order, not click order. The thread shows the first part.
    const [shown, forAgent] = begun.flushing!.text.split(THREAD_PAGE_MESSAGE_RECORD);
    expect(shown).toBe("- Release path: Ship it · ❤️\n- FIX-51: “also on mobile”");
    expect(forAgent).toContain(
      '- Q1 (Release path): answered "Ship it" · "❤️"\n- FIX-51: comment: "also on mobile"',
    );
    expect(forAgent).toContain(`passing batchId "${begun.flushing!.batchId}"`);

    // The dispatch failed and the reader reacted again: the retry is the stored batch, untouched.
    const failed = record({ ...begun, sendFailed: true }, "r-00000004", "FIX-51", "emoji", "👍");
    const retried = beginFlush(failed, declared, "thread_page_ack")!;
    expect(retried.flushing).toEqual(begun.flushing);

    const sent = completeFlush(retried, 5_000);
    const state = viewState(sent, 5_000, []);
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

  it("gives up on a batch the thread keeps refusing", () => {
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

  it("keeps the choices in a file from when a page helper answered them", () => {
    const event = { id: "r-00000001", itemId: "Q1", kind: "answer", value: "Ship it", at: 1_000 };
    const written = JSON.stringify({
      v: 1,
      events: [
        { ...event, answered: "ok", speech: "today", element: { path: "p", text: "", html: "" } },
        { ...event, id: "r-00000002", kind: "tap", value: "", forward: true },
      ],
      items: { Q1: { reply: "Noted.", replyTo: "r-00000001" } },
      patches: [{ id: "p1", itemId: "Q1", op: "addClass", value: "picked" }],
      remembered: ["prefers short answers"],
      turns: [{ at: 1_000, saw: "Q1 answer", forwarded: true }],
      forwards: [{ eventIds: ["r-00000001"], message: "Ship it." }],
      sendFailed: false,
    });
    const page = readStoredPage(written);
    expect(viewState(page, 2_000, [])).toMatchObject({
      pending: 1,
      items: [{ itemId: "Q1", answer: "Ship it", unsentAnswerId: "r-00000001" }],
    });
    expect(beginFlush(page, declared, "thread_page_ack")!.flushing!.text).toMatch(
      /^- Release path: Ship it\n\n\[Thread page/,
    );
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
    expect(viewState(acked.page, 1_000, []).items[0]).toMatchObject({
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

  it("counts the questions that still wait for a choice", () => {
    const questions = readThreadPageQuestions(`
      <!-- <div data-t3-item="old"><input type="radio" name="old"></div> -->
      <section data-t3-item="Q1" data-t3-label="Release path">
        <h2>2. Which way?</h2>
        <label><input type="radio" name="q1"> Ship&nbsp;<b>it</b></label>
        <input type="radio" name="q1" id="wait"><label for="wait">Wait</label>
        <div data-t3-item="FIX-51"><input type="checkbox" aria-label="Also on mobile"></div>
      </section>
      <div data-t3-item="note"><textarea></textarea></div>
      <div data-t3-item="retired" style="color:red; display: none"><input type="radio"></div>
      <div data-t3-item="view"><input type="radio" name="view" value="List" checked></div>
      <div data-t3-item="when"><select><option value="">Choose</option><option>Now</option></select></div>
      <div data-t3-item="who"><select><option>Me</option><option>You</option></select></div>`);
    expect(questions.map(({ itemId, choices }) => [itemId, ...choices])).toEqual([
      ["Q1", "Ship it", "Wait"],
      ["FIX-51", "Also on mobile"],
      ["view", "List"],
      ["when", "Now"],
      ["who", "Me", "You"],
    ]);
    const open = (page: StoredPage) => viewState(page, 1_000, questions).openQuestions;
    // The page already comes with an answer to two of them.
    expect(open(emptyPage)).toBe(3);
    const asked = record(emptyPage, "r-00000001", "Q1", "comment", "explain");
    const sent = completeFlush(beginFlush(asked, declared, "thread_page_ack")!, 2_000);
    // "Done" with a comment is not an answer, but the agent may close what the reader never touched.
    const acked = applyAcks(
      sent,
      [
        { itemId: "Q1", status: "done" },
        { itemId: "FIX-51", status: "done" },
      ],
      known,
    ).page;
    expect(open(acked)).toBe(2);
    expect(open(record(acked, "r-00000002", "Q1", "answer", "Ship it"))).toBe(1);
  });

  it("asks in the chat what the agent waits for, and takes the answer from there", () => {
    const source = `
      <fieldset data-t3-item="Q1" data-t3-label="Release path" data-t3-blocking>
        <legend>Which way?</legend>
        <label><input type="radio" name="q"> Ship it</label>
        <label><input type="radio" name="q"> <b>Wait</b><small>for the review</small></label>
        <label>Something else<textarea></textarea></label>
      </fieldset>
      <div data-t3-item="FIX-51" data-t3-blocking>
        <label><input type="checkbox"> Web</label><label><input type="checkbox"> Phone</label>
      </div>
      <div data-t3-item="name" data-t3-label="Its name" data-t3-blocking><textarea></textarea></div>
      <div data-t3-item="later"><label><input type="checkbox"> Tell the team</label></div>`;
    const questions = readThreadPageQuestions(source);
    const waiting = (page: StoredPage) =>
      questionsForChat(page, questions).map(({ itemId }) => itemId);
    expect(questionsForChat(emptyPage, questions).map(chatQuestion)).toMatchObject([
      {
        header: "Release path",
        question: "Which way?",
        options: [
          { label: "Ship it" },
          { label: "Wait", description: "for the review", value: "Waitfor the review" },
        ],
        multiSelect: false,
      },
      {
        id: "FIX-51",
        options: [{ label: "Web" }, { label: "Phone" }],
        multiSelect: true,
        required: true,
      },
      { question: "Its name", options: [] },
    ]);

    const request: OrchestrationV2RuntimeRequest = {
      id: RuntimeRequestId.make("thread-page:1"),
      nodeId: NodeId.make("node:1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      createdAt: DateTime.makeUnsafe(500),
      resolvedAt: DateTime.makeUnsafe(2_000),
      answers: { Q1: "neither", "FIX-51": ["on the watch", "Phone", "Web"], name: "" },
    };
    const asked = withChatQuestions(emptyPage, request.id, questionsForChat(emptyPage, questions));
    // What the agent was not told yet is still asked. What it was told is not.
    const chosen = record(asked, "r-00000001", "Q1", "answer", "Ship it");
    expect(chatAsks(chosen, questionsForChat(chosen, questions))).toBe(true);
    expect(waiting(completeFlush(beginFlush(chosen, declared, "thread_page_ack")!, 1_500))).toEqual(
      ["FIX-51", "name"],
    );

    const settled = settleChat(readStoredPage(writeStoredPage(chosen)), request, questions);
    expect(viewState(settled, 2_000, questions)).toMatchObject({
      pending: 0,
      openQuestions: 2,
      items: [
        { itemId: "Q1", answer: "neither", status: "sent" },
        { itemId: "FIX-51", answer: "Web · Phone · on the watch", status: "sent" },
        { itemId: "name" },
      ],
    });
    const early = applyAcks(settled, [{ itemId: "Q1", status: "done" }], known, "an-older-batch");
    expect(early.stale).toEqual(["Q1"]);
    // The page's own answer could not be sent and goes out again after this one, so it is repeated.
    const failed = failFlush(beginFlush(chosen, declared, "thread_page_ack")!);
    const overtaken = settleChat(failed, request, questions);
    expect(waiting(overtaken)).toEqual([]);
    const retried = completeFlush(overtaken, 3_000);
    expect(beginFlush(retried, declared, "thread_page_ack")!.flushing!.text).toMatch(
      /^- Release path: neither\n\n/,
    );
    // Closed there without an answer, so it waits on the page until its author changes it.
    expect(waiting(settled)).toEqual([]);
    const reworded = readThreadPageQuestions(source.replace("Its name", "Its new name"));
    expect(questionsForChat(settled, reworded).map(({ itemId }) => itemId)).toEqual(["name"]);

    const everything = ["Q1", "FIX-51", "name"];
    const { answers: _answers, ...unanswered } = request;
    const cancelled = { ...unanswered, status: "cancelled" } as const;
    expect(waiting(settleChat(asked, cancelled, questions))).toEqual([]);
    // The server closes it to ask anew, and may stop before it does.
    const closing = readStoredPage(writeStoredPage(closingChat(asked)));
    expect(chatAsks(closing, questionsForChat(closing, questions))).toBe(false);
    expect(waiting(settleChat(closing, cancelled, questions))).toEqual(everything);
    // Archiving the thread ends it too, and that is no word about the question either.
    const archived = {
      ...cancelled,
      responseCapability: { type: "not_resumable", reason: "The thread was archived." },
    } as const;
    expect(waiting(settleChat(asked, archived, questions))).toEqual(everything);
  });
});
