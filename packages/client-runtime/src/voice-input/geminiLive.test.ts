import {
  defaultLivePreferences,
  liveCallTotals,
  liveHistoryCost,
  liveNotebook,
  type LiveCallRecord,
} from "./geminiLiveHistory.ts";
import { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";
import type { LiveThreadState } from "./liveThreadFeed.ts";
import { visibleLiveMessage } from "./geminiLiveVisibleThread.ts";
import type { LiveCallFailure } from "./liveCallFailure.ts";
import type { AssistantPipeline, OpenAssistantInput } from "./assistantPipeline.ts";
import { GEMINI_LIVE_SETUP_TIMEOUT_MS } from "./liveConnection.ts";
import { LIVE_WAIT_CUE_DELAY_MS } from "./liveWaitCue.ts";
import { GEMINI_LIVE_MODEL } from "@t3tools/contracts/environmentHttp";
import { expect, it, vi } from "vite-plus/test";
import {
  EARLY_ACTION_WAIT_MS,
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  GEMINI_LIVE_VIDEO_MIME,
  LIVE_MAX_BUFFERED_BYTES,
  TEXT_PIPELINE_COALESCE_MS,
  buildGeminiLiveSetupMessage,
  buildGeminiLiveSocketUrl,
  createGeminiLiveProtocolSession,
  decodeBase64Bytes,
  decodePcm16Base64,
  encodePcm16Base64,
  parseGeminiLiveServerPayload,
  type GeminiLiveAudioFrame,
  type GeminiLiveProtocolSession,
  type GeminiLiveSocketConstructor,
} from "./geminiLive.ts";

class FakeSocket {
  static last: FakeSocket | undefined;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount: number | undefined = 0;
  readonly url: string;
  readonly sent: string[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeSocket.last = this;
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(data: unknown) {
    const payload = typeof data === "string" ? data : JSON.stringify(data);
    this.onmessage?.({ data: payload });
  }
}

function start(options?: {
  readonly live?: import("./geminiLive.ts").LiveCallOptions;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
  readonly bufferedAmount?: number;
  readonly onFlushPlayback?: () => void;
}) {
  const onReady = vi.fn();
  const onAudio = vi.fn<(frame: GeminiLiveAudioFrame) => void>();
  const onInterrupted = vi.fn();
  const onFlushPlayback = vi.fn();
  const onClose = vi.fn<(failure: LiveCallFailure | null) => void>();
  const session = createGeminiLiveProtocolSession({
    ...options?.live,
    token: "tok en",
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.now ? { now: options.now } : {}),
    onReady,
    onAudioPcm16: onAudio,
    onInterrupted,
    onFlushPlayback: () => {
      onFlushPlayback();
      options?.onFlushPlayback?.();
    },
    onClose,
    WebSocket: FakeSocket as unknown as GeminiLiveSocketConstructor,
  });
  const socket = FakeSocket.last;
  if (!socket) throw new Error("socket was not created");
  if (options && "bufferedAmount" in options) socket.bufferedAmount = options.bufferedAmount;
  return { session, socket, onReady, onAudio, onInterrupted, onFlushPlayback, onClose };
}

function ready(session: GeminiLiveProtocolSession, socket: FakeSocket) {
  socket.open();
  socket.receive({ setupComplete: {} });
  return session;
}

const pcm = Int16Array.of(0, 1, -1, 32767, -32768);

it("builds the constrained socket url and the shared setup message", () => {
  expect(buildGeminiLiveSocketUrl("tok en")).toBe(
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=tok%20en",
  );
  expect(buildGeminiLiveSetupMessage()).toEqual({
    setup: {
      model: GEMINI_LIVE_MODEL,
      generationConfig: {
        responseModalities: ["AUDIO"],
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      },
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: {},
    },
  });
});

it("round-trips pcm16 past 64KiB, including a byte view and a missing btoa", () => {
  const bytes = new Uint8Array(70_000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i & 0xff;
  const encoded = encodePcm16Base64(bytes);
  expect(decodeBase64Bytes(encoded)).toEqual(bytes);
  const backing = new Uint8Array([9, 9, 1, 0, 2, 0, 9]);
  const view = new Int16Array(backing.buffer, 2, 2);
  expect(decodePcm16Base64(encodePcm16Base64(view))).toEqual(Int16Array.of(1, 2));
  expect(encodePcm16Base64(Uint8Array.of(0))).toBe("AA==");
  expect(encodePcm16Base64(Uint8Array.of(0, 1))).toBe("AAE=");
  vi.stubGlobal("btoa", undefined);
  vi.stubGlobal("atob", undefined);
  try {
    expect(typeof globalThis.btoa).not.toBe("function");
    expect(typeof globalThis.atob).not.toBe("function");
    expect(encodePcm16Base64(bytes)).toBe(encoded);
    expect(decodeBase64Bytes(encodePcm16Base64(Uint8Array.of(0, 1, 2)))).toEqual(
      Uint8Array.of(0, 1, 2),
    );
    expect(decodePcm16Base64(encodePcm16Base64(pcm))).toEqual(pcm);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("parses setup, interruption, and pcm from text or binary payloads", () => {
  const encoded = encodePcm16Base64(pcm);
  const message = {
    serverContent: {
      modelTurn: {
        parts: [
          { inlineData: { mimeType: "audio/wav", data: encoded } },
          { inlineData: { mimeType: "audio/pcm;rate=24000", data: encoded } },
        ],
      },
    },
  };
  const json = JSON.stringify(message);
  const bytes = new TextEncoder().encode(json);
  const fromText = parseGeminiLiveServerPayload(json);
  const fromBuffer = parseGeminiLiveServerPayload(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  const fromBytes = parseGeminiLiveServerPayload(bytes);
  expect(fromText).toEqual(fromBuffer);
  expect(fromBuffer).toEqual(fromBytes);
  expect(fromText).toHaveLength(1);
  const audio = fromText[0];
  expect(audio?.type).toBe("audio");
  if (audio?.type !== "audio") throw new Error("expected audio");
  expect(audio.frame.pcm16).toEqual(pcm);
  expect(audio.frame.base64).toBe(encoded);
  expect(audio.frame.bytes.buffer).toBe(audio.frame.pcm16.buffer);
  expect(audio.frame.sampleRate).toBe(24_000);
  expect(parseGeminiLiveServerPayload(JSON.stringify({ setupComplete: {} }))).toEqual([
    { type: "setupComplete" },
  ]);
  expect(
    parseGeminiLiveServerPayload(
      JSON.stringify({
        serverContent: {
          interrupted: true,
          modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: encoded } }] },
        },
      }),
    ),
  ).toEqual([{ type: "interrupted" }]);
});

it("completes setup and plays parsed pcm until the model interrupts", () => {
  const { session, socket, onReady, onAudio, onInterrupted, onClose } = start();
  try {
    expect(socket.url).toBe(buildGeminiLiveSocketUrl("tok en"));
    expect(session.sendAudioBase64("AAEC")).toBe(false);
    socket.open();
    expect(JSON.parse(socket.sent[0] ?? "")).toEqual(buildGeminiLiveSetupMessage());
    socket.receive({ setupComplete: {} });
    expect(onReady).toHaveBeenCalledOnce();
    socket.receive({ setupComplete: {} });
    expect(onReady).toHaveBeenCalledOnce();
    expect(session.sendAudioPcm16(pcm)).toBe(true);
    // What the caller said while the call was connecting goes out first.
    expect(socket.sent.slice(1).map((sent) => JSON.parse(sent))).toEqual(
      ["AAEC", encodePcm16Base64(pcm)].map((data) => ({
        realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data } },
      })),
    );
    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [
            { inlineData: { mimeType: "audio/pcm;rate=16000", data: encodePcm16Base64(pcm) } },
          ],
        },
      },
    });
    expect(onAudio).toHaveBeenCalledOnce();
    expect(onAudio.mock.calls[0]?.[0].pcm16).toEqual(pcm);
    expect(onAudio.mock.calls[0]?.[0].sampleRate).toBe(16_000);
    socket.receive({ serverContent: { interrupted: true } });
    expect(onInterrupted).toHaveBeenCalledOnce();
    socket.receive("not-json");
    expect(onClose).toHaveBeenCalledExactlyOnceWith("disconnected");
  } finally {
    session.close();
  }
});

