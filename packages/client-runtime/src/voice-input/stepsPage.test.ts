import { expect, it, vi } from "vite-plus/test";

import { recordingReplayUrl } from "./recordingTranscripts.ts";
import type { DictationPerf } from "./dictationPerf.ts";
import { openStepsPageStream } from "./stepsPage.ts";

it("stops assistant audio at the first failed step even if the page continues without it", () => {
  const onAudio = vi.fn();
  const onError = vi.fn();
  const post = vi.fn();
  const { stream, receive } = openStepsPageStream({
    key: "call",
    steps: { nodes: [], wires: [] },
    assistant: { mode: "audio", onAudio },
    signal: new AbortController().signal,
    post,
    encodeBase64: () => "",
    rewrite: async () => "",
    onUpdate: vi.fn(),
    onQuietLimit: vi.fn(),
    onLoading: vi.fn(),
    onProblem: vi.fn(),
    onError,
  });
  stream.feedBase64?.("raw");
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ op: "open", assistant: "audio" }));
  receive({ op: "audio", key: "call", pcm: "filtered" });
  receive({
    op: "problem",
    key: "call",
    problem: { id: "wake", type: "keyword", message: "unavailable" },
  });
  receive({ op: "audio", key: "call", pcm: "raw" });
  stream.feedBase64?.("another");
  expect(onAudio.mock.calls).toEqual([["filtered"]]);
  expect(onError).toHaveBeenCalledOnce();
  expect(post).toHaveBeenLastCalledWith({ op: "close", key: "call" });
});

it("keeps the trial trace and verified silence result across the phone bridge", async () => {
  const post = vi.fn();
  const onUpdate = vi.fn(),
    onActivity = vi.fn();
  const { stream, receive } = openStepsPageStream({
    key: "trial",
    steps: { nodes: [], wires: [] },
    tried: true,
    stopOnQuiet: true,
    signal: new AbortController().signal,
    post,
    encodeBase64: () => "",
    rewrite: async () => "",
    onUpdate,
    onActivity,
    onQuietLimit: vi.fn(),
    onLoading: vi.fn(),
    onProblem: vi.fn(),
    onError: vi.fn(),
  });
  expect(post).toHaveBeenCalledWith(
    expect.objectContaining({ op: "open", tried: true, stopOnQuiet: true }),
  );
  const activity = [{ from: "mic", out: "out", to: "engine", in: "in" }];
  receive({ op: "update", key: "trial", activity, working: ["vad"], add: "", tentative: "" });
  expect(onActivity).toHaveBeenCalledWith(activity, ["vad"], undefined);
  const perf: DictationPerf = {
    v: 1,
    at: 0,
    audioMs: 100,
    soundMs: 0,
    speechMs: 0,
    tentativeMs: 90,
    finalMs: null,
    gapMs: null,
    endMs: null,
    queuedMs: 0,
    models: [],
  };
  receive({
    op: "update",
    key: "trial",
    activity,
    working: [],
    perf,
    add: "first",
    tentative: "maybe",
  });
  expect(onActivity).toHaveBeenLastCalledWith(activity, [], perf);
  expect(onUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ add: "first", tentative: "maybe" }),
  );
  const result = stream.finish();
  const sure = [0.4, null];
  receive({ op: "finished", key: "trial", add: "ok", verifiedQuiet: true, cards: [], perf, sure });
  expect(await result).toMatchObject({
    text: "first ok",
    verifiedQuiet: true,
    cards: [],
    perf,
    sure,
  });
});

