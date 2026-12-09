import { expect, it, vi } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import {
  buildGeminiLiveSetupMessage,
  createGeminiLiveProtocolSession,
  type GeminiLiveSocketConstructor,
  type LiveCallEvent,
  type LiveCallOptions,
} from "./geminiLive.ts";
import { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";
import { defaultLivePreferences } from "./geminiLiveHistory.ts";
import {
  liveThreadNote,
  liveThreadState,
  type LiveThreadFeed,
  type LiveThreadProjection,
  type LiveThreadState,
} from "./liveThreadFeed.ts";
import type { LiveRunReceipt } from "./liveRunResult.ts";
import { createLiveCaptionsStore, liveCaptionStatus } from "./liveCaptions.ts";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  readonly sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { readonly code?: number }) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  json(index: number) {
    return JSON.parse(this.sent.at(index)!);
  }
}

const idle: LiveThreadState = {
  status: "idle",
  runId: null,
  userMessageId: null,
  runningFor: null,
  step: null,
  waitingFor: null,
  waitingId: null,
  reply: null,
  queued: 0,
};

function fakeFeed(initial: LiveThreadState) {
  let state = initial;
  let listener: ((next: LiveThreadState) => void) | undefined;
  const feed: LiveThreadFeed = {
    read: () => state,
    subscribe: (next) => {
      listener = next;
    },
  };
  return {
    feed,
    push(next: LiveThreadState) {
      state = next;
      listener?.(next);
    },
  };
}

function call(live: LiveCallOptions = {}) {
  FakeSocket.all = [];
  const events: LiveCallEvent[] = [];
  const onReady = vi.fn();
  const onClose = vi.fn<(failed: boolean) => void>();
  const session = createGeminiLiveProtocolSession({
    visibleThread: ["user: hello"],
    allowThreadSearch: true,
    ...live,
    onEvent: (event) => events.push(event),
    token: "first",
    onReady,
    onAudioPcm16: () => {},
    onInterrupted: () => {},
    onClose,
    WebSocket: FakeSocket as unknown as GeminiLiveSocketConstructor,
  });
  const socket = FakeSocket.all[0]!;
  socket.open();
  socket.receive({ setupComplete: {} });
  return { session, socket, events, onReady, onClose };
}

const toolCall = (id: string, name: string, args: Record<string, string> = {}) => ({
  toolCall: { functionCalls: [{ id, name, args }] },
});

const at = DateTime.makeUnsafe("2026-12-08T10:00:00.000Z");
const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "run-1",
  ordinal: 1,
  userMessageId: "message-1",
  status,
  startedAt: at,
  ...extra,
});

it("describes the latest run, its step, what it waits for and its finished reply", () => {
  const projection = (status: string, more: Partial<LiveThreadProjection> = {}) =>
    ({
      runs: [run("completed", { id: "run-0", ordinal: 0 }), run(status)],
      messages: [
        {
          role: "assistant",
          text: "Build passed, 2 tests failed.",
          streaming: false,
          runId: "run-1",
        },
      ],
      turnItems: [
        { runId: "run-1", type: "file_change", fileName: "src/a.ts", status: "completed" },
        { runId: "run-1", type: "command_execution", input: "vp test\n--watch", status: "running" },
      ],
      runtimeRequests: [],
      ...more,
    }) as unknown as LiveThreadProjection;
  const running = liveThreadState(projection("running"), DateTime.toEpochMillis(at) + 42_000);
  expect(running).toMatchObject({
    status: "running",
    runId: "run-1",
    runningFor: 42,
    step: "Ran vp test",
    reply: null,
  });
  expect(liveThreadState(projection("completed"))).toMatchObject({
    status: "completed",
    runningFor: null,
    reply: "Build passed, 2 tests failed.",
  });
  const waiting = liveThreadState(
    projection("waiting", {
      turnItems: [
        {
          runId: "run-1",
          type: "approval_request",
          requestId: "req",
          prompt: "Allow rm -rf dist?",
        },
      ],
      runtimeRequests: [{ id: "req", status: "pending", kind: "command" }],
    } as unknown as Partial<LiveThreadProjection>),
  );
  expect(waiting.waitingFor).toBe("Allow rm -rf dist?");
  expect(liveThreadState(null)).toEqual(idle);
});