const pipeline: AssistantPipeline = {
  id: "personal",
  name: "Personal",
  mode: "audio",
  instructions: "Short answers",
  speak: true,
  steps: { nodes: [], wires: [], voices: { me: { name: "Me", sound: "private-voice" } } },
};

it("never replays unfiltered microphone frames while connecting, reconnecting or after a failed gate", async () => {
  const push = vi.fn();
  const close = vi.fn();
  const openAssistantInput = vi.fn<OpenAssistantInput>(() => ({ push, close }));
  const { session, socket, onClose } = start({
    now: () => 0,
    live: {
      assistantPipeline: pipeline,
      openAssistantInput,
      mintToken: async () => ({ token: "next" }),
    },
  });
  const [filter] = openAssistantInput.mock.calls[0]!;
  const clean = encodePcm16Base64(Int16Array.of(2, 3));
  session.sendAudioPcm16(pcm);
  expect(push).toHaveBeenCalledWith(encodePcm16Base64(pcm));
  filter.onAudio(clean);
  ready(session, socket);
  expect(socket.sent.join("")).not.toContain("private-voice");
  expect(socket.sent.slice(1).map((row) => JSON.parse(row).realtimeInput.audio.data)).toEqual([
    clean,
  ]);
  session.networkChanged();
  session.sendAudioBase64("AQIDBA==");
  await Promise.resolve();
  const next = FakeSocket.last!;
  expect(next).not.toBe(socket);
  ready(session, next);
  expect(next.sent.slice(1).map((row) => JSON.parse(row).realtimeInput.audio.data)).toEqual([
    clean,
  ]);
  expect(openAssistantInput).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith("AQIDBA==");
  filter.onError(new Error("gate failed"));
  expect(onClose).toHaveBeenCalledExactlyOnceWith("pipeline");
  expect(close).toHaveBeenCalledOnce();
  filter.onAudio(clean);
  expect(session.sendAudioPcm16(pcm)).toBe(false);
  expect(next.sent).toHaveLength(2);
  expect(next.closed).toBe(true);
});

it("refuses a selected pipeline without its processor before opening a provider socket", () => {
  const onClose = vi.fn();
  const mintToken = vi.fn(async () => ({ token: "unused" }));
  const session = createGeminiLiveProtocolSession({
    assistantPipeline: pipeline,
    mintToken,
    onAudioPcm16: vi.fn(),
    onInterrupted: vi.fn(),
    onClose,
    WebSocket: FakeSocket as unknown as GeminiLiveSocketConstructor,
  });
  expect(session.sendAudioPcm16(pcm)).toBe(false);
  expect(onClose).toHaveBeenCalledExactlyOnceWith("pipeline");
  expect(mintToken).not.toHaveBeenCalled();
});

it.each(["gemini", "openai"] as const)(
  "sends only local words to %s and captions a silent reply",
  (provider) => {
    vi.useFakeTimers();
    try {
      const openAssistantInput = vi.fn<OpenAssistantInput>(() => ({
        push: vi.fn(),
        close: vi.fn(),
      }));
      const onEvent = vi.fn();
      const onRecord = vi.fn();
      const { session, socket, onAudio, onClose } = start({
        live: {
          provider,
          onEvent,
          onRecord,
          assistantPipeline: { ...pipeline, mode: "text", speak: false },
          openAssistantInput,
        },
      });
      const [filter] = openAssistantInput.mock.calls[0]!;
      session.sendAudioBase64("AQIDBA==");
      filter.onText("hello");
      socket.open();
      expect(socket.sent[0]).toContain("Short answers");
      expect(socket.sent[0]).not.toContain("private-voice");
      if (provider === "openai") {
        expect(JSON.parse(socket.sent[0]!).session.output_modalities).toEqual(["text"]);
        socket.receive({ type: "session.updated" });
        expect(socket.sent).toHaveLength(1);
        vi.advanceTimersByTime(TEXT_PIPELINE_COALESCE_MS);
        expect(socket.sent.slice(1).map((row) => JSON.parse(row))).toEqual([
          {
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "hello" }],
            },
          },
          { type: "response.create" },
        ]);
        socket.receive({ type: "response.output_text.delta", delta: "hi", item_id: "a" });
      } else {
        socket.receive({ setupComplete: {} });
        expect(socket.sent).toHaveLength(1);
        vi.advanceTimersByTime(TEXT_PIPELINE_COALESCE_MS);
        expect(socket.sent.slice(1).map((row) => JSON.parse(row))).toEqual([
          { realtimeInput: { text: "hello" } },
        ]);
        socket.receive({
          serverContent: {
            outputTranscription: { text: "hi" },
            modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQIDBA==" } }] },
          },
        });
      }
      expect(onEvent).toHaveBeenCalledWith({ type: "caption", speaker: "user", text: "hello" });
      expect(onEvent).toHaveBeenCalledWith({ type: "caption", speaker: "model", text: "hi" });
      expect(onAudio).not.toHaveBeenCalled();
      const before = socket.sent.length;
      filter.onAudio("AQIDBA==");
      expect(onClose).toHaveBeenCalledExactlyOnceWith("pipeline");
      expect(socket.sent).toHaveLength(before);
      // Silent replies must not record played-audio latency metrics.
      expect(onRecord.mock.calls[0]?.[0].timings?.firstAudioMs).toBeUndefined();
      expect(onRecord.mock.calls[0]?.[0].timings?.turnEndToFirstAudioMs).toBeUndefined();
      session.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("fails when setup does not finish within 30s and ignores the deadline after setup", () => {
  vi.useFakeTimers();
  try {
    const timedOut = start();
    timedOut.socket.open();
    vi.advanceTimersByTime(GEMINI_LIVE_SETUP_TIMEOUT_MS - 1);
    expect(timedOut.onClose).not.toHaveBeenCalled();
    expect(timedOut.onReady).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(timedOut.onClose).toHaveBeenCalledExactlyOnceWith("unavailable");
    expect(timedOut.socket.closed).toBe(true);
    timedOut.socket.onclose?.({ code: 1006 });
    expect(timedOut.onClose).toHaveBeenCalledOnce();

    const readySession = start();
    ready(readySession.session, readySession.socket);
    vi.advanceTimersByTime(GEMINI_LIVE_SETUP_TIMEOUT_MS);
    expect(readySession.onClose).not.toHaveBeenCalled();
    readySession.session.close();
  } finally {
    vi.useRealTimers();
  }
});

it("sends audio below the buffer cap or without a bufferedAmount, and counts a full line as lost", () => {
  const { session, socket, onClose } = start();
  ready(session, socket);
  socket.bufferedAmount = LIVE_MAX_BUFFERED_BYTES.gemini - 1;
  expect(session.sendAudioBase64("AAEC")).toBe(true);
  socket.bufferedAmount = undefined;
  expect(session.sendAudioPcm16(pcm)).toBe(true);
  expect(socket.sent).toHaveLength(3);
  socket.bufferedAmount = LIVE_MAX_BUFFERED_BYTES.gemini;
  expect(session.sendAudioBase64("AAEC")).toBe(false);
  expect(onClose).toHaveBeenCalledExactlyOnceWith("disconnected");
});

