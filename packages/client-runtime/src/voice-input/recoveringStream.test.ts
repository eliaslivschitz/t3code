import { expect, it, vi } from "vite-plus/test";

import { openRecoveringStream } from "./recoveringStream.ts";
import type { LiveDraftUpdate, StepsPageStream } from "./stepsPage.ts";

const frame = (value: number) => new Uint8Array(3_200).fill(value);

function setup(options: { readonly fails?: () => boolean; readonly buffered?: () => number } = {}) {
  vi.useFakeTimers();
  const streams: Array<{
    readonly heard: number[];
    readonly say: (update: Partial<LiveDraftUpdate>) => void;
    readonly fail: () => void;
    final: PromiseWithResolvers<Awaited<ReturnType<StepsPageStream["finish"]>>>;
  }> = [];
  const updates: LiveDraftUpdate[] = [];
  const connected: boolean[] = [];
  const controller = new AbortController();
  const stream = openRecoveringStream({
    signal: controller.signal,
    onUpdate: (update) => updates.push(update),
    onConnected: (next) => connected.push(next),
    open: async ({ onUpdate, onError }) => {
      if (options.fails?.()) throw new Error("offline");
      const heard: number[] = [];
      const sessionId = `session-${streams.length}`;
      const final = Promise.withResolvers<Awaited<ReturnType<StepsPageStream["finish"]>>>();
      void final.promise.catch(() => {});
      let seq = 0;
      streams.push({
        heard,
        final,
        say: (update) => onUpdate({ sessionId, seq: ++seq, add: "", tentative: "", ...update }),
        fail: () => {
          final.reject(new Error("closed"));
          onError(new Error("closed"));
        },
      });
      return {
        feedPcm16le: (pcm) => void heard.push(pcm[0]!),
        ...(options.buffered && { bufferedBytes: options.buffered }),
        finish: () => final.promise,
        cancel: () => {},
      };
    },
  });
  return { stream, streams, updates, connected };
}

it("hears the open phrase again when the computer goes away", async () => {
  let buffered = 0;
  const { stream, streams, updates, connected } = setup({ buffered: () => buffered });
  try {
    await vi.advanceTimersByTimeAsync(0);
    stream.feedPcm16le(frame(1));
    streams[0]!.say({ add: "one", heldMs: 0 });
    stream.feedPcm16le(frame(2));
    stream.feedPcm16le(frame(3));
    streams[0]!.say({ tentative: "two", heldMs: 200 });
    streams[0]!.fail();
    expect(connected).toEqual([false]);
    // The words stay on screen, and the draft does not take them twice.
    expect(updates.at(-1)).toMatchObject({ add: "", tentative: "two" });
    expect(stream.unansweredFromMillis()).toBe(100);

    await vi.advanceTimersByTimeAsync(1_000);
    stream.feedPcm16le(frame(4));
    await vi.advanceTimersByTimeAsync(0);
    expect(streams[1]!.heard).toEqual([2, 3, 4]);
    buffered = 6_400;
    streams[1]!.say({ heldMs: 100 });
    expect(updates.at(-1)).toMatchObject({ tentative: "two" });
    buffered = 0;
    streams[1]!.say({ add: "two three", heldMs: 0 });
    expect(updates.at(-1)).toMatchObject({ add: "two three", tentative: "" });
    expect(updates.map(({ add }) => add).filter(Boolean)).toEqual(["one", "two three"]);

    const finished = stream.finish();
    await vi.advanceTimersByTimeAsync(0);
    streams[1]!.final.resolve({ sessionId: "session-1", seq: 9, add: "", text: "two three" });
    await expect(finished).resolves.toEqual({ result: expect.objectContaining({ add: "" }) });
  } finally {
    vi.useRealTimers();
  }
});

