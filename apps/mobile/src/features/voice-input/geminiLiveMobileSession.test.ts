import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AppStateStatus } from "react-native";

import type { AudioSessionToken } from "../../lib/audioSession";
import { createGeminiLiveProtocolSession } from "../../../../../packages/client-runtime/src/voice-input/geminiLive";
import type { GeminiLiveSocketLike } from "../../../../../packages/client-runtime/src/voice-input/liveConnection";
import {
  GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS,
  GeminiLiveMobileSession,
  NO_LIVE_CALL,
  type GeminiLiveMobileDependencies,
  type LiveCallOwner,
} from "./geminiLiveMobileSession";

vi.mock("expo-audio", () => ({
  getRecordingPermissionsAsync: vi.fn(),
  requestRecordingPermissionsAsync: vi.fn(),
}));
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: vi.fn(),
  deactivateKeepAwake: vi.fn(),
}));
vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn() } }));
vi.mock("../../lib/audioSession", () => ({
  acquireAudioSession: vi.fn(),
  activateAudioSession: vi.fn(),
  releaseAudioSession: vi.fn(),
}));
vi.mock("../../connection/connection-clock", () => ({}));
vi.mock("../../connection/platform", () => ({}));
vi.mock("../../state/atom-registry", () => ({}));
vi.mock("../../state/session", () => ({}));
vi.mock("./liveDuplexAudio", () => ({}));
vi.mock("./voiceDestination", () => ({ runSpeech: vi.fn() }));
vi.mock("expo", () => ({
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS: 1_000,
  encodePcm16Base64: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
  createGeminiLiveProtocolSession: vi.fn(),
  createLiveCaptionsStore: () => ({
    get: () => ({ speaker: null, text: "", action: null, thread: null, reconnecting: false }),
    subscribe: () => () => {},
    apply: () => {},
  }),
  createLiveLevels: () => ({ set: () => {} }),
  liveCaptureRate: ({ provider }: { provider?: string }) =>
    provider === "openai" ? 24_000 : 16_000,
  liveCallRequests: vi.fn(),
}));

class FakeSocket implements GeminiLiveSocketLike {
  static last: FakeSocket | null = null;
  binaryType = "";
  bufferedAmount = 0;
  readyState = 0;
  readonly sent: unknown[] = [];
  onopen: GeminiLiveSocketLike["onopen"] = null;
  onmessage: GeminiLiveSocketLike["onmessage"] = null;
  onerror: GeminiLiveSocketLike["onerror"] = null;
  onclose: GeminiLiveSocketLike["onclose"] = null;

