import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { VoiceInputState } from "./controller.ts";
import {
  createQuickDictation,
  type QuickDictationDelivery,
  type QuickDictationIntent,
  type QuickDictationRefusal,
} from "./quickDictation.ts";

const IDLE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const NEW_THREAD: QuickDictationIntent = { kind: "new-thread" };
const ASSISTANT: QuickDictationIntent = { kind: "assistant" };

const flush = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

afterEach(() => vi.restoreAllMocks());

function setup(options?: {
  readonly announcesNewThread?: boolean;
  readonly beforeDeliver?: (delivery: QuickDictationDelivery) => Promise<"proceed" | "hold">;
  readonly onRelease?: (delivery: QuickDictationDelivery) => void;
}) {
  const drafts = new Map<string, string>();
  const listeners = new Set<() => void>();
  let recorder: { ownerKey: string | null; state: VoiceInputState } = {
    ownerKey: null,
    state: IDLE,
  };
  let pendingSend: { ownerKey: string; send: () => void } | null = null;
  let next = 0;
  let refusal: QuickDictationRefusal | null = null;
  let busy = false;
  let mode: () => "text" | "audio" | "audio-unsupported" | Promise<"text" | "audio"> = () => "text";
  const deliver = vi.fn<(delivery: QuickDictationDelivery) => Promise<void>>(async (delivery) => {
    drafts.delete(delivery.ownerKey);
  });
  const calls = {
    deliver,
    delivered: vi.fn<(delivery: QuickDictationDelivery) => void>(),
    discardDraft: vi.fn(
      (delivery: QuickDictationDelivery) => void drafts.delete(delivery.ownerKey),
    ),
    keepDraft: vi.fn<(delivery: QuickDictationDelivery) => void>(),
    review: vi.fn<(delivery: QuickDictationDelivery) => void>(),
    start: vi.fn(async (delivery: QuickDictationDelivery, _audio: boolean) => {
      report("preparing", delivery.ownerKey);
    }),
  };
  function report(phase: VoiceInputState["phase"], ownerKey = recorder.ownerKey) {
    recorder = {
      ownerKey,
      state:
        phase === "error"
          ? { phase, error: "The microphone stopped.", errorAction: "retry" }
          : { phase, error: null, errorAction: null },
    };
    for (const listener of listeners) listener();
  }
  const quick = createQuickDictation({
    announcesNewThread: options?.announcesNewThread,
    beforeDeliver: options?.beforeDeliver,
    onRelease: options?.onRelease,
    resolve: (intent) =>
      refusal ?? {
        kind: intent.kind,
        environmentId: EnvironmentId.make("home"),
        projectId: ProjectId.make("project"),
        projectTitle: "T3 Code",
        threadId: ThreadId.make(intent.kind === "assistant" ? "inbox" : `thread-${++next}`),
      },
    newDelivery: () => {
      const id = ++next;
      return { messageId: `message-${id}`, commandId: `command-${id}`, createdAt: "now" };
    },
    openDraft: () => {
      const key = `draft-${++next}`;
      drafts.set(key, "");
      return key;
    },
    hasContent: (delivery) => Boolean(drafts.get(delivery.ownerKey)),
    ...calls,
    capture: {
      isBusy: () => busy,
      resolveMode: () => mode(),
      start: calls.start,
      getState: (ownerKey) => (recorder.ownerKey === ownerKey ? recorder.state : IDLE),
      getElapsedSeconds: () => 7,
      isSendQueued: (ownerKey) => pendingSend?.ownerKey === ownerKey,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      stop: () => report("transcribing"),
      cancel: (ownerKey) => {
        if (recorder.ownerKey === ownerKey) report("idle");
      },
      queueSend: (ownerKey, send) => {
        if (pendingSend) return false;
        pendingSend = { ownerKey, send };
        report("transcribing");
        return true;
      },
    },
  });
  const ownerKey = () => quick.getSnapshot().delivery?.ownerKey ?? "";
  return {
    quick,
    calls,
    drafts,
    report,
    ownerKey,
    phase: () => quick.getSnapshot().phase,
    refuse: (value: QuickDictationRefusal) => void (refusal = value),
    setBusy: (value: boolean) => void (busy = value),
    setMode: (value: typeof mode) => void (mode = value),
    leaveApp: () => {
      pendingSend = null;
      report(recorder.state.phase);
    },
    /** The recorder writes the words, goes idle, then sends, as every client's session does. */
    finish: (text: string) => {
      if (text) drafts.set(ownerKey(), text);
      const send = pendingSend?.send;
      pendingSend = null;
      report("idle");
      if (text) send?.();
    },
  };
}

