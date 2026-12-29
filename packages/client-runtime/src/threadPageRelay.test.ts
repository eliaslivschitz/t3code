import type {
  ThreadPageInteraction,
  ThreadPageItemState,
  ThreadPageSpeech,
  ThreadPageState,
} from "@t3tools/contracts/threadPage";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import type { AtomCommandResult } from "./state/runtime.ts";
import {
  holdsThreadPageAnswers,
  openThreadPageRelay,
  type ThreadPageRelayOptions,
} from "./threadPageRelay.ts";

type Reply = AtomCommandResult<ThreadPageState, unknown>;

const answered = (value: string): ThreadPageItemState => ({
  itemId: "Q1",
  emoji: [],
  answer: value,
  comments: [],
  thinking: false,
  failed: false,
  pending: true,
});

const served = (
  revision: string,
  items: ReadonlyArray<ThreadPageItemState> = [],
  sendFailed = false,
): Reply =>
  AsyncResult.success({
    items,
    patches: [],
    pending: items.filter((item) => item.pending).length,
    sendFailed,
    awaiting: false,
    revision,
  });

const offline: Reply = AsyncResult.failure(Cause.fail(new Error("offline")));
const refused: Reply = AsyncResult.failure(Cause.fail({ reason: "unknown-item" }));

const interact = (id: string, value: string, heldMs?: number) => ({
  type: "interact" as const,
  interaction: { id, itemId: "Q1", kind: "answer", value } satisfies ThreadPageInteraction,
  heldMs,
});

const ready = { type: "ready", loaded: true } as const;

const setup = (options: Partial<ThreadPageRelayOptions>) =>
  openThreadPageRelay({
    key: "thread",
    read: async () => served("empty"),
    interact: async (interaction) => served(interaction.id, [answered(interaction.value)]),
    flush: async () => served("sent"),
    speech: { take: async () => undefined, restore: () => {} },
    wait: async () => {},
    ...options,
  });