it("speaks a run's end and a new wait once, and stays quiet for starts and steps", () => {
  const running = { ...idle, status: "running" as const, runId: "r", step: "Ran a" };
  expect(liveThreadNote(idle, running)).toBeNull();
  expect(liveThreadNote(running, { ...running, step: "Ran b" })).toBeNull();
  const done = { ...running, status: "completed" as const, reply: "Done." };
  expect(liveThreadNote(running, done)).toEqual({
    kind: "ended",
    text: 'T3 thread update: the agent\'s run completed. Its reply: "Done."',
  });
  expect(liveThreadNote(done, done)).toBeNull();
  const waiting = { ...running, waitingFor: "file-change", waitingId: "req" };
  expect(liveThreadNote(running, waiting)?.kind).toBe("waiting");
  // The approval's own text arriving later is the same request, not a second announcement.
  expect(liveThreadNote(waiting, { ...waiting, waitingFor: "Changed files" })).toBeNull();
});

it("tells the call when a run started elsewhere ends, once, after the caller stops talking", () => {
  const thread = fakeFeed({ ...idle, status: "running", runId: "r", userMessageId: "m" });
  const { socket, events } = call({ threadFeed: thread.feed });
  const before = socket.sent.length;
  thread.push({ ...idle, status: "running", runId: "r", userMessageId: "m", step: "Ran x" });
  expect(socket.sent).toHaveLength(before);
  const done = {
    ...idle,
    status: "completed" as const,
    runId: "r",
    userMessageId: "m",
    reply: "ok",
  };
  thread.push(done);
  thread.push({ ...done });
  expect(socket.sent).toHaveLength(before + 1);
  expect(socket.json(-1).realtimeInput.text).toContain("run completed");
  expect(events.filter((e) => e.type === "action" && e.action === "update")).toHaveLength(1);
  expect(events.filter((e) => e.type === "thread").at(-1)).toMatchObject({ state: done });
});

it("does not announce the end of a run the call sent itself; its receipt reports it", async () => {
  const thread = fakeFeed(idle);
  const receipt: LiveRunReceipt = Object.assign(() => {}, { messageId: "mine" });
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: async () => receipt });
  socket.receive(toolCall("send", "send_thread_message", { text: "run the tests" }));
  await Promise.resolve();
  await Promise.resolve();
  const before = socket.sent.length;
  thread.push({ ...idle, status: "completed", runId: "r", userMessageId: "mine" });
  expect(socket.sent).toHaveLength(before);
});

it("does not let a thread update start work before the caller speaks", () => {
  const send = vi.fn(async () => {});
  const thread = fakeFeed(idle);
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: send });
  thread.push({ ...idle, status: "completed", runId: "r", reply: "Want me to run the tests?" });
  socket.receive(toolCall("eager", "send_thread_message", { text: "run the tests" }));
  expect(send).not.toHaveBeenCalled();
  expect(socket.json(-1).toolResponse.functionResponses[0].response.success).toBe(false);
  socket.receive({ serverContent: { inputTranscription: { text: "yes, run them" } } });
  socket.receive(toolCall("asked", "send_thread_message", { text: "run the tests" }));
  expect(send).toHaveBeenCalledOnce();
});

it("answers a status question from the live state and sends nothing to the agent", () => {
  const send = vi.fn(async () => {});
  const thread = fakeFeed({ ...idle, status: "running", runId: "r", step: "Ran vp test" });
  const { socket } = call({ threadFeed: thread.feed, onSendMessage: send });
  socket.receive(toolCall("look", "read_thread"));
  expect(socket.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "look",
    response: { success: true, agentNow: { status: "running", step: "Ran vp test" } },
  });
  expect(send).not.toHaveBeenCalled();
});