it("sends at most one video frame per second unless forced", () => {
  let now = 5_000;
  const { session, socket } = start({ now: () => now });
  try {
    ready(session, socket);
    expect(session.sendVideoJpegBase64("one")).toBe(true);
    expect(session.sendVideoJpegBase64("two")).toBe(false);
    now += GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS - 1;
    expect(session.sendVideoJpegBase64("three")).toBe(false);
    now += 1;
    expect(session.sendVideoJpegBase64("four")).toBe(true);
    expect(session.sendVideoJpegBase64("five", true)).toBe(true);
    expect(session.sendVideoJpegBase64("six")).toBe(false);
    expect(socket.sent.slice(1).map((frame) => JSON.parse(frame))).toEqual([
      { realtimeInput: { video: { mimeType: GEMINI_LIVE_VIDEO_MIME, data: "one" } } },
      { realtimeInput: { video: { mimeType: GEMINI_LIVE_VIDEO_MIME, data: "four" } } },
      { realtimeInput: { video: { mimeType: GEMINI_LIVE_VIDEO_MIME, data: "five" } } },
    ]);
  } finally {
    session.close();
  }
});

it("closes cleanly, reports why a socket closed, and tears down an abort once", () => {
  const clean = start();
  clean.session.close();
  expect(clean.onClose).toHaveBeenCalledExactlyOnceWith(null);
  expect(clean.socket.closed).toBe(true);
  clean.session.close();
  clean.socket.onclose?.({ code: 1000 });
  expect(clean.onClose).toHaveBeenCalledOnce();

  const quota = "You exceeded your current quota, please check your plan and billing details.";
  for (const [closed, reason] of [
    [{ code: 1006 }, "unavailable"],
    [{ code: 1007, reason: "Unsupported language code 'hebrew'" }, "refused"],
    [{ code: 1011, reason: quota }, "rate-limit"],
  ] as const) {
    const remote = start();
    remote.socket.open();
    remote.socket.onclose?.(closed);
    expect(remote.onClose).toHaveBeenCalledExactlyOnceWith(reason);
    expect(remote.socket.closed).toBe(true);
  }

  const abort = new AbortController();
  const cancelled = start({ signal: abort.signal });
  abort.abort();
  expect(cancelled.onClose).toHaveBeenCalledExactlyOnceWith(null);
  expect(cancelled.socket.closed).toBe(true);
  abort.abort();
  cancelled.session.close();
  cancelled.socket.onclose?.({ code: 1006 });
  expect(cancelled.onClose).toHaveBeenCalledOnce();

  const already = new AbortController();
  already.abort();
  FakeSocket.last = undefined;
  const onClose = vi.fn();
  const session = createGeminiLiveProtocolSession({
    token: "tok en",
    signal: already.signal,
    onReady: vi.fn(),
    onAudioPcm16: vi.fn(),
    onInterrupted: vi.fn(),
    onClose,
    WebSocket: FakeSocket as unknown as GeminiLiveSocketConstructor,
  });
  expect(onClose).toHaveBeenCalledExactlyOnceWith(null);
  expect(FakeSocket.last).toBeUndefined();
  session.close();
  expect(onClose).toHaveBeenCalledOnce();
});

it("queues a requested message once, acknowledges its result and records the completed call", async () => {
  const send = vi.fn<(text: string) => Promise<void>>();
  const delivery = Promise.withResolvers<void>();
  send.mockReturnValue(delivery.promise);
  const data = new Map<string, string>();
  const storage = {
    read: (key: string) => data.get(key) ?? null,
    write: (key: string, value: string) => {
      data.set(key, value);
    },
    keys: () => [...data.keys()],
  };
  const book = liveNotebook(storage);
  const { socket, session } = start({
    live: {
      preferences: { ...defaultLivePreferences, proactiveVideo: true, voice: "Kore" },
      onSendMessage: send,
      onRecord: book.saveCall,
      thread: "Test",
    },
  });
  ready(session, socket);
  expect(JSON.parse(socket.sent[0]!)).toMatchObject({
    setup: {
      proactivity: { proactiveVideo: true },
      generationConfig: {
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
      },
    },
  });
  const payload = {
    toolCall: {
      functionCalls: [{ id: "call", name: "send_thread_message", args: { text: "A message" } }],
    },
  };
  socket.receive(payload);
  socket.receive(payload);
  expect(send).toHaveBeenCalledExactlyOnceWith("A message");
  expect(socket.sent).toHaveLength(1);
  delivery.resolve();
  await delivery.promise;
  expect(JSON.parse(socket.sent[1]!)).toMatchObject({
    toolResponse: { functionResponses: [{ id: "call", response: { success: true } }] },
  });
  const refusal = Promise.withResolvers<void>();
  send.mockReturnValueOnce(refusal.promise);
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "late-denial", name: "send_thread_message", args: { text: "second" } }],
    },
  });
  expect(socket.sent).toHaveLength(2);
  refusal.reject(new Error("permission revoked"));
  await refusal.promise.catch(() => {});
  expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
    toolResponse: { functionResponses: [{ id: "late-denial", response: { success: false } }] },
  });
  socket.receive({
    serverContent: { outputTranscription: { text: "Queued." } },
    usageMetadata: {
      promptTokenCount: 10,
      responseTokenCount: 20,
      totalTokenCount: 30,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 10 }],
      responseTokensDetails: [{ modality: "AUDIO", tokenCount: 20 }],
    },
  });
  session.close();
  const records = liveNotebook(storage).calls();
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    thread: "Test",
    threadSend: { offered: true, attempts: [{ status: "accepted" }, { status: "unconfirmed" }] },
    transcript: [{ speaker: "model", text: "Queued." }],
  });
  expect(liveCallTotals(records[0]!).usd?.min).toBeCloseTo(0.0002475, 9);
});

it("reports a rejected thread send to Gemini and keeps the call open", () => {
  const { socket, session, onClose } = start({
    live: {
      onSendMessage: () => {
        throw new Error("Thread permission revoked");
      },
    },
  });
  ready(session, socket);
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "denied", name: "send_thread_message", args: { text: "Send this" } }],
    },
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
    toolResponse: {
      functionResponses: [
        { id: "denied", name: "send_thread_message", response: { success: false } },
      ],
    },
  });
  session.close();
});

it("estimates a price range when Gemini omits modality counts", () => {
  const call: LiveCallRecord = {
    started: 1,
    ended: 2,
    thread: "",
    failed: false,
    transcript: [],
    usage: [
      {
        promptTokenCount: 146,
        responseTokenCount: 18,
        totalTokenCount: 164,
        promptTokensDetails: [{ modality: "TEXT", tokenCount: 97 }],
        thoughtsTokenCount: 32,
      },
    ],
  };
  const { usd, total } = liveCallTotals(call);
  expect(total).toBe(164);
  expect(usd?.min).toBeLessThan(usd!.max);
  expect(liveCallTotals({ ...call, usage: [] }).usd).toBeNull();
});

it("follows queued model speech until interruption", () => {
  vi.useFakeTimers();
  try {
    const onLevel = vi.fn();
    const { socket, session } = start({ live: { onLevel } });
    ready(session, socket);
    const samples = new Int16Array(7200).fill(16384);
    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: encodePcm16Base64(samples),
              },
            },
          ],
        },
      },
    });
    expect(onLevel).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(onLevel).toHaveBeenCalledTimes(2);
    socket.receive({ serverContent: { interrupted: true } });
    expect(onLevel).toHaveBeenLastCalledWith("model", 0);
    vi.advanceTimersByTime(500);
    expect(onLevel).toHaveBeenCalledTimes(3);
    session.close();
  } finally {
    vi.useRealTimers();
  }
});

