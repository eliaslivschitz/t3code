import { describe, expect, it, vi } from "vite-plus/test";
import { HEX_LIVE_PROTOCOL_VERSION } from "@t3tools/contracts/speech";
import { openHexLiveStream, type HexLiveUpdate } from "./hexStream.ts";

class FakeWebSocket {
  readyState = 0;
  readonly sent: Array<string | Uint8Array> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  emit(type: string, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  open() {
    this.readyState = 1;
    this.emit("open");
  }

  serverMessage(payload: unknown) {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  send(data: string | Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }
}

describe("openHexLiveStream", () => {
  it("never sends trial audio if the server would use the saved graph", () => {
    const ws = new FakeWebSocket();
    const onError = vi.fn();
    const steps = { nodes: [], wires: [] };
    const stream = openHexLiveStream({
      url: "ws://127.0.0.1:9999/ws/voice",
      trial: { steps, onActivity: vi.fn(), onCards: vi.fn() },
      signal: new AbortController().signal,
      canSend: () => true,
      onUpdate: vi.fn(),
      onError,
      createSocket: () => ws as unknown as WebSocket,
    });
    ws.open();
    stream.feedPcm16le(new Uint8Array(3200));
    expect(JSON.parse(String(ws.sent[0])).trial).toEqual(steps);
    ws.serverMessage({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(ws.sent).toHaveLength(1);
  });

  it("negotiates hex-live protocol v1 + pcm16le, streams audio with 1 in-flight step, and drains on finish", async () => {
    const ws = new FakeWebSocket();
    const updates: HexLiveUpdate[] = [];
    const onError = vi.fn();
    const onReady = vi.fn();
    const controller = new AbortController();

    const stream = openHexLiveStream({
      url: "ws://127.0.0.1:9999/ws/voice",
      clientKey: "test-client",
      signal: controller.signal,
      canSend: () => true,
      onReady,
      onUpdate: (u) => updates.push(u),
      onError,
      stepMs: 5,
      createSocket: () => ws as unknown as WebSocket,
    });

    ws.open();
    expect(JSON.parse(String(ws.sent[0]))).toEqual({
      type: "start",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      clientKey: "test-client",
      rehears: true,
    });

    // Feed 100ms of Float32 audio (1600 samples -> 3200 PCM16 bytes)
    stream.feedFloat32(new Float32Array(1600).fill(0.25));
    expect(ws.sent).toHaveLength(1);

    ws.serverMessage({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
      maxFrameBytes: 512_000,
      maxUnackedFrames: 1,
      maxRecordingSeconds: null,
      sessionId: "sess-1",
    });
    expect(onReady).toHaveBeenCalledWith("sess-1");

    expect(ws.sent.length).toBe(2);
    expect(ws.sent[1]).toBeInstanceOf(Uint8Array);
    expect((ws.sent[1] as Uint8Array).byteLength).toBe(3200);

    // Feed more while first frame is still in flight -> must NOT send a 2nd frame concurrently!
    stream.feedFloat32(new Float32Array(1600).fill(0.25));
    expect(ws.sent.length).toBe(2);

    // Server replies to step 1
    ws.serverMessage({
      type: "hex-update",
      sessionId: "sess-1",
      seq: 1,
      add: "",
      tentative: "שלום",
      hexMs: 10,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.tentative).toBe("שלום");

    // Call finish() -> flushes remaining buffered PCM16 frame first, then sends {"type":"finish"}
    const finishPromise = stream.finish();
    expect(ws.sent.length).toBe(4);
    expect(JSON.parse(String(ws.sent[3]))).toEqual({ type: "finish" });
    expect(ws.sent[2]).toBeInstanceOf(Uint8Array);

    ws.serverMessage({
      type: "hex-update",
      sessionId: "sess-1",
      seq: 2,
      add: "",
      tentative: "שלום עולם",
      hexMs: 10,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    expect(JSON.parse(String(ws.sent[3]))).toEqual({ type: "finish" });

    ws.serverMessage({
      type: "finished",
      sessionId: "sess-1",
      seq: 3,
      add: "שלום עולם",
      text: "שלום עולם",
    });

    const final = await finishPromise;
    expect(final).toEqual({
      sessionId: "sess-1",
      seq: 3,
      add: "שלום עולם",
      text: "שלום עולם",
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it("rejects servers that do not confirm hex-live mode + pcm16le in ready", () => {
    const ws = new FakeWebSocket();
    const onError = vi.fn();
    openHexLiveStream({
      url: "ws://127.0.0.1:9999/ws/voice",
      signal: new AbortController().signal,
      canSend: () => true,
      onUpdate: () => {},
      onError,
      createSocket: () => ws as unknown as WebSocket,
    });

    ws.open();
    ws.serverMessage({ type: "ready" });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]?.message).toContain("Hex live dictation");
  });

  it("triggers onQuietLimit when server reports >= 90s quiet", () => {
    const ws = new FakeWebSocket();
    const onQuietLimit = vi.fn();
    const stream = openHexLiveStream({
      url: "ws://127.0.0.1:9999/ws/voice",
      signal: new AbortController().signal,
      canSend: () => true,
      onUpdate: () => {},
      onQuietLimit,
      onError: () => {},
      createSocket: () => ws as unknown as WebSocket,
    });

    ws.open();
    ws.serverMessage({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
      sessionId: "sess-q",
    });
    stream.feedFloat32(new Float32Array(1600));
    ws.serverMessage({
      type: "hex-update",
      sessionId: "sess-q",
      seq: 1,
      add: "",
      tentative: "",
      hexMs: 0,
      soonMs: 0,
      open: false,
      quietMs: 90_000,
    });
    expect(onQuietLimit).toHaveBeenCalledTimes(1);
  });

  it("streams raw PCM16LE slices cleanly via feedPcm16le", () => {
    const ws = new FakeWebSocket();
    const onError = vi.fn();
    const stream = openHexLiveStream({
      url: "ws://127.0.0.1:9999/ws/voice",
      signal: new AbortController().signal,
      canSend: () => true,
      onUpdate: () => {},
      onError,
      createSocket: () => ws as unknown as WebSocket,
    });

    ws.open();
    ws.serverMessage({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
      sessionId: "sess-pcm",
    });

    // Pass a sliced view inside a larger backing ArrayBuffer (plus odd trailing byte trimmed)
    const backing = new Uint8Array([99, 99, 1, 2, 3, 4, 5, 99]);
    const subview = backing.subarray(2, 7); // [1, 2, 3, 4, 5] -> trimmed to [1, 2, 3, 4]
    stream.feedPcm16le(subview);
    expect(ws.sent.length).toBe(2);
    const frame = ws.sent[1] as Uint8Array;
    expect(frame).toBeInstanceOf(Uint8Array);
    expect(Array.from(frame)).toEqual([1, 2, 3, 4]);
    expect(frame.byteOffset).toBe(0);
    expect(frame.buffer.byteLength).toBe(4);
    expect(onError).not.toHaveBeenCalled();
  });
});