it("reads the latest rows when no live state is available", () => {
  const rows = ["assistant: Next, verify the cobalt badge on staging."];
  const { socket } = call({ visibleThread: rows, readVisibleThread: () => rows });
  socket.receive(toolCall("look", "read_thread"));
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
    success: true,
    agentNow: null,
    recent: rows,
  });
});

it("asks the server about the thread instead of searching rows on the phone", async () => {
  const rows = ["user: hello"];
  const askThread = vi.fn(async (question: string) => `heard ${question}`);
  const { socket } = call({ visibleThread: rows, readVisibleThread: () => rows, askThread });
  rows.push("assistant: The cobalt badge test failed on staging");
  socket.receive(toolCall("find", "ask_thread", { question: "מה עם cobalt badge" }));
  await vi.waitFor(() => {
    expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
      success: true,
      answer: "heard מה עם cobalt badge",
    });
  });
  expect(askThread).toHaveBeenCalledExactlyOnceWith("מה עם cobalt badge");
  expect(socket.json(-1).toolResponse.functionResponses[0].response.answer).not.toContain(
    "cobalt badge test",
  );
});

it("does not announce the end of a run the call stopped itself", async () => {
  const running = { ...idle, status: "running" as const, runId: "r" };
  const thread = fakeFeed(running);
  const { socket } = call({ threadFeed: thread.feed, onStopThread: async () => {} });
  socket.receive(toolCall("halt", "stop_thread"));
  await Promise.resolve();
  await Promise.resolve();
  const before = socket.sent.length;
  thread.push({ ...running, status: "interrupted" });
  expect(socket.sent).toHaveLength(before);
});

it("stops the agent only through stop_thread, and says so when stopping is unavailable", async () => {
  const stop = vi.fn(async () => {});
  const { socket, events } = call({ onStopThread: stop });
  socket.receive(toolCall("halt", "stop_thread"));
  await Promise.resolve();
  await Promise.resolve();
  expect(stop).toHaveBeenCalledOnce();
  expect(socket.json(-1).toolResponse.functionResponses[0].response).toEqual({
    success: true,
    status: "stop_requested",
  });
  expect(events).toContainEqual({ type: "action", action: "stop", state: "done" });
  const bare = call();
  bare.socket.receive(toolCall("halt", "stop_thread"));
  expect(bare.socket.json(-1).toolResponse.functionResponses[0].response.success).toBe(false);
});