it("combines earlier machine histories with new device calls and shares preferences", () => {
  const data = new Map<string, string>();
  const storage = {
    read: (key: string) => data.get(key) ?? null,
    write: (key: string, value: string) => {
      data.set(key, value);
    },
    keys: () => [...data.keys()],
  };
  data.set("t3.gemini-live.a/preferences", JSON.stringify({ voice: "Kore" }));
  const call: LiveCallRecord = {
    started: 1,
    ended: 2,
    failed: false,
    thread: "thread",
    transcript: [],
    usage: [{ promptTokenCount: 1, totalTokenCount: 1 }],
  };
  data.set("t3.gemini-live.a/call/1", JSON.stringify(call));
  data.set("t3.gemini-live.b/call/2", JSON.stringify({ ...call, started: 2 }));
  data.set("t3.gemini-live.call/corrupt", "{}");
  const book = liveNotebook(storage);
  expect(book.preferences().voice).toBe("Kore");
  data.set(
    "t3.gemini-live.preferences",
    JSON.stringify({ voice: "Puck", thinking: "HIGH", patience: "patient" }),
  );
  const loaded = liveNotebook(storage).preferences();
  expect(loaded.voice).toBe("Puck");
  expect(loaded.patience).toBe("patient");
  expect(loaded).not.toHaveProperty("thinking");
  book.savePreferences(loaded);
  expect(JSON.parse(data.get("t3.gemini-live.preferences")!)).not.toHaveProperty("thinking");
  book.saveCall({ ...call, started: 3 });
  expect(book.calls().map((record) => record.started)).toEqual([3, 2, 1]);
  const cost = liveCallTotals(call).usd!;
  expect(liveHistoryCost(book.calls())).toEqual({
    usd: { min: cost.min * 3, max: cost.max * 3 },
    unpriced: 0,
  });
  expect(liveHistoryCost([call, { ...call, usage: [] }])).toEqual({ usd: cost, unpriced: 1 });
  expect(liveHistoryCost([{ ...call, usage: [] }])).toEqual({ usd: null, unpriced: 1 });
  const listener = vi.fn();
  const unsubscribe = book.subscribeCalls(listener);
  book.saveCall({ ...call, started: 4 });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(book.calls()[0]?.started).toBe(4);
  unsubscribe();
});

it("starts in the current thread with bounded recent context and asks the server about earlier rows", async () => {
  const rows = [
    "user: early zebra decision",
    ...Array.from({ length: 20 }, (_, i) => "assistant: " + i + "x".repeat(1300)),
    "user: current question",
  ];
  const onRecord = vi.fn();
  const askThread = vi.fn(async () => "The early decision was zebra.");
  const { socket, session } = start({
    live: {
      onRecord,
      thread: "Release plan",
      allowThreadSearch: true,
      visibleThread: rows,
      askThread,
      preferences: { ...defaultLivePreferences, instructions: "Respond in Hebrew." },
    },
  });
  ready(session, socket);
  const setup = JSON.parse(socket.sent[0]!).setup;
  expect(setup.tools[0].functionDeclarations.map((tool: { name: string }) => tool.name)).toEqual([
    "read_thread",
    "ask_thread",
  ]);
  const guidance = setup.systemInstruction.parts
    .map((part: { text: string }) => part.text)
    .join("\n");
  expect(guidance).toContain("ask_thread");
  expect(guidance).toContain("Never say the filler without calling the tool");
  expect(guidance).toContain("call read_thread without speaking first");
  expect(
    setup.tools[0].functionDeclarations.find((tool: { name: string }) => tool.name === "ask_thread")
      .description,
  ).toContain("never the filler without the call");
  expect(
    setup.tools[0].functionDeclarations.find(
      (tool: { name: string }) => tool.name === "read_thread",
    ).description,
  ).not.toContain("filler");
  expect(guidance).not.toContain("search_visible_thread");
  const openai = buildOpenAIRealtimeSetup(
    {
      onRecord,
      thread: "Release plan",
      allowThreadSearch: true,
      visibleThread: rows,
      askThread,
      preferences: { ...defaultLivePreferences, instructions: "Respond in Hebrew." },
      provider: "openai",
    },
    setup,
  ).session;
  expect(openai.instructions).toContain("Never say the filler without calling the tool");
  expect(openai.tools.find((tool) => tool.name === "ask_thread")?.description).toContain(
    "never the filler without the call",
  );
  expect(guidance).not.toContain("promise");
  expect(setup.systemInstruction.parts[0].text).toBe("Respond in Hebrew.");
  const context = JSON.parse(setup.systemInstruction.parts.at(-1).text);
  expect(context.title).toBe("Release plan");
  expect(context.recent).toEqual([rows.at(-2), "user: current question"]);
  expect(context.recent).not.toContain(rows[0]);
  expect(context.recent.join("\n").length).toBeLessThanOrEqual(3000);
  expect(setup.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
  const conversation = buildGeminiLiveSetupMessage({
    visibleThread: [
      "assistant: Verify the cobalt badge before delivery.",
      ...Array.from({ length: 14 }, () => "Build output ".repeat(100)),
    ],
  }).setup.systemInstruction;
  expect(JSON.parse(conversation!.parts.at(-1)!.text).recent).toEqual([
    "assistant: Verify the cobalt badge before delivery.",
  ]);
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "look", name: "ask_thread", args: { question: "EARLY zebra" } }],
    },
  });
  await vi.waitFor(() => {
    expect(JSON.parse(socket.sent.at(-1)!).toolResponse.functionResponses[0].response).toEqual({
      success: true,
      answer: "The early decision was zebra.",
    });
  });
  expect(askThread).toHaveBeenCalledExactlyOnceWith("EARLY zebra");
  session.close();
  expect(onRecord.mock.calls[0]?.[0].threadSearch).toEqual({
    offered: true,
    attempts: [{ at: expect.any(Number), matches: 1 }],
  });
});

it("shares the last exchange with ChatGPT Live and caps it around 3k characters", () => {
  const agentNow: LiveThreadState = {
    status: "running",
    runId: "r",
    userMessageId: "m",
    runningFor: 4,
    step: "Ran vp test",
    waitingFor: null,
    waitingId: null,
    reply: null,
    queued: 0,
  };
  const older = "assistant: " + "a".repeat(1800);
  const newer = "user: " + "b".repeat(1800);
  const rows = ["user: early zebra decision", older, "Checked file " + "z".repeat(4000), newer];
  const options = {
    thread: "Release plan",
    visibleThread: rows,
    preferences: defaultLivePreferences,
    threadFeed: { read: () => agentNow, rows: () => rows, queue: () => [], subscribe: () => {} },
  };
  const google = buildGeminiLiveSetupMessage(options).setup;
  const context = JSON.parse(google.systemInstruction!.parts.at(-1)!.text);
  expect(google.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
  expect(context.title).toBe("Release plan");
  expect(context.agentNow).toEqual(agentNow);
  expect(context.recent).toEqual([older.slice(-(3000 - newer.length - 1)), newer]);
  expect(context.recent.join("\n").length).toBeLessThanOrEqual(3000);
  expect(JSON.stringify(context)).not.toContain("early zebra");
  const openai = buildOpenAIRealtimeSetup({ ...options, provider: "openai" }, google).session;
  expect(openai.instructions).toContain(JSON.stringify(context));
  const filled = "user: " + "c".repeat(4000);
  const longReply = JSON.parse(
    buildGeminiLiveSetupMessage({
      visibleThread: [older, filled],
    }).setup.systemInstruction!.parts.at(-1)!.text,
  ).recent;
  expect(longReply).toEqual([older.slice(-1000), filled.slice(-1999)]);
});

it("leaves a spoken promise to check to the model instead of answering for it", () => {
  const onSendMessage = vi.fn(async () => {});
  const { socket, session } = start({
    live: {
      visibleThread: ["assistant: Verify the staging badge."],
      allowThreadSearch: true,
      onSendMessage,
    },
  });
  ready(session, socket);
  const sent = socket.sent.length;
  socket.receive({ serverContent: { inputTranscription: { text: "מה הסטטוס?" } } });
  socket.receive({
    serverContent: { outputTranscription: { text: "אבדוק מה הסטטוס." }, turnComplete: true },
  });
  expect(socket.sent).toHaveLength(sent);
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "send", name: "send_thread_message", args: { text: "Verify it" } }],
    },
  });
  expect(onSendMessage).toHaveBeenCalledOnce();
});