  constructor(readonly url: string) {
    FakeSocket.last = this;
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  realtime(field: "audio" | "video") {
    return this.sent.flatMap((message) => {
      const input = (message as { realtimeInput?: Record<string, { data: string }> }).realtimeInput;
      return input?.[field] ? [input[field].data] : [];
    });
  }
}

const caller = (key: string): LiveCallOwner => ({
  key,
  title: key,
  environmentId: EnvironmentId.make("legion"),
  open: () => {},
});
const owner = caller("thread");
const notification = { title: "Gemini Live call", text: "thread", hangUp: "Hang up" };

function setup(
  overrides: Partial<GeminiLiveMobileDependencies> = {},
  mintToken = async () => ({ token: "ephemeral-token" }),
) {
  let frameListener: ((pcmBase64: string, sampleRate?: number) => void) | null = null;
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  let hangUpListener = () => {};
  const releaseKeepAwake = vi.fn();
  const unsubscribeFrames = vi.fn();
  const unsubscribeAppState = vi.fn();
  const token: AudioSessionToken = { kind: "live", released: false };
  const base = {
    isAvailable: vi.fn(() => true),
    machineName: () => "Legion",
    requests: () => ({ mintToken, askThread: async () => "" }),
    requestMicrophonePermission: vi.fn(async () => true),
    requestCameraPermission: vi.fn(async () => true),
    acquireAudioSession: vi.fn((_onCancel: () => void) => token),
    activateAudioSession: vi.fn(async () => true),
    releaseAudioSession: vi.fn(async () => {}),
    keepAwake: vi.fn(() => releaseKeepAwake),
    createProtocolSession: vi.fn((options) =>
      createGeminiLiveProtocolSession({ ...options, WebSocket: FakeSocket }),
    ),
    prepareAudio: vi.fn(async (_sampleRate: number) => true),
    startAudio: vi.fn(async () => {}),
    writeAudio: vi.fn(async (_pcmBase64: string) => {}),
    flushAudio: vi.fn(async () => {}),
    subscribeAudioFrames: vi.fn((listener: (pcmBase64: string, sampleRate?: number) => void) => {
      frameListener = listener;
      return unsubscribeFrames;
    }),
    subscribeAudioPaused: () => () => {},
    subscribeAudioEnded: () => () => {},
    startService: async () => false,
    subscribeHangUp: (listener) => {
      hangUpListener = listener;
      return () => {};
    },
    subscribeNetworkChanges: () => () => {},
    runDueTimers: vi.fn(),
    captureScreenFrame: vi.fn(async () => "screen-jpeg"),
    pickImage: vi.fn(async (): Promise<string | null> => "picked-jpeg"),
    subscribeAppState: vi.fn((listener: (state: AppStateStatus) => void) => {
      appStateListener = listener;
      return unsubscribeAppState;
    }),
    appInFront: vi.fn(async () => {}),
  } satisfies GeminiLiveMobileDependencies;
  const deps = Object.assign(base, overrides);
  const session = new GeminiLiveMobileSession(deps);
  return {
    session,
    deps,
    token,
    releaseKeepAwake,
    unsubscribeFrames,
    unsubscribeAppState,
    emitFrame: (pcm: string, rate?: number) => frameListener?.(pcm, rate),
    emitAppState: (state: AppStateStatus) => appStateListener?.(state),
    emitHangUp: () => hangUpListener(),
  };
}

/** Lets the newest socket come up, as the provider would. */
function answer() {
  const socket = FakeSocket.last!;
  socket.open();
  socket.receive({ setupComplete: {} });
  return socket;
}

async function connect(harness: ReturnType<typeof setup>, from = owner) {
  await harness.session.start(from, {}, notification);
  const socket = answer();
  expect(harness.session.getSnapshot().phase).toBe("active");
  return socket;
}

beforeEach(() => {
  FakeSocket.last = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GeminiLiveMobileSession", () => {
  it("keeps the same assistant call and mute across full screen, bubble and chat", async () => {
    const harness = setup();
    const { session } = harness;
    const open = vi.fn();
    const socket = await connect(harness, { ...owner, assistant: true, open });
    const call = session.getSnapshot().call;
    expect(session.getSnapshot().presentation).toBe("full");
    session.toggleMute();
    session.present("bubble");
    harness.emitFrame("AAAAAA==");
    expect(socket.realtime("audio")).toEqual([]);
    session.present("chat");
    expect(open).toHaveBeenCalledOnce();
    expect(await session.startCamera()).toBe(true);
    session.present("full");
    expect(session.getSnapshot()).toMatchObject({
      presentation: "full",
      muted: true,
      visual: "none",
    });
    expect(session.getSnapshot().call).toBe(call);
    session.toggleMute();
    harness.emitFrame("AAAAAA==");
    expect(socket.realtime("audio")).toEqual(["AAAAAA=="]);
    session.hangUp();
    expect(session.getSnapshot()).toEqual(NO_LIVE_CALL);
  });

  it("routes ChatGPT calls through native duplex audio and image capture", async () => {
    vi.useFakeTimers();
    const started = Promise.withResolvers<void>();
    const h = setup({ startAudio: () => started.promise });
    void h.session.start(owner, { provider: "openai" }, notification);
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const socket = FakeSocket.last!;
    expect(socket.url).toContain("api.openai.com/v1/realtime");
    socket.open();
    socket.receive({ type: "session.updated" });
    socket.receive({ type: "response.output_audio.delta", item_id: "intro", delta: "AQI=" });
    expect(h.deps.writeAudio).not.toHaveBeenCalled();
    started.resolve();
    await vi.waitFor(() => expect(h.session.getSnapshot().phase).toBe("active"));
    expect(h.deps.writeAudio).toHaveBeenCalledWith("AQI=");
    h.deps.writeAudio.mockClear();
    expect(h.deps.prepareAudio).toHaveBeenCalledWith(24_000);
    // An older app build still captures at 16 kHz and names no rate.
    h.emitFrame("AAAAAA==");
    expect(socket.sent).toContainEqual({ type: "input_audio_buffer.append", audio: "AAAAAAAA" });
    h.emitFrame("AQACAA==", 24_000);
    expect(socket.sent).toContainEqual({ type: "input_audio_buffer.append", audio: "AQACAA==" });
    const burst = Buffer.alloc(4 * 24_000 * 2);
    for (let i = 0; i < burst.length; i++) burst[i] = i % 251;
    socket.receive({
      type: "response.output_audio.delta",
      item_id: "voice",
      delta: burst.toString("base64"),
    });
    const written = () =>
      Buffer.concat(
        vi.mocked(h.deps.writeAudio).mock.calls.map(([encoded]) => Buffer.from(encoded, "base64")),
      );
    expect(written().length).toBeGreaterThan(0);
    expect(written().length).toBeLessThan(3 * 24_000 * 2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(written()).toEqual(burst);
    socket.receive({
      type: "response.output_audio.delta",
      item_id: "voice",
      delta: burst.toString("base64"),
    });
    socket.receive({ type: "input_audio_buffer.speech_started" });
    expect(h.deps.flushAudio).toHaveBeenCalled();
    const writesAtInterrupt = h.deps.writeAudio.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.deps.writeAudio).toHaveBeenCalledTimes(writesAtInterrupt);
    await h.session.shareImage();
    expect(socket.sent).toContainEqual({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_image", image_url: "data:image/jpeg;base64,picked-jpeg" }],
      },
    });
    h.session.hangUp();
    expect(h.session.getSnapshot().phase).toBe("idle");
  });

  it("streams duplex audio, flushes on barge-in, and releases everything on hang-up", async () => {
    const harness = setup();
    const phases: unknown[] = [];
    harness.session.subscribe(() => {
      const { phase, microphone } = harness.session.getSnapshot();
      phases.push([phase, microphone]);
    });

    const socket = await connect(harness);
    expect(socket.url).toContain("access_token=ephemeral-token");
    expect(harness.deps.activateAudioSession).toHaveBeenCalledWith(harness.token);
    expect(harness.deps.keepAwake).toHaveBeenCalledOnce();
    expect(harness.deps.prepareAudio).toHaveBeenCalledOnce();
    expect(harness.deps.startAudio).toHaveBeenCalledOnce();
    expect(phases).toEqual([
      ["connecting", false],
      ["connecting", true],
      ["active", true],
    ]);

    harness.emitFrame("AAAAAA==");
    expect(socket.realtime("audio")).toEqual(["AAAAAA=="]);

    socket.receive({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAA=" } }] },
      },
    });
    expect(harness.deps.writeAudio).toHaveBeenCalledWith("AAA=");

    socket.receive({ serverContent: { interrupted: true } });
    expect(harness.deps.flushAudio).toHaveBeenCalledOnce();

    harness.session.hangUp();
    expect(harness.session.getSnapshot()).toEqual(NO_LIVE_CALL);
    expect(harness.unsubscribeFrames).toHaveBeenCalledOnce();
    expect(harness.unsubscribeAppState).toHaveBeenCalledOnce();
    expect(harness.releaseKeepAwake).toHaveBeenCalledOnce();
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledWith(harness.token);
    expect(socket.readyState).toBe(3);

    harness.emitFrame("AQIDBA==");
    expect(socket.realtime("audio")).toEqual(["AAAAAA=="]);
  });