async function recording(intent = NEW_THREAD, options?: { readonly announcesNewThread?: boolean }) {
  const t = setup(options);
  expect(t.quick.start(intent)).toBeNull();
  await flush();
  t.report("recording");
  return t;
}

describe("quick dictation", () => {
  it("records, keeps the words after Stop and sends them only on Send", async () => {
    const t = await recording(NEW_THREAD, { announcesNewThread: true });
    t.quick.stop();
    expect(t.phase()).toBe("processing");
    t.finish("Add a dark mode");
    expect(t.phase()).toBe("ready");
    expect(t.quick.getSnapshot().durationSeconds).toBe(7);
    expect(t.calls.deliver).not.toHaveBeenCalled();
    t.quick.send();
    t.quick.send();
    await flush();
    expect(t.calls.deliver).toHaveBeenCalledTimes(1);
    expect(t.calls.delivered).toHaveBeenCalledTimes(1);
    expect(t.phase()).toBe("idle");
    expect(t.quick.getSnapshot().sent?.kind).toBe("new-thread");
    t.quick.dismissSent();
    expect(t.quick.getSnapshot().sent).toBeNull();
  });

  it("leaves sent empty for new threads unless the client opts in", async () => {
    const t = await recording(NEW_THREAD);
    t.quick.stop();
    t.finish("Add a dark mode");
    t.quick.send();
    await flush();
    expect(t.calls.deliver).toHaveBeenCalledTimes(1);
    expect(t.calls.delivered).toHaveBeenCalledTimes(1);
    expect(t.phase()).toBe("idle");
    expect(t.quick.getSnapshot().sent).toBeNull();
  });

  it("sends once when Send is pressed twice while it records", async () => {
    const t = await recording();
    t.quick.send();
    t.quick.send();
    expect(t.quick.getSnapshot().sendRequested).toBe(true);
    t.finish("Add a dark mode");
    await flush();
    expect(t.calls.deliver).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft and sends nothing when the app is left before the words arrive", async () => {
    const t = await recording();
    t.quick.send();
    t.leaveApp();
    expect(t.quick.getSnapshot().sendRequested).toBe(false);
    t.finish("Add a dark mode");
    await flush();
    expect(t.calls.deliver).not.toHaveBeenCalled();
    expect(t.phase()).toBe("ready");
  });

  it("gives every hold its own thread and keeps the unsent one as a draft", async () => {
    const t = await recording();
    const first = t.quick.getSnapshot().delivery!;
    t.quick.stop();
    t.finish("First");
    expect(t.quick.start(NEW_THREAD)).toBeNull();
    const second = t.quick.getSnapshot().delivery!;
    expect(second.threadId).not.toBe(first.threadId);
    expect(second.ownerKey).not.toBe(first.ownerKey);
    expect(t.calls.keepDraft).toHaveBeenCalledWith(first);
    expect(t.calls.discardDraft).not.toHaveBeenCalled();
  });

  it("retries a lost send with the same ids", async () => {
    const t = await recording(ASSISTANT);
    t.quick.stop();
    t.finish("Call the bank");
    t.calls.deliver.mockRejectedValueOnce(new Error("Offline"));
    t.quick.send();
    await flush();
    expect(t.phase()).toBe("error");
    t.quick.retry();
    await flush();
    const [first, second] = t.calls.deliver.mock.calls;
    expect(second).toEqual(first);
    expect(t.quick.getSnapshot().sent?.threadId).toBe("inbox");
    t.quick.dismissSent();
    expect(t.quick.getSnapshot().sent).toBeNull();
  });

  it("refuses without touching a call, a recording or a draft", async () => {
    const t = setup();
    t.setBusy(true);
    expect(t.quick.start(NEW_THREAD)).toBe("busy");
    t.setBusy(false);
    t.refuse("assistant-unavailable");
    expect(t.quick.start(ASSISTANT)).toBe("assistant-unavailable");
    expect(t.drafts.size).toBe(0);
    expect(t.calls.start).not.toHaveBeenCalled();
    const active = await recording();
    expect(active.quick.start(ASSISTANT)).toBe("busy");
    expect(active.phase()).toBe("recording");
  });

  it("discards only its own draft when cancelled before the recorder is ready", async () => {
    const t = setup();
    let ready: (mode: "text") => void = () => {};
    t.setMode(() => new Promise((resolve) => (ready = resolve)));
    t.quick.start(NEW_THREAD);
    t.quick.cancel();
    ready("text");
    await flush();
    expect(t.phase()).toBe("idle");
    expect(t.drafts.size).toBe(0);
    expect(t.calls.start).not.toHaveBeenCalled();
  });

  it("ends quietly when the recording is cancelled elsewhere or heard nothing", async () => {
    const t = await recording();
    t.finish("");
    expect(t.phase()).toBe("idle");
    expect(t.drafts.size).toBe(0);
  });

  it("offers text when the model takes no audio, and records that only when asked", async () => {
    const t = setup();
    t.setMode(() => "audio-unsupported");
    t.quick.start(NEW_THREAD);
    await flush();
    expect(t.quick.getSnapshot().error).toEqual({ reason: "audio-unsupported" });
    expect(t.calls.start).not.toHaveBeenCalled();
    t.quick.recordText();
    await flush();
    expect(t.calls.start.mock.calls[0]?.[1]).toBe(false);
    expect(t.phase()).toBe("preparing");
  });

  it("shows a recorder that will not start, and starts it again on Retry", async () => {
    const t = setup();
    t.calls.start.mockImplementationOnce(async () => {});
    t.quick.start(NEW_THREAD);
    await flush();
    expect(t.phase()).toBe("error");
    t.quick.retry();
    await flush();
    expect(t.phase()).toBe("preparing");
    t.report("error");
    expect(t.quick.getSnapshot().error).toMatchObject({ reason: "capture" });
  });

  it("does not send a draft that its own composer already sent", async () => {
    const t = await recording();
    t.quick.stop();
    t.finish("Add a dark mode");
    t.drafts.delete(t.ownerKey());
    t.quick.send();
    await flush();
    expect(t.calls.deliver).not.toHaveBeenCalled();
    expect(t.phase()).toBe("idle");
  });

  it("holds a draft in ready when beforeDeliver returns hold, and finishes via finishDelivered", async () => {
    const beforeDeliver = vi.fn<() => Promise<"proceed" | "hold">>(async () => "hold");
    const onRelease = vi.fn<(delivery: QuickDictationDelivery) => void>();
    const t = setup({ announcesNewThread: true, beforeDeliver, onRelease });
    t.quick.start(NEW_THREAD);
    await flush();
    t.report("recording");
    t.quick.stop();
    t.finish("Split these two tasks");
    t.quick.send();
    await flush();
    expect(beforeDeliver).toHaveBeenCalledTimes(1);
    expect(t.calls.deliver).not.toHaveBeenCalled();
    expect(t.phase()).toBe("ready");
    const routedThreadId = ThreadId.make("routed-thread");
    t.quick.finishDelivered(t.ownerKey(), { threadId: routedThreadId });
    expect(t.phase()).toBe("idle");
    expect(t.quick.getSnapshot().sent?.threadId).toBe(routedThreadId);
    expect(t.calls.delivered).toHaveBeenCalledTimes(1);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it("notifies onRelease when a held draft is cancelled", async () => {
    const onRelease = vi.fn<(delivery: QuickDictationDelivery) => void>();
    const t = setup({
      beforeDeliver: async () => "hold",
      onRelease,
    });
    t.quick.start(NEW_THREAD);
    await flush();
    t.report("recording");
    t.quick.stop();
    t.finish("Route this");
    t.quick.send();
    await flush();
    t.quick.cancel();
    expect(onRelease).toHaveBeenCalledTimes(1);
    expect(t.phase()).toBe("idle");
  });
});