it("puts what a computer heard again into the draft, and goes on without a computer", async () => {
  const steps = {
    nodes: [
      { id: "words", type: "zipformer", params: {} },
      { id: "draft", type: "draft", params: { again: "hex" } },
    ],
    wires: [
      { from: "mic", out: "out", to: "words", in: "in" },
      { from: "words", out: "out", to: "draft", in: "in" },
    ],
  };
  const hears = vi.fn<(pcm: Uint8Array) => Promise<string>>();
  const onUpdate = vi.fn();
  const post = vi.fn();
  const { stream, receive } = openStepsPageStream({
    key: "again",
    steps,
    tried: true,
    signal: new AbortController().signal,
    post,
    encodeBase64: () => "",
    rewrite: async () => "",
    rehear: hears,
    onUpdate,
    onQuietLimit: vi.fn(),
    onLoading: vi.fn(),
    onProblem: vi.fn(),
    onError: vi.fn(),
  });
  expect(post).toHaveBeenCalledWith(expect.objectContaining({ op: "open", rehears: true }));
  const answer = Promise.withResolvers<string>();
  hears.mockReturnValueOnce(answer.promise);
  const first = { was: "we meat at noon", pcm: "AQI=" };
  const update = { op: "update", key: "again", tentative: "" } as const;
  receive({ ...update, add: "we meat at noon", rehear: [first] });
  receive({ ...update, add: "by the gait" });
  answer.resolve("We meet at noon.");
  await vi.waitFor(() =>
    expect(onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        add: "",
        reheard: [{ was: "we meat at noon", text: "We meet at noon." }],
      }),
    ),
  );
  expect(hears.mock.calls[0]![0]).toEqual(Uint8Array.of(1, 2));

  hears.mockRejectedValueOnce(new Error("The computer with Hex is not connected."));
  const result = stream.finish();
  const last = { was: "by the gait", pcm: "AwQ=" };
  receive({ op: "finished", key: "again", add: "", rehear: [last], cards: [], sure: [0.9] });
  const { text, cards, sure } = await result;
  expect(text).toBe("We meet at noon. by the gait");
  expect(cards).toEqual([{ id: "again", failed: "The computer with Hex is not connected." }]);
  // The scores are about the words before.
  expect(sure).toBeUndefined();
});

it("never delivers a late rewrite to the next page, which can reuse the request number", async () => {
  const post = vi.fn();
  const pending = Promise.withResolvers<string>();
  const { stream, receive } = openStepsPageStream({
    key: "external",
    steps: { nodes: [], wires: [] },
    signal: new AbortController().signal,
    post,
    encodeBase64: () => "",
    rewrite: () => pending.promise,
    onUpdate: vi.fn(),
    onQuietLimit: vi.fn(),
    onLoading: vi.fn(),
    onProblem: vi.fn(),
    onError: vi.fn(),
  });
  receive({ op: "rewrite", key: "external", ask: 1, text: "private", wants: "edit", model: null });
  stream.cancel();
  pending.resolve("private words");
  await pending.promise;
  expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ op: "rewritten" }));
});

it.each(["preview", "bypassed", "ordinary"])(
  "returns only complete requested recognition audio (%s)",
  async (mode) => {
    const post = vi.fn();
    const { stream, receive } = openStepsPageStream({
      key: "recording",
      steps: { nodes: [], wires: [] },
      previewAudio: mode !== "ordinary",
      signal: new AbortController().signal,
      post,
      encodeBase64: () => "",
      rewrite: async () => "",
      onUpdate: vi.fn(),
      onQuietLimit: vi.fn(),
      onLoading: vi.fn(),
      onProblem: vi.fn(),
      onError: vi.fn(),
    });
    const result = stream.finish();
    receive({ op: "audio", key: "unrelated", pcm: "AAE=" });
    receive({ op: "audio", key: "recording", pcm: "AQI=" });
    if (mode === "bypassed")
      receive({
        op: "problem",
        key: "recording",
        problem: { id: "noise", type: "clear", message: "failed" },
      });
    receive({ op: "audio", key: "recording", pcm: "AwQ=" });
    receive({ op: "finished", key: "recording", add: "hello" });
    expect((await result).previewPcm).toEqual(
      mode === "preview" ? Uint8Array.of(1, 2, 3, 4) : undefined,
    );
    expect((await result).text).toBe("hello");
  },
);

it("renews remote recording URLs for replay, but keeps local files and respects cancellation", async () => {
  const task = new AbortController();
  const refresh = vi.fn(async () => "fresh");
  expect(await recordingReplayUrl("blob:one", undefined, task.signal)).toBe("blob:one");
  expect(await recordingReplayUrl("expired", refresh, task.signal)).toBe("fresh");
  const pending = recordingReplayUrl("expired", refresh, task.signal);
  task.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