  it("stops before taking the audio session when the microphone is denied", async () => {
    const harness = setup({ requestMicrophonePermission: vi.fn(async () => false) });
    await harness.session.start(owner, {}, notification);
    expect(harness.session.getSnapshot()).toEqual(
      expect.objectContaining({
        phase: "idle",
        visual: "none",
        error: "microphone_denied",
      }),
    );
    expect(harness.deps.acquireAudioSession).not.toHaveBeenCalled();
    expect(FakeSocket.last).toBeNull();
    expect(harness.unsubscribeAppState).toHaveBeenCalledOnce();
  });

  it("reports unavailable without native duplex audio", async () => {
    const harness = setup({ isAvailable: vi.fn(() => false) });
    await harness.session.start(owner, {}, notification);
    expect(harness.session.getSnapshot().error).toBe("unsupported");
    expect(harness.deps.requestMicrophonePermission).not.toHaveBeenCalled();
  });

  it("gives up when another owner keeps the audio session", async () => {
    const harness = setup({ activateAudioSession: vi.fn(async () => false) });
    await harness.session.start(owner, {}, notification);
    expect(harness.session.getSnapshot()).toMatchObject({ phase: "idle", error: "audio_busy" });
    expect(harness.deps.keepAwake).not.toHaveBeenCalled();
    expect(FakeSocket.last).toBeNull();
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledWith(harness.token);
  });