it("resumes a Gemini call on a fresh token after goAway without repeating handled tools", async () => {
  const send = vi.fn(async () => {});
  const token = Promise.withResolvers<string>();
  const { socket, onReady, onClose, events } = call({
    onSendMessage: send,
    mintToken: () => token.promise,
  });
  socket.receive({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
  socket.receive(toolCall("once", "send_thread_message", { text: "build it" }));
  socket.receive({ goAway: { timeLeft: "10s" } });
  // The model is mid-turn, so the rotation waits for it to finish.
  expect(events).not.toContainEqual({ type: "connection", state: "reconnecting" });
  socket.receive({ serverContent: { turnComplete: true } });
  expect(events).toContainEqual({ type: "connection", state: "reconnecting" });
  token.resolve("second");
  await token.promise;
  const next = FakeSocket.all[1]!;
  expect(next.url).toContain("access_token=second");
  next.open();
  expect(next.json(0).setup.sessionResumption).toEqual({ handle: "h1" });
  next.receive({ setupComplete: {} });
  next.receive(toolCall("once", "send_thread_message", { text: "build it" }));
  next.receive(toolCall("again", "send_thread_message", { text: "build it" }));
  await Promise.resolve();
  await Promise.resolve();
  expect(send).toHaveBeenCalledOnce();
  // The resumed session asked again, so it hears the first call's answer for both ids.
  const answered = next.sent
    .map((raw) => JSON.parse(raw).toolResponse?.functionResponses[0])
    .filter(Boolean);
  expect(answered).toMatchObject([
    { id: "once", response: { success: true } },
    { id: "again", response: { success: true } },
  ]);
  expect(onReady).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  expect(events).toContainEqual({ type: "connection", state: "live" });
});

it("keeps a status answer it could not deliver for the session that resumes and asks again", async () => {
  const onRecord = vi.fn();
  const thread = fakeFeed({ ...idle, status: "running", runId: "r" });
  const { session, socket } = call({
    threadFeed: thread.feed,
    mintToken: async () => "second",
    onRecord,
  });
  socket.receive({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
  socket.readyState = 2;
  socket.receive(toolCall("look", "read_thread"));
  socket.onclose?.({ code: 1006 });
  await Promise.resolve();
  await Promise.resolve();
  const next = FakeSocket.all[1]!;
  next.open();
  next.receive({ setupComplete: {} });
  next.receive(toolCall("look", "read_thread"));
  expect(next.json(-1).toolResponse.functionResponses[0]).toMatchObject({
    id: "look",
    response: { success: true, agentNow: { status: "running" } },
  });
  session.close();
  expect(onRecord.mock.calls[0]?.[0].threadSearch.attempts).toMatchObject([
    { matches: 1, error: "response_failed" },
  ]);
});

it("ends a dropped call it cannot resume, as a failure", () => {
  const { socket, onClose } = call({ mintToken: async () => "next" });
  socket.onclose?.({ code: 1006 });
  expect(onClose).toHaveBeenCalledWith(true);
});

it("shows the caller's words and the reply as captions while they arrive", () => {
  const { socket, events } = call();
  socket.receive({ serverContent: { inputTranscription: { text: "what is it " } } });
  socket.receive({ serverContent: { inputTranscription: { text: "doing?" } } });
  socket.receive({ serverContent: { outputTranscription: { text: "Running tests." } } });
  expect(events.filter((e) => e.type === "caption")).toEqual([
    { type: "caption", speaker: "user", text: "what is it" },
    { type: "caption", speaker: "user", text: "what is it doing?" },
    { type: "caption", speaker: "model", text: "Running tests." },
  ]);
});

it("waits through thinking pauses unless the caller picks quick turn-taking", () => {
  const setup = (patience: "quick" | "balanced" | "patient") =>
    buildGeminiLiveSetupMessage({ preferences: { ...defaultLivePreferences, patience } }).setup;
  expect(setup("balanced")).toMatchObject({
    realtimeInputConfig: {
      automaticActivityDetection: {
        endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
        silenceDurationMs: 900,
      },
    },
  });
  expect(setup("patient")).toMatchObject({
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 1600 } },
  });
  expect(setup("quick")).not.toHaveProperty("realtimeInputConfig");
  const openai = (patience: "quick" | "balanced" | "patient") => {
    const options = {
      provider: "openai" as const,
      preferences: { ...defaultLivePreferences, patience },
    };
    return buildOpenAIRealtimeSetup(options, buildGeminiLiveSetupMessage(options).setup).session
      .audio.input.turn_detection;
  };
  expect(openai("quick")).toEqual({ type: "server_vad", interrupt_response: true });
  expect(openai("balanced")).toEqual({
    type: "semantic_vad",
    eagerness: "auto",
    interrupt_response: true,
  });
  expect(openai("patient")).toMatchObject({ type: "semantic_vad", eagerness: "low" });
});

it("keeps the call's last action through the reply and clears it when the caller speaks again", () => {
  const captions = createLiveCaptionsStore();
  captions.apply({ type: "caption", speaker: "user", text: "what is it doing?" });
  captions.apply({ type: "action", action: "read", state: "done" });
  captions.apply({ type: "caption", speaker: "model", text: "It finished." });
  expect(liveCaptionStatus(captions.get())).toEqual({ kind: "checked" });
  captions.apply({ type: "caption", speaker: "user", text: "thanks" });
  expect(liveCaptionStatus(captions.get())).toBeNull();
});