describe("openThreadPageRelay", () => {
  it("retries the same interaction with its speech, and sends after it", async () => {
    const calls: Array<string> = [];
    let failures = 2;
    const relay = setup({
      speech: {
        take: async (heldMs) => (heldMs === undefined ? undefined : { attached: "rename this" }),
        restore: () => calls.push("restore"),
      },
      interact: async (interaction, said) => {
        calls.push(`interact ${interaction.id} ${said?.attached ?? "-"}`);
        return failures-- > 0 ? offline : served("answered", [answered("Ship")]);
      },
      flush: async () => {
        calls.push("flush");
        return served("sent");
      },
    });
    await relay.request(ready);
    void relay.request(interact("e1", "Ship", 900));
    expect(relay.shown()).toMatchObject({ inFlight: ["Q1"] });
    await relay.request({ type: "flush" });
    expect(calls).toEqual([
      "interact e1 rename this",
      "interact e1 rename this",
      "interact e1 rename this",
      "flush",
    ]);
    expect(relay.shown()).toMatchObject({ revision: "sent", inFlight: [], unsent: [] });
  });

  it("says what is no longer on the page, and gives its speech back", async () => {
    const restored: Array<ThreadPageSpeech> = [];
    const relay = setup({
      speech: {
        take: async () => ({ pending: "and one more thing" }),
        restore: (speech) => restored.push(speech),
      },
      interact: async () => refused,
    });
    await relay.request(ready);
    await relay.request(interact("e1", "Ship"));
    expect(restored).toEqual([{ pending: "and one more thing" }]);
    expect(relay.shown()).toMatchObject({ gone: ["Q1"], unsent: [], inFlight: [] });
  });

  it("keeps what the server did not take, in order, for the page to open again with", async () => {
    let online = false;
    let tries = 0;
    const longAway = Promise.withResolvers<void>();
    const taken: Array<string> = [];
    const options: Partial<ThreadPageRelayOptions> = {
      wait: () => {
        tries += 1;
        if (tries < 500) return Promise.resolve();
        longAway.resolve();
        return new Promise(() => {});
      },
      read: async () => (online ? served("empty") : offline),
      interact: async ({ id, value }) => {
        if (!online) return offline;
        taken.push(value);
        return served(id, [answered(value)]);
      },
      flush: async () => (online ? served("sent") : offline),
    };
    const closed = setup(options);
    void closed.request(interact("e1", "Ship"));
    void closed.request(interact("e2", "Wait"));
    await longAway.promise;
    closed.leave();
    expect(holdsThreadPageAnswers()).toBe(true);

    const reopened = setup(options);
    expect(reopened.shown()).toMatchObject({
      unread: true,
      items: [{ itemId: "Q1", answer: "Wait" }],
    });
    online = true;
    await reopened.refresh();
    await reopened.request({ type: "flush" });
    expect(taken).toEqual(["Ship", "Wait"]);
    expect(reopened.shown()).toMatchObject({ revision: "sent", unsent: [], inFlight: [] });
    expect(holdsThreadPageAnswers()).toBe(false);
  });

  it("takes a choice back before a send that has not got through", async () => {
    let online = true;
    const taken: Array<string> = [];
    const stalled = Promise.withResolvers<void>();
    const relay = setup({
      interact: async ({ id, kind, value }) => {
        taken.push(`${kind} ${value}`);
        return served(id, kind === "answer" ? [answered(value)] : []);
      },
      flush: async () => {
        if (!online) return offline;
        taken.push("flush");
        return served("sent");
      },
      wait: () => {
        stalled.resolve();
        return new Promise(() => {});
      },
    });
    await relay.request(interact("e1", "Ship"));
    online = false;
    void relay.request({ type: "flush" });
    await stalled.promise;
    // The server has the choice; only its message to the agent waits.
    expect(holdsThreadPageAnswers()).toBe(false);
    online = true;
    await relay.request({
      type: "interact",
      interaction: { id: "e2", itemId: "Q1", kind: "clear", value: "e1" },
      heldMs: undefined,
    });
    expect(taken).toEqual(["answer Ship", "clear e1", "flush"]);
  });

  it("keeps a choice on the page when an older read is answered after it was sent", async () => {
    const choice = Promise.withResolvers<Reply>();
    const states = [served("empty"), served("empty"), served("answered", [answered("Ship")])];
    const relay = setup({ read: async () => states.shift()!, interact: () => choice.promise });
    await relay.request(ready);
    const sent = relay.request(interact("e1", "Ship"));
    // Read before the server had the choice, and answered first.
    await relay.refresh();
    choice.resolve(served("answered", [answered("Ship")]));
    await sent;
    expect(relay.shown()?.items).toMatchObject([{ itemId: "Q1", answer: "Ship" }]);
  });

  it("sends as the reader leaves only what they did here since the last send", async () => {
    let flushes = 0;
    const relay = setup({
      read: async () => served("other-device", [answered("Ship")]),
      flush: async () => {
        flushes += 1;
        return served("sent");
      },
    });
    await relay.request(ready);
    expect(relay.shown()).toMatchObject({ pending: 1, sendsOnLeave: false });
    relay.leave();
    void relay.request(interact("e1", "Wait"));
    expect(relay.shown()).toMatchObject({ sendsOnLeave: true });
    relay.leave();
    relay.leave();
    await relay.request(ready);
    await relay.request(interact("e2", "Ship"));
    expect(flushes).toBe(1);
  });

  it("saves what the reader was still typing as they leave, or the page loads again", async () => {
    const taken: Array<string> = [];
    const relay = setup({
      interact: async ({ id, value }) => {
        taken.push(value);
        return served(id, [answered(value)]);
      },
    });
    const type = (value: string) => {
      const { interaction } = interact(`typed-${value}`, value);
      void relay.request({ type: "draft", interaction });
    };
    type("Next we");
    type("Next week");
    relay.leave();
    // Back again, and typed something only to take it back.
    type("Next weekend");
    type("Next week");
    relay.leave();
    type("Next month");
    void relay.request({ type: "place", y: 640 });
    // The page asks again without having loaded again: the reader is still at it.
    await relay.request({ type: "ready", loaded: false });
    await relay.request({ type: "ready", loaded: undefined });
    expect(taken).toEqual(["Next week"]);
    await relay.request(ready);
    expect(relay.shown()).toMatchObject({
      items: [{ itemId: "Q1", answer: "Next month" }],
      place: 640,
    });
    const comment = { id: "c1", itemId: "Q1", kind: "comment", value: "and the" } as const;
    void relay.request({ type: "draft", interaction: comment });
    expect(relay.editing()).toBe(true);
    await relay.refresh();
    expect(relay.editing()).toBe(true);
    expect(taken).toEqual(["Next week", "Next month"]);
    void relay.request({ type: "draft", interaction: { ...comment, value: "" } });
    expect(relay.editing()).toBe(false);
    void relay.request({ type: "draft", interaction: comment });
    void relay.request({ type: "interact", interaction: { ...comment, id: "c2" }, heldMs: 0 });
    expect(relay.editing()).toBe(false);
    void relay.request({ type: "draft", interaction: { ...comment, id: "c3", value: "tests" } });
    relay.leave();
    // Back before that one was saved, and pressed "Save" on it there.
    const again = { ...comment, id: "c3", value: "tests" };
    void relay.request({ type: "interact", interaction: again, heldMs: undefined });
    void relay.request({ type: "draft", interaction: { ...comment, id: "c4", value: "docs" } });
    // The page asks to send while the comment box is still open, and learns that it can close it.
    const sent = relay.request({ type: "flush" });
    expect(relay.shown()!.queued).toContain("c4");
    expect(relay.editing()).toBe(false);
    await sent;
    expect(taken).toEqual(["Next week", "Next month", "and the", "tests", "docs"]);
  });

  it("sends again what the agent's thread did not take", async () => {
    const replies = [served("refused", [answered("Ship")], true), served("sent")];
    const relay = setup({ flush: async () => replies.shift()! });
    void relay.request(interact("e1", "Ship"));
    await relay.request({ type: "flush" });
    expect(relay.shown()).toMatchObject({ revision: "sent", sendFailed: false });

    // A thread that never takes it is not asked for good: the reader is told, and can send again.
    const refusing = setup({ flush: async () => served("refused", [answered("Ship")], true) });
    await refusing.request({ type: "flush" });
    expect(refusing.shown()).toMatchObject({ sending: false, sendFailed: true });
  });

  it("shows initialState immediately and reports new server revisions via onState", async () => {
    const saved: Array<string> = [];
    const initial: ThreadPageState = {
      items: [answered("Cached")],
      patches: [],
      pending: 1,
      sendFailed: false,
      awaiting: false,
      revision: "cached-rev",
    };
    const relay = setup({
      key: "thread-cached",
      initialState: initial,
      onState: (state) => saved.push(state.revision),
      read: async () => served("server-rev", [answered("Fresh")]),
    });
    expect(relay.shown()).toMatchObject({ revision: "cached-rev", items: [answered("Cached")] });
    expect(relay.shown()?.unread).toBeUndefined();
    expect(saved).toEqual([]);
    await relay.refresh();
    expect(relay.shown()).toMatchObject({ revision: "server-rev", items: [answered("Fresh")] });
    expect(saved).toEqual(["server-rev"]);
  });
});