  it("hangs up when the audio session is taken over", async () => {
    let cancel = () => {};
    const harness = setup();
    harness.deps.acquireAudioSession.mockImplementation((onCancel: () => void) => {
      cancel = onCancel;
      return harness.token;
    });
    await connect(harness);
    cancel();
    expect(harness.session.getSnapshot()).toMatchObject({ phase: "idle", error: "audio_busy" });
    expect(harness.releaseKeepAwake).toHaveBeenCalledOnce();
  });

  it("keeps the microphone while a dropped line comes back", async () => {
    const harness = setup();
    const dropped = await connect(harness);
    dropped.onclose?.({ code: 1006 });
    expect(harness.session.getSnapshot()).toMatchObject({ phase: "connecting", error: null });
    await vi.waitFor(() => expect(FakeSocket.last).not.toBe(dropped));
    const next = answer();
    expect(harness.session.getSnapshot().phase).toBe("active");
    expect(harness.deps.releaseAudioSession).not.toHaveBeenCalled();
    harness.emitFrame("AAAA");
    expect(next.realtime("audio")).toEqual(["AAAA"]);
    harness.session.hangUp();
  });

  it("ends the running call when another thread starts one", async () => {
    const harness = setup();
    const first = await connect(harness);
    const second = await connect(harness, caller("other thread"));
    expect(first.readyState).toBe(3);
    expect(second.readyState).toBe(1);
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledOnce();
    expect(harness.session.getSnapshot().call?.owner.key).toBe("other thread");
    harness.session.hangUp();
  });

  it("goes on with the thread its draft became", async () => {
    let environment = () => owner.environmentId;
    const harness = setup({
      requests: (_options, environmentId) => {
        environment = environmentId;
        return { mintToken: async () => ({ token: "token" }) };
      },
    });
    await connect(harness, caller("draft"));
    const sent = { ...caller("thread"), environmentId: EnvironmentId.make("vps") };
    harness.session.follow("another draft", sent);
    expect(harness.session.getSnapshot().call?.owner.key).toBe("draft");
    harness.session.follow("draft", sent);
    expect(harness.session.getSnapshot()).toMatchObject({
      phase: "active",
      call: { owner: { key: "thread" } },
    });
    expect(environment()).toBe("vps");
    harness.session.hangUp();
  });

  it("cancels a connecting call without opening a socket", async () => {
    const minted = Promise.withResolvers<{ token: string }>();
    const harness = setup({}, () => minted.promise);
    await harness.session.start(owner, {}, notification);
    harness.session.hangUp();
    minted.resolve({ token: "late-token" });
    await minted.promise;
    expect(FakeSocket.last).toBeNull();
    expect(harness.session.getSnapshot()).toEqual(NO_LIVE_CALL);
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledOnce();
  });

  it("captures the screen at most once per second without overlapping captures", async () => {
    vi.useFakeTimers();
    let now = 0;
    const captures: Array<PromiseWithResolvers<string | null>> = [];
    const harness = setup({
      createProtocolSession: vi.fn((options) =>
        createGeminiLiveProtocolSession({ ...options, WebSocket: FakeSocket, now: () => now }),
      ),
      captureScreenFrame: vi.fn(() => {
        const capture = Promise.withResolvers<string | null>();
        captures.push(capture);
        return capture.promise;
      }),
    });
    const socket = await connect(harness);

    harness.session.toggleScreenShare();
    expect(harness.session.getSnapshot().visual).toBe("screen");
    await vi.advanceTimersByTimeAsync(0);
    expect(captures).toHaveLength(1);
    // A slow capture holds the next one back instead of piling up.
    await vi.advanceTimersByTimeAsync(GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS * 3);
    expect(captures).toHaveLength(1);

    captures[0]!.resolve("frame-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.realtime("video")).toEqual(["frame-1"]);
    await vi.advanceTimersByTimeAsync(GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS - 1);
    expect(captures).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(captures).toHaveLength(2);

    now += GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS;
    captures[1]!.resolve("frame-2");
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.realtime("video")).toEqual(["frame-1", "frame-2"]);

    await vi.advanceTimersByTimeAsync(GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS);
    expect(captures).toHaveLength(3);
    harness.session.hangUp();
    // A capture that settles after hang-up is dropped and schedules nothing.
    captures[2]!.resolve("stale");
    await vi.advanceTimersByTimeAsync(GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS * 3);
    expect(captures).toHaveLength(3);
    expect(socket.realtime("video")).toEqual(["frame-1", "frame-2"]);
    expect(harness.session.getSnapshot().visual).toBe("none");
  });