it("keeps collapsed prompt bodies and context chip payloads outside the model's readable history", () => {
  const message = {
    role: "user",
    text: "Visible heading\nprivate folded detail",
    createdBy: "agent" as const,
  };
  expect(visibleLiveMessage(message, "preview")).toBe("Visible heading");
  expect(
    visibleLiveMessage(
      { role: "assistant", text: "Open [report](https://example.com/private) <!--hidden-->" },
      "open",
    ),
  ).toBe("Open report");
  expect(visibleLiveMessage(message, "open")).toBe(message.text);
  expect(
    visibleLiveMessage(
      { role: "user", text: 'Read this <t3_context version="1">provider metadata</t3_context>' },
      "open",
    ),
  ).toBe("Read this");
  expect(
    visibleLiveMessage(
      {
        role: "assistant",
        text: "Plan <details><summary>Notes</summary><details>nested</details>hidden</details>",
      },
      "unmeasured",
    ),
  ).toBe("Plan Notes");
});

it("keeps recent thread context without asking an older host for an ungranted search tool", () => {
  const onRecord = vi.fn();
  const { socket, session } = start({
    live: { onRecord, thread: "Local title", visibleThread: ["user: visible request"] },
  });
  ready(session, socket);
  const setup = JSON.parse(socket.sent[0]!).setup;
  expect(setup.tools).toBeUndefined();
  expect(JSON.parse(setup.systemInstruction.parts.at(-1).text).recent).toEqual([
    "user: visible request",
  ]);
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "look", name: "ask_thread", args: { question: "request" } }],
    },
  });
  expect(JSON.parse(socket.sent.at(-1)!).toolResponse.functionResponses[0].response).toEqual({
    success: false,
  });
  session.close();
  expect(onRecord.mock.calls[0]?.[0].threadSearch).toEqual({
    offered: false,
    attempts: [{ at: expect.any(Number), matches: null, error: "unavailable" }],
  });
});

it("negotiates Realtime, streams 24 kHz PCM and JPEG, and acknowledges a tool batch after delivery", async () => {
  const receipt = Promise.withResolvers<void>();
  const send = vi.fn(() => receipt.promise);
  const { session, socket, onReady, onAudio, onInterrupted } = start({
    live: {
      provider: "openai",
      allowThreadSearch: true,
      visibleThread: ["orchid 78139"],
      askThread: async () => "orchid 78139",
      onSendMessage: send,
    },
  });
  socket.open();
  expect(JSON.parse(socket.sent[0]!)).toMatchObject({
    type: "session.update",
    session: { tools: expect.any(Array) },
  });
  expect(onReady).not.toHaveBeenCalled();
  socket.receive({ type: "session.updated" });
  expect(onReady).toHaveBeenCalledOnce();
  session.sendAudioPcm16(new Int16Array(160));
  expect(decodePcm16Base64(JSON.parse(socket.sent.at(-1)!).audio)).toHaveLength(240);
  session.sendVideoJpegBase64("jpeg", true);
  expect(JSON.parse(socket.sent.at(-1)!).item.content[0].image_url).toBe(
    "data:image/jpeg;base64,jpeg",
  );
  socket.receive({ type: "response.output_audio.delta", item_id: "a", delta: "AQID" });
  expect(onAudio.mock.calls[0]?.[0].sampleRate).toBe(24000);
  socket.receive({ type: "response.output_audio.delta", item_id: "a", delta: "BA==" });
  expect(onAudio.mock.calls.map(([frame]) => frame.base64)).toEqual(["AQI=", "AwQ="]);
  socket.receive({ type: "input_audio_buffer.speech_started" });
  expect(onInterrupted).toHaveBeenCalledOnce();
  socket.receive({ type: "input_audio_buffer.speech_stopped" });
  const done = {
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "1",
          name: "ask_thread",
          arguments: '{"question":"orchid"}',
        },
        {
          type: "function_call",
          call_id: "2",
          name: "send_thread_message",
          arguments: '{"text":"78139"}',
        },
      ],
    },
  };
  socket.receive(done);
  socket.receive(done);
  expect(send).toHaveBeenCalledExactlyOnceWith("78139");
  await vi.waitFor(() => {
    expect(JSON.parse(socket.sent.at(-1)!).item.output).toContain("orchid 78139");
  });
  receipt.resolve();
  await receipt.promise;
  expect(JSON.parse(socket.sent.at(-2)!).item.output).toContain("accepted_by_thread");
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ type: "response.create" });
  session.close();
});

it("keeps provider choices and voices on the device, including legacy Gemini preferences", () => {
  const values = new Map<string, string>([
    ["t3.gemini-live.preferences", JSON.stringify({ ...defaultLivePreferences, voice: "Puck" })],
  ]);
  const storage = {
    read: (key: string) => values.get(key) ?? null,
    write: (key: string, value: string) => {
      values.set(key, value);
    },
    keys: () => [...values.keys()],
  };
  const book = liveNotebook(storage);
  expect(book.provider()).toBe("gemini");
  book.selectProvider("openai");
  expect(book.preferences("openai").voice).toBe("marin");
  book.savePreferences({ ...book.preferences("openai"), voice: "cedar" }, "openai");
  const reopened = liveNotebook(storage);
  expect(reopened.provider()).toBe("openai");
  expect(reopened.preferences("openai").voice).toBe("cedar");
  expect(reopened.preferences().voice).toBe("Puck");
});

it("prices Realtime audio, cached images, reasoning, and separately billed transcription", () => {
  const call: LiveCallRecord = {
    provider: "openai",
    started: 0,
    ended: 1,
    failed: false,
    thread: "",
    transcript: [],
    usage: [
      {
        total_tokens: 150,
        input_tokens: 120,
        output_tokens: 30,
        input_token_details: {
          text_tokens: 50,
          audio_tokens: 50,
          image_tokens: 20,
          cached_tokens: 10,
          cached_tokens_details: { image_tokens: 10 },
        },
        output_token_details: { text_tokens: 5, audio_tokens: 20, reasoning_tokens: 5 },
      },
      {
        model: "gpt-4o-mini-transcribe",
        type: "tokens",
        input_tokens: 10,
        output_tokens: 5,
        total_tokens: 15,
      },
      { model: "gpt-transcribe", type: "duration", seconds: 4 },
    ],
  };
  const totals = liveCallTotals(call);
  expect(totals.total).toBe(165);
  expect(totals.thinking).toBe(5);
  expect(totals.usd?.min).toBeCloseTo(
    (50 * 4 + 50 * 32 + 10 * 5 + 10 * 0.5 + 10 * 24 + 20 * 64 + 10 * 1.25 + 5 * 5) / 1e6 +
      (4 / 60) * 0.0045,
    10,
  );
});