it("knows the open phrase of a computer that does not say how much it holds", async () => {
  const { stream, streams } = setup({ buffered: () => 0 });
  try {
    await vi.advanceTimersByTimeAsync(0);
    stream.feedPcm16le(frame(1));
    streams[0]!.say({ open: false });
    stream.feedPcm16le(frame(2));
    streams[0]!.say({ tentative: "so", open: true });
    expect(stream.unansweredFromMillis()).toBe(100);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the recording's rest when the end of a dictation fails", async () => {
  let offline = false;
  const { stream, streams } = setup({ buffered: () => 0, fails: () => offline });
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (let at = 0; at < 10; at += 1) stream.feedPcm16le(frame(at));
    streams[0]!.say({ add: "heard", heldMs: 200 });
    const finished = stream.finish();
    offline = true;
    streams[0]!.fail();
    await expect(finished).resolves.toMatchObject({
      result: null,
      missingFromMillis: 800,
      error: { message: "offline" },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("does not repeat or lose words when the phone's own steps start again", async () => {
  const { stream, streams, updates } = setup();
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (let at = 0; at < 20; at += 1) stream.feedPcm16le(frame(at));
    streams[0]!.say({ add: "one" });
    stream.feedPcm16le(frame(20));
    streams[0]!.say({ tentative: "two" });
    streams[0]!.fail();
    await vi.advanceTimersByTimeAsync(1_000);
    stream.feedPcm16le(frame(21));
    await vi.advanceTimersByTimeAsync(0);
    // A second behind the answer: the phone does not say how far it had listened.
    expect(streams[1]!.heard).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]);
    streams[1]!.say({ add: "two" });
    expect(updates.map(({ add }) => add).filter(Boolean)).toEqual(["one", "two"]);
    const finished = stream.finish();
    await vi.advanceTimersByTimeAsync(0);
    streams[1]!.final.resolve({ sessionId: "session-1", seq: 9, add: "", text: "two" });
    // It cannot prove that all words came, so the recording stays.
    await expect(finished).resolves.toMatchObject({ restartedFromMillis: 1_000 });
  } finally {
    vi.useRealTimers();
  }
});

it("marks sound that was too old to hear again", async () => {
  const { stream, streams, updates } = setup();
  const minute = (value: number) => new Uint8Array(60_000 * 32).fill(value);
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (let at = 0; at < 12; at += 1) stream.feedPcm16le(minute(at));
    streams[0]!.say({ tentative: "all of it" });
    streams[0]!.fail();
    expect(updates.at(-1)).toMatchObject({ add: "all of it", tentative: "" });
    expect(stream.unansweredFromMillis()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    stream.feedPcm16le(frame(99));
    await vi.advanceTimersByTimeAsync(0);
    expect(streams[1]!.heard).toEqual([99]);
  } finally {
    vi.useRealTimers();
  }
});

it("does not count a phrase that a step holds back as an outage", async () => {
  const { stream, streams } = setup({ buffered: () => 0 });
  const minute = new Uint8Array(60_000 * 32);
  try {
    await vi.advanceTimersByTimeAsync(0);
    for (let at = 1; at <= 9; at += 1) {
      stream.feedPcm16le(minute);
      streams[0]!.say({ tentative: "held", heldMs: at * 60_000 });
    }
    expect(stream.unheardMillis()).toBe(0);
    streams[0]!.fail();
    for (let at = 0; at < 9; at += 1) stream.feedPcm16le(minute);
    expect(stream.unheardMillis()).toBe(9 * 60_000);
    await vi.advanceTimersByTimeAsync(1_000);
    stream.feedPcm16le(frame(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(streams[1]!.heard).toHaveLength(19);
    expect(stream.unheardMillis()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("does not take an end for a whole one while sound still waits", async () => {
  let buffered = 0;
  const { stream, streams } = setup({ buffered: () => buffered });
  try {
    await vi.advanceTimersByTimeAsync(0);
    stream.feedPcm16le(frame(1));
    streams[0]!.say({ add: "one", heldMs: 0 });
    buffered = Infinity;
    stream.feedPcm16le(frame(2));
    const finished = stream.finish();
    await vi.advanceTimersByTimeAsync(0);
    // Android can hold the timer back, so an answer after the deadline comes first.
    vi.setSystemTime(vi.getMockedSystemTime()!.getTime() + 61_000);
    streams[0]!.final.resolve({ sessionId: "session-0", seq: 9, add: "", text: "one" });
    streams[0]!.say({ heldMs: 0 });
    await expect(finished).resolves.toMatchObject({ result: null, missingFromMillis: 100 });
  } finally {
    vi.useRealTimers();
  }
});