  it("recovers when the menu still owns focus on the first screen capture", async () => {
    vi.useFakeTimers();
    const capture = vi.fn(async (): Promise<string | null> => "screen").mockResolvedValueOnce(null);
    const harness = setup({ captureScreenFrame: capture });
    const socket = await connect(harness);
    harness.session.toggleScreenShare();
    await vi.advanceTimersByTimeAsync(200);
    expect(socket.realtime("video")).toEqual(["screen"]);
    expect(harness.session.getSnapshot().visual).toBe("screen");
    harness.session.hangUp();
  });

  it("stops screen sharing after repeated capture failures", async () => {
    const harness = setup({ captureScreenFrame: vi.fn(async () => null) });
    await connect(harness);
    harness.session.toggleScreenShare();
    await vi.waitFor(() =>
      expect(harness.session.getSnapshot()).toMatchObject({
        phase: "active",
        visual: "none",
        error: "screen_unavailable",
      }),
    );
  });

  it("sends a picked image immediately and throttles camera frames", async () => {
    const harness = setup();
    const socket = await connect(harness);

    expect(await harness.session.shareImage()).toBe(true);
    expect(socket.realtime("video")).toEqual(["picked-jpeg"]);

    expect(await harness.session.startCamera()).toBe(true);
    expect(harness.session.getSnapshot().visual).toBe("camera");
    expect(harness.session.sendCameraFrame("camera-1")).toBe(false);
    expect(socket.realtime("video")).toEqual(["picked-jpeg"]);

    harness.session.stopCamera();
    expect(harness.session.getSnapshot().visual).toBe("none");
    expect(harness.session.sendCameraFrame("camera-2")).toBe(false);
  });

  it("reports a denied camera without leaving the call", async () => {
    const harness = setup({ requestCameraPermission: vi.fn(async () => false) });
    await connect(harness);
    expect(await harness.session.startCamera()).toBe(false);
    expect(harness.session.getSnapshot()).toEqual(
      expect.objectContaining({
        phase: "active",
        visual: "none",
        error: "camera_denied",
      }),
    );
  });