it.each(["gemini", "openai"] as const)(
  "delivers one run result to the active %s call, while allowing audio and stopping on hangup",
  async (provider) => {
    const watcher = vi.fn<import("./liveRunResult.ts").LiveRunReceipt>();
    const { session, socket } = start({ live: { provider, onSendMessage: async () => watcher } });
    socket.open();
    const openai = provider === "openai";
    socket.receive(openai ? { type: "session.updated" } : { setupComplete: {} });
    const call = { name: "send_thread_message", text: "run the verification" };
    socket.receive(
      openai
        ? {
            type: "response.done",
            response: {
              status: "completed",
              output: [
                {
                  type: "function_call",
                  call_id: "send",
                  name: call.name,
                  arguments: JSON.stringify({ text: call.text }),
                },
              ],
            },
          }
        : {
            toolCall: {
              functionCalls: [{ id: "send", name: call.name, args: { text: call.text } }],
            },
          },
    );
    await Promise.resolve();
    const [publish, signal] = watcher.mock.calls[0]!;
    expect(session.sendAudioPcm16(new Int16Array(160))).toBe(true);
    if (openai) {
      socket.receive({ type: "input_audio_buffer.speech_started" });
      socket.receive({ type: "response.done", response: { status: "cancelled" } });
    }
    const before = socket.sent.length;
    publish({ status: "completed", text: "ORCHID-9271" });
    expect(socket.sent.slice(before).join("")).toContain("ORCHID-9271");
    if (openai) expect(socket.sent.slice(before).join("")).not.toContain("response.create");
    session.close();
    expect(signal.aborted).toBe(true);
    publish({ status: "completed", text: "late result" });
    expect(socket.sent.join("")).not.toContain("late result");
  },
);

it("does not play a wait cue for a read_thread that answers immediately", async () => {
  vi.useFakeTimers();
  try {
    const { session, socket, onAudio } = start({
      live: {
        allowThreadSearch: true,
        visibleThread: ["assistant: The cobalt badge is staged."],
      },
    });
    ready(session, socket);
    socket.receive({ toolCall: { functionCalls: [{ id: "look", name: "read_thread" }] } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onAudio).not.toHaveBeenCalled();
    session.close();
  } finally {
    vi.useRealTimers();
  }
});

it("plays a wait cue while ask_thread is pending, then stops it for model audio, barge-in, and the answer", async () => {
  vi.useFakeTimers();
  try {
    let resolveAsk: (answer: string) => void = () => {};
    const order: string[] = [];
    const { session, socket, onAudio, onFlushPlayback, onInterrupted } = start({
      live: {
        allowThreadSearch: true,
        visibleThread: ["user: hi"],
        askThread: () =>
          new Promise<string>((resolve) => {
            resolveAsk = resolve;
          }),
      },
    });
    ready(session, socket);
    onAudio.mockImplementation((frame) => {
      order.push(frame.cue ? "cue" : "model");
    });
    socket.receive({
      toolCall: {
        functionCalls: [{ id: "look", name: "ask_thread", args: { question: "earlier" } }],
      },
    });
    await vi.advanceTimersByTimeAsync(LIVE_WAIT_CUE_DELAY_MS - 1);
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(["cue"]);
    socket.receive({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: encodePcm16Base64(new Int16Array(24_000)),
              },
            },
          ],
        },
      },
    });
    expect(onFlushPlayback).toHaveBeenCalledOnce();
    expect(order).toEqual(["cue", "model"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(order).toEqual(["cue", "model"]);
    socket.receive({ serverContent: { interrupted: true } });
    expect(onInterrupted).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(order).toEqual(["cue", "model"]);
    resolveAsk("The early decision was zebra.");
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(socket.sent.at(-1)!).toolResponse.functionResponses[0].response.answer).toBe(
      "The early decision was zebra.",
    );
    session.close();
  } finally {
    vi.useRealTimers();
  }
});

it("suppresses unprompted assistant audio, captions, and acting tools until the caller speaks", async () => {
  let time = 1_000;
  const onRecord = vi.fn();
  const onEvent = vi.fn();
  const onSendMessage = vi.fn(async () => {});
  const { session, socket, onAudio } = start({
    now: () => time,
    live: {
      assistantScreen: "Home/threads",
      visibleThread: ["user: earlier"],
      onSendMessage,
      onEvent,
      onRecord,
      mintToken: async () => ({ token: "reconnected" }),
    },
  });
  time += 120;
  ready(session, socket);
  // Model attempts to act before any caller speech.
  socket.receive({
    toolCall: {
      functionCalls: [{ id: "premature", name: "send_thread_message", args: { text: "hi" } }],
    },
  });
  expect(onSendMessage).not.toHaveBeenCalled();
  expect(JSON.parse(socket.sent.at(-1)!).toolResponse.functionResponses[0].response.success).toBe(
    false,
  );
  // Model attempts to greet before any caller speech; held until turnComplete discards it.
  socket.receive({
    serverContent: {
      outputTranscription: { text: "Hi, how can I help?" },
      modelTurn: {
        parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: encodePcm16Base64(pcm) } }],
      },
      turnComplete: true,
    },
  });
  expect(onAudio).not.toHaveBeenCalled();
  expect(onEvent.mock.calls.some(([e]) => e.type === "caption" && e.speaker === "model")).toBe(
    false,
  );
  // Reconnecting before the caller speaks must not bypass the gate.
  socket.onclose?.({ code: 1006 });
  await Promise.resolve();
  const next = FakeSocket.last!;
  expect(next).not.toBe(socket);
  ready(session, next);
  next.receive({
    serverContent: {
      outputTranscription: { text: "Welcome back!" },
      modelTurn: {
        parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: encodePcm16Base64(pcm) } }],
      },
      turnComplete: true,
    },
  });
  expect(onAudio).not.toHaveBeenCalled();
  // Caller speaks and finishes a turn.
  const loud = new Int16Array(640).fill(8_000);
  const quiet = new Int16Array(640);
  for (let i = 0; i < 6; i++) {
    time += 40;
    session.sendAudioPcm16(loud);
  }
  // 13 * 40ms = 520ms >= quick silenceMs (500ms) -> wordsEnded fires on the 13th quiet frame.
  for (let i = 0; i < 13; i++) {
    time += 40;
    session.sendAudioPcm16(quiet);
  }
  time += 320;
  next.receive({
    serverContent: {
      outputTranscription: { text: "Got it." },
      modelTurn: {
        parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: encodePcm16Base64(pcm) } }],
      },
    },
  });
  expect(onAudio).toHaveBeenCalledOnce();
  expect(onEvent).toHaveBeenCalledWith({ type: "caption", speaker: "model", text: "Got it." });
  session.close();
  expect(onRecord).toHaveBeenCalledOnce();
  expect(onRecord.mock.calls[0]![0].timings).toMatchObject({
    connectMs: 120,
    suppressedEarlyAudioChunks: 2,
    turnEndToFirstAudioMs: [320],
  });
  expect(onRecord.mock.calls[0]![0].timings.firstAudioMs).toBeGreaterThan(120);
});

it("releases a held Gemini reply when user transcript arrives after audio without local loudness", () => {
  const onEvent = vi.fn();
  const onRecord = vi.fn();
  const { session, socket, onAudio } = start({
    live: { assistantScreen: "Home/threads", onEvent, onRecord },
  });
  ready(session, socket);
  // Soft-spoken caller stayed under local loudness threshold; model audio arrives before transcript.
  socket.receive({
    serverContent: {
      outputTranscription: { text: "I heard you." },
      modelTurn: {
        parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: encodePcm16Base64(pcm) } }],
      },
    },
  });
  expect(onAudio).not.toHaveBeenCalled();
  // Now inputTranscription arrives -> held reply releases in user-then-model order.
  socket.receive({ serverContent: { inputTranscription: { text: "כן" } } });
  expect(onAudio).toHaveBeenCalledOnce();
  const captions = onEvent.mock.calls
    .filter(([e]) => e.type === "caption")
    .map(([e]) => ({ speaker: e.speaker, text: e.text }));
  expect(captions).toEqual([
    { speaker: "user", text: "כן" },
    { speaker: "model", text: "I heard you." },
  ]);
  session.close();
  expect(onRecord.mock.calls[0]![0].timings?.suppressedEarlyAudioChunks).toBeUndefined();
});

