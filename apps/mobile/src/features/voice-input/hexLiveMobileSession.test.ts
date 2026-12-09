import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, HEX_LIVE_PROTOCOL_VERSION } from "@t3tools/contracts";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";

import { createHexPcmRecorder, type HexPcmRecorderHandle } from "../../native/hexPcmRecorder";
import { HexLiveMobileSession, type HexLiveMobileTarget } from "./hexLiveMobileSession";

vi.mock("expo", () => ({
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));
vi.mock("../../native/hexPcmRecorder", () => ({ createHexPcmRecorder: vi.fn() }));
const { requestStreamUrl } = vi.hoisted(() => ({
  requestStreamUrl: vi.fn(async () => "ws://example.test/voice"),
}));
vi.mock("./voiceDestination", () => ({ runSpeech: requestStreamUrl }));
vi.mock("@t3tools/client-runtime/voice-input", async () => {
  const { openHexLiveStream } =
    await import("../../../../../packages/client-runtime/src/voice-input/hexStream");
  return { getEnvironmentSpeechStreamUrl: vi.fn(), openHexLiveStream };
});

class TestSocket extends EventTarget {
  readyState = 0;
  readonly frameSent = Promise.withResolvers<void>();
  readonly finishSent = Promise.withResolvers<void>();

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string | Uint8Array) {
    if (data instanceof Uint8Array) {
      this.frameSent.resolve();
    } else if (JSON.parse(data).type === "finish") {
      this.finishSent.resolve();
    }
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

function setup(recorderOverrides: Partial<HexPcmRecorderHandle> = {}) {
  const socketCreated = Promise.withResolvers<TestSocket>();
  vi.stubGlobal(
    "WebSocket",
    class extends TestSocket {
      constructor() {
        super();
        socketCreated.resolve(this);
      }
    },
  );

  const recorder = {
    prepareToRecordAsync: async () => {},
    start: vi.fn(),
    readFrame: async () => null,
    stop: async () => {},
    cancel: async () => {},
    getStatus: () => ({ canRecord: true, isRecording: true, durationMillis: 0, metering: -160 }),
    getAvailableInputs: () => [],
    setInput: async () => {},
    cancelInputSelection: () => {},
    release: vi.fn(),
    ...recorderOverrides,
  };
  vi.mocked(createHexPcmRecorder).mockReturnValue(recorder);
  const releaseRecording = vi.fn(async () => {});
  const environmentId = EnvironmentId.make("test-environment");
  const httpBaseUrl = "http://example.test";
  const session = new HexLiveMobileSession({
    getRoute: () => ({
      prepared: {
        environmentId,
        label: "Test environment",
        httpBaseUrl,
        socketUrl: "ws://example.test",
        httpAuthorization: null,
        target: new PrimaryConnectionTarget({
          environmentId,
          label: "Test environment",
          httpBaseUrl,
          wsBaseUrl: "ws://example.test",
        }),
      },
      canSend: () => true,
    }),
    requestPermission: async () => true,
    configureRecording: async () => releaseRecording,
    selectInput: () => null,
    publishAudioLevels: () => {},
    keepAwake: () => () => {},
  });
  let draft = "Draft";
  let selection = { start: 5, end: 5 };
  const target: HexLiveMobileTarget = {
    ownerKey: "composer",
    readText: () => draft,
    readSelection: () => selection,
    readResetGeneration: () => 0,
    commitDraft: (text, nextSelection) => {
      draft = text;
      selection = nextSelection;
    },
  };

  return { session, target, recorder, releaseRecording, socketCreated: socketCreated.promise };
}

it("starts recording and can cancel before Hex acknowledges the stream", async () => {
  vi.useFakeTimers();
  const { session, target, socketCreated, recorder, releaseRecording } = setup();
  try {
    await session.start(target);
    expect(session.getSnapshot().state.phase).toBe("recording");
    expect(recorder.start).toHaveBeenCalledOnce();
    const socket = await socketCreated;
    socket.open();
    session.cancel();

    await vi.runAllTimersAsync();
    expect(session.getSnapshot().state.phase).toBe("idle");
    expect(socket.readyState).toBe(3);
    expect(recorder.release).toHaveBeenCalledOnce();
    expect(releaseRecording).toHaveBeenCalledOnce();
  } finally {
    session.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("records and accepts Finish while the stream ticket is pending", async () => {
  const ticket = Promise.withResolvers<string>();
  requestStreamUrl.mockReturnValueOnce(ticket.promise);
  const { session, target, socketCreated } = setup({
    readFrame: vi
      .fn<HexPcmRecorderHandle["readFrame"]>()
      .mockResolvedValueOnce(new Uint8Array([1, 0]))
      .mockResolvedValue(null),
  });
  try {
    await session.start(target);
    expect(session.getSnapshot().state.phase).toBe("recording");
    const stopped = session.stop();
    ticket.resolve("ws://example.test/voice");
    const socket = await socketCreated;
    socket.open();
    socket.receive({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
      sessionId: "session",
    });
    await socket.frameSent.promise;
    await socket.finishSent.promise;
    socket.receive({
      type: "hex-update",
      sessionId: "session",
      seq: 1,
      add: "",
      tentative: "last",
      hexMs: 0,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    socket.receive({ type: "finished", text: "last word", add: "last word", seq: 2 });
    await expect(stopped).resolves.toBe(true);
    expect(target.readText()).toContain("last word");
  } finally {
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("settles a queued send only after cleaning up a disconnect during the Hex final drain", async () => {
  vi.useFakeTimers();
  const cancelRecorder = Promise.withResolvers<void>();
  const { session, target, socketCreated, recorder, releaseRecording } = setup({
    cancel: () => cancelRecorder.promise,
    readFrame: vi
      .fn<HexPcmRecorderHandle["readFrame"]>()
      .mockResolvedValueOnce(new Uint8Array([0, 0]))
      .mockResolvedValue(null),
  });
  try {
    const started = session.start(target);
    const socket = await socketCreated;
    socket.open();
    socket.receive({
      type: "ready",
      mode: "hex-live",
      protocolVersion: HEX_LIVE_PROTOCOL_VERSION,
      format: "pcm16le",
      sessionId: "session",
    });
    await started;
    expect(session.getSnapshot().state.phase).toBe("recording");
    await socket.frameSent.promise;
    socket.receive({
      type: "hex-update",
      sessionId: "session",
      seq: 1,
      add: "received words",
      tentative: "",
      hexMs: 0,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    const draftBeforeDisconnect = target.readText();
    expect(draftBeforeDisconnect).toContain("received words");

    const submit = vi.fn();
    expect(session.queueSubmission(target.ownerKey, submit)).toBe(true);
    const settled = vi.fn();
    const stopped = session.stop();
    void stopped.then(settled);
    await socket.finishSent.promise;
    socket.close();
    await vi.runAllTimersAsync();
    expect(settled).not.toHaveBeenCalled();
    cancelRecorder.resolve();

    await expect(stopped).resolves.toBe(false);
    expect(session.getSnapshot().state.phase).toBe("error");
    expect(session.isActive).toBe(false);
    expect(recorder.release).toHaveBeenCalledOnce();
    expect(releaseRecording).toHaveBeenCalledOnce();
    expect(target.readText()).toBe(draftBeforeDisconnect);
    expect(submit).not.toHaveBeenCalled();
  } finally {
    cancelRecorder.resolve();
    session.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