  it("tears the call down when the app goes to the background", async () => {
    vi.useFakeTimers();
    const harness = setup();
    const socket = await connect(harness);
    harness.session.toggleScreenShare();
    harness.emitAppState("inactive");
    expect(harness.session.getSnapshot().phase).toBe("active");
    harness.emitAppState("background");
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.session.getSnapshot()).toEqual(NO_LIVE_CALL);
    expect(socket.readyState).toBe(3);
    expect(harness.releaseKeepAwake).toHaveBeenCalledOnce();
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledWith(harness.token);
  });

  it("goes on in the background while its notification runs, which can end it", async () => {
    vi.useFakeTimers();
    const notified = Promise.withResolvers<boolean>();
    const startService = vi.fn(() => notified.promise).mockResolvedValueOnce(false);
    const harness = setup({ startService });
    const socket = await connect(harness);
    // Android refused the notification at first, so it is tried again once the app is in front.
    harness.emitAppState("active");
    // The app can leave the screen before Android has answered.
    harness.emitAppState("background");
    notified.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    harness.emitFrame("AAAA");
    expect(socket.realtime("audio")).toEqual(["AAAA"]);
    // Android runs no timers here, and the app still has to reach its servers.
    expect(harness.deps.runDueTimers).toHaveBeenCalledOnce();
    harness.emitHangUp();
    expect(harness.session.getSnapshot()).toEqual(NO_LIVE_CALL);
    expect(socket.readyState).toBe(3);
  });

  it("stays connected while a permission sheet or picker backgrounds the app", async () => {
    vi.useFakeTimers();
    const permission = Promise.withResolvers<boolean>();
    const harness = setup({ requestMicrophonePermission: vi.fn(() => permission.promise) });
    const starting = harness.session.start(owner, {}, notification);
    harness.emitAppState("background");
    expect(harness.session.getSnapshot().phase).toBe("connecting");
    permission.resolve(true);
    await starting;
    const socket = answer();
    expect(harness.session.getSnapshot().phase).toBe("active");

    // Android hands over the picture before it brings the app back.
    const returned = Promise.withResolvers<void>();
    harness.deps.appInFront.mockImplementation(() => returned.promise);
    const sharing = harness.session.shareImage();
    harness.emitAppState("background");
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.session.getSnapshot().phase).toBe("active");
    returned.resolve();
    expect(await sharing).toBe(true);
    expect(socket.realtime("video")).toEqual(["picked-jpeg"]);

    harness.emitAppState("background");
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.session.getSnapshot().phase).toBe("idle");
  });

  it("overlaps token minting and socket setup with native audio preparation and records audioReadyMs", async () => {
    const prepare = Promise.withResolvers<boolean>();
    const onRecord = vi.fn();
    const mintToken = vi.fn(async () => ({ token: "parallel-token" }));
    const harness = setup({ prepareAudio: vi.fn(() => prepare.promise) }, mintToken);

    const starting = harness.session.start(owner, { onRecord }, notification);
    await vi.waitFor(() => expect(mintToken).toHaveBeenCalledOnce());
    // Connection has already opened while native prepareAudio is still running.
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
    expect(harness.session.getSnapshot().phase).toBe("connecting");

    const socket = answer();
    expect(socket.url).toContain("access_token=parallel-token");
    expect(harness.session.getSnapshot().phase).toBe("connecting");

    prepare.resolve(true);
    await starting;
    expect(harness.session.getSnapshot().phase).toBe("active");
    harness.session.hangUp();
    expect(onRecord).toHaveBeenCalledOnce();
    expect(onRecord.mock.calls[0]![0].timings.tapToAudioReadyMs).toBeGreaterThanOrEqual(0);
  });

  it("aborts the overlapped socket if prepareAudio reports audio_busy without saving a successful call record", async () => {
    const prepare = Promise.withResolvers<boolean>();
    const onRecord = vi.fn();
    const harness = setup({ prepareAudio: vi.fn(() => prepare.promise) });

    const starting = harness.session.start(owner, { onRecord }, notification);
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const socket = answer();
    prepare.resolve(false);
    await starting;
    expect(socket.readyState).toBe(3);
    expect(onRecord).not.toHaveBeenCalled();
    expect(harness.session.getSnapshot()).toMatchObject({ phase: "idle", error: "audio_busy" });
    expect(harness.deps.releaseAudioSession).toHaveBeenCalledWith(harness.token);
  });

  it("defaults waitForCallerSpeech on for assistant owners even without assistantScreen and ticks when muted", async () => {
    const createProtocolSession = vi.fn((options) =>
      createGeminiLiveProtocolSession({ ...options, WebSocket: FakeSocket }),
    );
    const harness = setup({ createProtocolSession });
    const socket = await connect(harness, { ...owner, assistant: true });
    expect(createProtocolSession.mock.calls[0]![0].waitForCallerSpeech).toBe(true);
    harness.session.toggleMute();
    harness.emitFrame("AAAAAA==");
    expect(socket.realtime("audio")).toEqual([]);
    harness.session.hangUp();
  });

  it("closes an abandoned connecting socket once it finishes opening (Android RN WebSocket race)", async () => {
    let closeCalls = 0;
    class DeferredCloseSocket extends FakeSocket {
      override close() {
        closeCalls += 1;
        // Android React Native ignores close() before onopen fires.
        if (this.readyState === 1) this.readyState = 3;
      }
    }
    const prepare = Promise.withResolvers<boolean>();
    const harness = setup({
      prepareAudio: vi.fn(() => prepare.promise),
      createProtocolSession: vi.fn((options) =>
        createGeminiLiveProtocolSession({ ...options, WebSocket: DeferredCloseSocket }),
      ),
    });
    const starting = harness.session.start(owner, {}, notification);
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const socket = FakeSocket.last!;
    prepare.resolve(false);
    await starting;
    expect(socket.readyState).toBe(0);
    // Once Android finishes the handshake, the retained close-only onopen closes it.
    socket.open();
    expect(closeCalls).toBeGreaterThanOrEqual(2);
    expect(socket.readyState).toBe(3);
  });
});