it("discards the entire tail of an unprompted greeting when the caller starts speaking mid-greeting", () => {
  let time = 1_000;
  const onRecord = vi.fn();
  const { session, socket, onAudio } = start({
    now: () => time,
    live: {
      provider: "openai",
      assistantScreen: "Home/threads",
      preferences: { ...defaultLivePreferences, interruptible: false },
      onRecord,
    },
  });
  socket.open();
  socket.receive({ type: "session.updated" });
  socket.receive({ type: "response.output_audio.delta", item_id: "greet", delta: "AQI=" });
  expect(onAudio).not.toHaveBeenCalled();
  // Caller starts talking mid-greeting; tail of "greet" must stay suppressed until turnComplete.
  socket.receive({ type: "input_audio_buffer.speech_started" });
  socket.receive({ type: "response.output_audio.delta", item_id: "greet", delta: "AQI=" });
  expect(onAudio).not.toHaveBeenCalled();
  socket.receive({ type: "response.done", response: { status: "completed" } });
  // Next turn is a real reply to the caller.
  time += 300;
  socket.receive({ type: "input_audio_buffer.speech_stopped" });
  time += 200;
  socket.receive({ type: "response.output_audio.delta", item_id: "reply", delta: "AQI=" });
  expect(onAudio).toHaveBeenCalledOnce();
  session.close();
  expect(onRecord.mock.calls[0]![0].timings).toMatchObject({
    suppressedEarlyAudioChunks: 2,
    turnEndToFirstAudioMs: [200],
  });
});

it("uses server speech_stopped (not local silence) for OpenAI patient-mode latency with real PCM frames", () => {
  let time = 1_000;
  const onRecord = vi.fn();
  const { session, socket, onAudio } = start({
    now: () => time,
    live: {
      provider: "openai",
      assistantScreen: "Home/threads",
      preferences: { ...defaultLivePreferences, patience: "patient" },
      onRecord,
    },
  });
  socket.open();
  socket.receive({ type: "session.updated" });
  const loud = new Int16Array(640).fill(8_000);
  const quiet = new Int16Array(640);
  for (let i = 0; i < 6; i++) {
    time += 40;
    session.sendAudioPcm16(loud);
  }
  time += 100;
  socket.receive({ type: "input_audio_buffer.speech_stopped" });
  // Local patient silence (1600ms) has not elapsed yet.
  for (let i = 0; i < 42; i++) {
    time += 40;
    session.sendAudioPcm16(quiet);
  }
  socket.receive({ type: "response.output_audio.delta", item_id: "reply", delta: "AQI=" });
  expect(onAudio).toHaveBeenCalledOnce();
  session.close();
  expect(onRecord.mock.calls[0]![0].timings?.turnEndToFirstAudioMs).toEqual([1680]);
});

it("preserves pending text on hang-up within the coalesce window and enforces remaining window after connect", () => {
  vi.useFakeTimers();
  try {
    const onRecord = vi.fn();
    const openAssistantInput = vi.fn<OpenAssistantInput>(() => ({
      push: vi.fn(),
      close: vi.fn(),
    }));
    const { session, socket } = start({
      live: {
        provider: "gemini",
        assistantScreen: "T3 Lite",
        assistantPipeline: { ...pipeline, mode: "text", speak: false },
        openAssistantInput,
        onRecord,
      },
    });
    const [filter] = openAssistantInput.mock.calls[0]!;
    filter.onText("first part");
    vi.advanceTimersByTime(100);
    socket.open();
    socket.receive({ setupComplete: {} });
    // Only 100ms elapsed; must still wait the remaining 350ms.
    expect(socket.sent).toHaveLength(1);
    vi.advanceTimersByTime(100);
    filter.onText("second part");
    session.close();
    expect(onRecord.mock.calls[0]![0].transcript).toEqual([
      { speaker: "user", text: "first part second part\n" },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("blocks acting tools from a discarded greeting turn and replays early rejections after resume", async () => {
  const onSendMessage = vi.fn(async () => {});
  const { session, socket } = start({
    live: {
      assistantScreen: "Home/threads",
      onSendMessage,
      mintToken: async () => ({ token: "resumed" }),
    },
  });
  ready(session, socket);
  // Reject an early acting tool before caller speaks, then resume and replay the same tool ID.
  socket.receive({
    sessionResumptionUpdate: { newHandle: "h1", resumable: true },
    toolCall: {
      functionCalls: [{ id: "early-id", name: "send_thread_message", args: { text: "hi" } }],
    },
  });
  expect(onSendMessage).not.toHaveBeenCalled();
  socket.onclose?.({ code: 1006 });
  await Promise.resolve();
  const resumed = FakeSocket.last!;
  ready(session, resumed);
  resumed.receive({
    toolCall: {
      functionCalls: [{ id: "early-id", name: "send_thread_message", args: { text: "hi" } }],
    },
  });
  expect(JSON.parse(resumed.sent.at(-1)!).toolResponse.functionResponses[0]).toMatchObject({
    id: "early-id",
    response: { success: false },
  });
  // Now start an OpenAI-style discarded greeting with caption-only before audio + tool in response.done.
  const openaiSend = vi.fn(async () => {});
  const openai = start({
    live: {
      provider: "openai",
      assistantScreen: "Home/threads",
      onSendMessage: openaiSend,
    },
  });
  openai.socket.open();
  openai.socket.receive({ type: "session.updated" });
  openai.socket.receive({
    type: "response.output_audio_transcript.delta",
    item_id: "greet-cap",
    delta: "Hello!",
  });
  // Caller starts speaking (interruptible: true); caption item must stay blocked for subsequent audio AND tools.
  openai.socket.receive({ type: "input_audio_buffer.speech_started" });
  openai.socket.receive({
    type: "response.output_audio.delta",
    item_id: "greet-cap",
    delta: "AQI=",
  });
  expect(openai.onAudio).not.toHaveBeenCalled();
  openai.socket.receive({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "greet-tool",
          name: "send_thread_message",
          arguments: '{"text":"should not run"}',
        },
      ],
    },
  });
  expect(openaiSend).not.toHaveBeenCalled();
  session.close();
  openai.session.close();
});

it("delivers T3 updates deferred before first speech once the caller speaks and goes quiet", () => {
  vi.useFakeTimers();
  try {
    let time = 1_000;
    let listener: ((state: import("./liveThreadFeed.ts").LiveThreadState) => void) | undefined;
    const baseState: import("./liveThreadFeed.ts").LiveThreadState = {
      status: "running",
      runId: "r1",
      userMessageId: "m1",
      runningFor: 2,
      step: null,
      waitingFor: null,
      waitingId: null,
      reply: null,
      queued: 0,
    };
    const { session, socket } = start({
      now: () => time,
      live: {
        assistantScreen: "Home/threads",
        threadFeed: {
          read: () => baseState,
          rows: () => ["user: hello"],
          queue: () => [],
          subscribe: (fn) => {
            listener = fn;
          },
        },
      },
    });
    ready(session, socket);
    listener?.({ ...baseState, status: "completed", reply: "Build green." });
    expect(socket.sent).toHaveLength(1);
    // Caller speaks, then stays quiet past ANSWER_FIRST_MS.
    const loud = new Int16Array(640).fill(8_000);
    for (let i = 0; i < 6; i++) {
      time += 40;
      session.sendAudioPcm16(loud);
    }
    time += 9_000;
    vi.advanceTimersByTime(1_000);
    expect(socket.sent.slice(1).join("")).toContain("Build green.");
    session.close();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["gemini", "openai"] as const)(
  "coalesces rapid text-mode pipeline chunks on %s before starting a reply",
  (provider) => {
    vi.useFakeTimers();
    try {
      const openAssistantInput = vi.fn<OpenAssistantInput>(() => ({
        push: vi.fn(),
        close: vi.fn(),
      }));
      const { session, socket } = start({
        live: {
          provider,
          assistantScreen: "T3 Lite",
          assistantPipeline: { ...pipeline, mode: "text", speak: false },
          openAssistantInput,
        },
      });
      socket.open();
      socket.receive(provider === "openai" ? { type: "session.updated" } : { setupComplete: {} });
      const [filter] = openAssistantInput.mock.calls[0]!;
      const before = socket.sent.length;
      filter.onText("I want");
      vi.advanceTimersByTime(TEXT_PIPELINE_COALESCE_MS - 100);
      filter.onText("to check tasks");
      expect(socket.sent).toHaveLength(before);
      vi.advanceTimersByTime(TEXT_PIPELINE_COALESCE_MS - 1);
      expect(socket.sent).toHaveLength(before);
      vi.advanceTimersByTime(1);
      if (provider === "openai") {
        expect(socket.sent.slice(before).map((raw) => JSON.parse(raw))).toEqual([
          {
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "I want to check tasks" }],
            },
          },
          { type: "response.create" },
        ]);
      } else {
        expect(socket.sent.slice(before).map((raw) => JSON.parse(raw))).toEqual([
          { realtimeInput: { text: "I want to check tasks" } },
        ]);
      }
      session.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("tracks OpenAI Realtime turn latency from speech_stopped to first audio chunk", () => {
  let time = 2_000;
  const onRecord = vi.fn();
  const { session, socket, onAudio } = start({
    now: () => time,
    live: {
      provider: "openai",
      assistantScreen: "Home/threads",
      onRecord,
    },
  });
  time += 250;
  socket.open();
  socket.receive({ type: "session.updated" });
  socket.receive({ type: "response.output_audio.delta", item_id: "early", delta: "AQI=" });
  expect(onAudio).not.toHaveBeenCalled();
  socket.receive({ type: "input_audio_buffer.speech_started" });
  socket.receive({ type: "response.done", response: { status: "cancelled" } });
  time += 500;
  socket.receive({ type: "input_audio_buffer.speech_stopped" });
  time += 410;
  socket.receive({ type: "response.output_audio.delta", item_id: "reply", delta: "AQI=" });
  expect(onAudio).toHaveBeenCalledOnce();
  session.close();
  expect(onRecord.mock.calls[0]![0].timings).toMatchObject({
    connectMs: 250,
    firstAudioMs: 1160,
    suppressedEarlyAudioChunks: 1,
    turnEndToFirstAudioMs: [410],
  });
});

it("lets an early action wait for a quiet caller's words, and runs it once or never", async () => {
  vi.useFakeTimers();
  try {
    let id = 0;
    const onSendAtRead: number[] = [];
    const early = (then: (call: ReturnType<typeof start>, id: string) => void | Promise<void>) => {
      const onSendMessage = vi.fn(async () => {});
      onSendAtRead.length = 0;
      const call = start({
        live: {
          assistantScreen: "Home/threads",
          onSendMessage,
          queue: {
            list: () => (onSendAtRead.push(onSendMessage.mock.calls.length), []),
          } as never,
          mintToken: async () => ({ token: "next" }),
        },
      });
      ready(call.session, call.socket);
      call.session.sendAudioPcm16(new Int16Array(640).fill(300));
      const name = `early-${++id}`;
      call.socket.receive(sendCall(name));
      expect(onSendMessage).not.toHaveBeenCalled();
      return Promise.resolve(then(call, name)).then(() => {
        vi.advanceTimersByTime(EARLY_ACTION_WAIT_MS);
        call.session.close();
        return onSendMessage.mock.calls.length;
      });
    };
    const sendCall = (name: string) => ({
      toolCall: {
        functionCalls: [{ id: name, name: "send_thread_message", args: { text: "run it" } }],
      },
    });
    const heard = (text: string) => ({ serverContent: { inputTranscription: { text } } });
    const answered = (socket: FakeSocket, name: string) =>
      socket.sent.filter((sent) => sent.includes(name) && sent.includes("toolResponse")).length;

    expect(
      await early((call, name) => {
        call.socket.receive(heard("תריץ"));
        call.socket.receive(heard(" את זה"));
        call.socket.receive(sendCall(name));
      }),
      "words arrive",
    ).toBe(1);
    expect(
      await early((call, name) => {
        call.socket.receive(heard("<noise>"));
        call.socket.receive(heard(" ."));
        vi.advanceTimersByTime(EARLY_ACTION_WAIT_MS);
        expect(answered(call.socket, name)).toBe(1);
        call.socket.receive(heard("late"));
        call.socket.receive(sendCall(name));
        expect(answered(call.socket, name)).toBe(1);
      }),
      "only noise",
    ).toBe(0);
    const queueCall = { toolCall: { functionCalls: [{ id: "list", name: "list_queue" }] } };
    const answers = (socket: FakeSocket) =>
      socket.sent.flatMap((sent) => {
        const [reply] = JSON.parse(sent).toolResponse?.functionResponses ?? [];
        return reply ? [reply.name] : [];
      });
    expect(
      await early((call) => {
        call.socket.receive(queueCall);
        expect(answers(call.socket)).toEqual([]);
        call.socket.receive(heard("run it"));
        expect(onSendAtRead).toEqual([1]);
      }),
      "a lookup behind the action waits its turn",
    ).toBe(1);
    expect(
      await early((call) => {
        call.socket.receive(queueCall);
        vi.advanceTimersByTime(EARLY_ACTION_WAIT_MS);
        expect(answers(call.socket)).toEqual(["send_thread_message", "list_queue"]);
      }),
      "a lookup behind a rejected action still runs",
    ).toBe(0);
    expect(
      await early((call) => {
        call.socket.receive({ serverContent: { interrupted: true } });
        call.socket.receive(heard("hello"));
      }),
      "the caller begins afterwards",
    ).toBe(0);
    expect(
      await early((call, name) => {
        call.socket.receive({ toolCallCancellation: { ids: [name] } });
        call.socket.receive(heard("hello"));
      }),
      "the provider cancels",
    ).toBe(0);
    expect(await early((call) => call.session.close()), "hang-up").toBe(0);
    expect(
      await early(async (call, name) => {
        call.socket.onclose?.({ code: 1006 });
        await Promise.resolve();
        const next = FakeSocket.last!;
        expect(next).not.toBe(call.socket);
        ready(call.session, next);
        next.receive(heard("run it"));
        next.receive(sendCall(name));
        next.receive(sendCall(name));
      }),
      "the resumed session repeats the call",
    ).toBe(1);
    expect(
      await early(async (call) => {
        call.socket.onclose?.({ code: 1006 });
        await Promise.resolve();
        ready(call.session, FakeSocket.last!);
        FakeSocket.last!.receive(heard("hello"));
      }),
      "the resumed session does not repeat it",
    ).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("names the rate of a frame that did not come at Gemini's own", () => {
  const { session, socket } = start();
  ready(session, socket);
  session.sendAudioBase64("AAAAAA==", 24_000);
  expect(JSON.parse(socket.sent.at(-1)!).realtimeInput.audio.mimeType).toBe("audio/pcm;rate=24000");
  session.close();
});

it.each([true, false])(
  "answers the caller after a discarded greeting is interrupted (turnComplete: %s)",
  (turnComplete) => {
    const { session, socket, onAudio } = start({ live: { assistantScreen: "Home/threads" } });
    ready(session, socket);
    const speech = {
      modelTurn: {
        parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: encodePcm16Base64(pcm) } }],
      },
    };
    socket.receive({ serverContent: speech });
    for (let i = 0; i < 6; i++) session.sendAudioPcm16(new Int16Array(640).fill(8_000));
    socket.receive({ serverContent: { interrupted: true, ...(turnComplete && { turnComplete }) } });
    expect(onAudio).not.toHaveBeenCalled();
    socket.receive({ serverContent: speech });
    expect(onAudio).toHaveBeenCalledOnce();
    session.close();
  },
);
