import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, HEX_LIVE_PROTOCOL_VERSION } from "@t3tools/contracts";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";

import { createHexPcmRecorder, type HexPcmRecorderHandle } from "../../native/hexPcmRecorder";
import { HexLiveMobileSession, type HexLiveMobileTarget } from "./hexLiveMobileSession";
import { chooseDraftCorrection } from "./draftCorrectionPreference";
import { scheduleDraftCorrection } from "./scheduleDraftCorrection";
import { acceptDraftEdits } from "@t3tools/client-runtime/voice-input";
import {
  composerCorrectionUndo,
  registerComposerRangeReplacer,
  setComposerCorrectionUndo,
} from "./composerRangeReplace";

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
  return {
    getEnvironmentSpeechStreamUrl: vi.fn(),
    openHexLiveStream,
    correctEnvironmentDraft: vi.fn(() => ({})),
    replacementForRange: vi.fn(() => "fixed words"),
    acceptDraftEdits: vi.fn(() => []),
  };
});

class TestSocket extends EventTarget {
  readyState = 0;
  readonly frameSent = Promise.withResolvers<void>();
  readonly finishSent = Promise.withResolvers<void>();
  readonly binary: Uint8Array[] = [];

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string | Uint8Array) {
    if (data instanceof Uint8Array) {
      this.binary.push(new Uint8Array(data));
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

  return {
    session,
    target,
    setDraft: (text: string) => {
      draft = text;
    },
    recorder,
    releaseRecording,
    socketCreated: socketCreated.promise,
  };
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

it("rejects a delayed correction after the draft was manually edited", async () => {
  const correction = Promise.withResolvers<string>();
  requestStreamUrl.mockReturnValueOnce(correction.promise);
  chooseDraftCorrection(true);
  let draft = "spoken words";
  const pending = scheduleDraftCorrection({
    prepared: {
      environmentId: EnvironmentId.make("test-environment"),
      label: "Test environment",
      httpBaseUrl: "http://example.test",
      socketUrl: "ws://example.test",
      httpAuthorization: null,
      target: new PrimaryConnectionTarget({
        environmentId: EnvironmentId.make("test-environment"),
        label: "Test environment",
        httpBaseUrl: "http://example.test",
        wsBaseUrl: "ws://example.test",
      }),
    },
    canSend: () => true,
    ownerKey: "composer",
    text: "spoken words",
    spans: [{ start: 0, end: 12 }],
    readText: () => draft,
    commitText: (text) => {
      draft = text;
      return true;
    },
  });
  draft = "spoken words edited";
  correction.resolve("done");
  const state = await pending;
  chooseDraftCorrection(false);
  expect(state).toBe("cancelled");
  expect(draft).toBe("spoken words edited");
});

it("waits for a queued send to use the corrected draft exactly once", async () => {
  const correction = Promise.withResolvers<string>();
  requestStreamUrl
    .mockImplementationOnce(async () => "ws://example.test/voice")
    .mockImplementationOnce(() => correction.promise);
  chooseDraftCorrection(true);
  const { session, target, setDraft, socketCreated } = setup({
    readFrame: vi
      .fn<HexPcmRecorderHandle["readFrame"]>()
      .mockResolvedValueOnce(new Uint8Array([0, 0]))
      .mockResolvedValue(null),
  });
  let sentText: string | null = null;
  const submit = vi.fn(() => {
    sentText = target.readText();
  });
  const correcting = Promise.withResolvers<void>();
  const unsubscribe = session.subscribe(() => {
    if (session.getSnapshot().correctionState === "correcting") correcting.resolve();
  });
  let replacements = 0;
  registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
    const text = target.readText() ?? "";
    if (text.slice(start, end) !== expected) return { accepted: false, reason: "range" };
    replacements += 1;
    const value = `${text.slice(0, start)}${replacement}${text.slice(end)}`;
    if (replacements > 1) setDraft(value);
    return {
      accepted: true,
      value,
      eventCount: 1,
    };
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
    await socket.frameSent.promise;
    const stopped = session.stop();
    await socket.finishSent.promise;
    socket.receive({
      type: "hex-update",
      sessionId: "session",
      seq: 1,
      add: "",
      tentative: "spoken words",
      hexMs: 0,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    socket.receive({ type: "finished", text: "spoken words", add: "spoken words", seq: 2 });
    await correcting.promise;
    expect(session.queueSubmission(target.ownerKey, submit)).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    correction.resolve("corrected");
    await expect(stopped).resolves.toBe(true);
    expect(target.readText()).toBe("Draftfixed words");
    expect(sentText).toBe(target.readText());
    expect(submit).toHaveBeenCalledOnce();
    expect(session.getSnapshot()).toMatchObject({
      correctionState: "applied",
      correctionOwnerKey: "composer",
      correctionResetGeneration: 0,
      correctionPreview: {
        before: " spoken words",
        after: "fixed words",
        edits: [],
      },
    });
    const correctionId = session.getSnapshot().correctionPreview!.id;
    expect(correctionId).toMatch(/^correction-/);
    session.cancel("other-composer");
    expect(session.getSnapshot().correctionOwnerKey).toBe("composer");
    expect(composerCorrectionUndo()?.correctionId).toBe(correctionId);

    // Rejected native undo leaves draft, preview, and undo record intact.
    registerComposerRangeReplacer("composer", async () => ({ accepted: false, reason: "range" }));
    await expect(session.undoCorrection("composer", correctionId)).resolves.toBe(false);
    expect(target.readText()).toBe("Draftfixed words");
    expect(session.getSnapshot().correctionPreview?.id).toBe(correctionId);
    expect(composerCorrectionUndo()?.correctionId).toBe(correctionId);

    // Accepted native undo reverts draft and clears matching preview and undo record.
    registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
      const text = target.readText() ?? "";
      if (text.slice(start, end) !== expected) return { accepted: false, reason: "range" };
      const value = `${text.slice(0, start)}${replacement}${text.slice(end)}`;
      setDraft(value);
      return { accepted: true, value, eventCount: 1 };
    });
    await expect(session.undoCorrection("composer", correctionId)).resolves.toBe(true);
    expect(target.readText()).toBe("Draft spoken words");
    expect(session.getSnapshot().correctionState).toBeNull();
    expect(session.getSnapshot().correctionPreview).toBeUndefined();
    expect(composerCorrectionUndo()).toBeNull();

    // Suppress routine skipped state when correction produces no edits.
    vi.mocked(acceptDraftEdits).mockReturnValueOnce([]);
    const skippedState = await scheduleDraftCorrection({
      prepared: {
        environmentId: EnvironmentId.make("test-environment"),
        label: "Test environment",
        httpBaseUrl: "http://example.test",
        socketUrl: "ws://example.test",
        httpAuthorization: null,
        target: new PrimaryConnectionTarget({
          environmentId: EnvironmentId.make("test-environment"),
          label: "Test environment",
          httpBaseUrl: "http://example.test",
          wsBaseUrl: "ws://example.test",
        }),
      },
      canSend: () => true,
      ownerKey: "composer",
      text: "Draft spoken words",
      spans: [],
      readText: () => target.readText(),
      commitText: () => true,
    });
    expect(skippedState).toBe("skipped");
    expect(session.getSnapshot().correctionState).toBeNull();
  } finally {
    setComposerCorrectionUndo(null);
    unsubscribe();
    registerComposerRangeReplacer("composer", null);
    chooseDraftCorrection(false);
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps a failed correction editable and does not send it", async () => {
  const correction = Promise.withResolvers<string>();
  requestStreamUrl
    .mockImplementationOnce(async () => "ws://example.test/voice")
    .mockImplementationOnce(() => correction.promise);
  chooseDraftCorrection(true);
  const { session, target, socketCreated } = setup({
    readFrame: vi
      .fn<HexPcmRecorderHandle["readFrame"]>()
      .mockResolvedValueOnce(new Uint8Array([0, 0]))
      .mockResolvedValue(null),
  });
  const submit = vi.fn();
  const correcting = Promise.withResolvers<void>();
  const unsubscribe = session.subscribe(() => {
    if (session.getSnapshot().correctionState === "correcting") correcting.resolve();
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
    await socket.frameSent.promise;
    const stopped = session.stop();
    await socket.finishSent.promise;
    socket.receive({
      type: "hex-update",
      sessionId: "session",
      seq: 1,
      add: "",
      tentative: "spoken words",
      hexMs: 0,
      soonMs: 0,
      open: true,
      quietMs: 0,
    });
    socket.receive({ type: "finished", text: "spoken words", add: "spoken words", seq: 2 });
    await correcting.promise;
    expect(session.queueSubmission(target.ownerKey, submit)).toBe(true);
    correction.reject(new Error("offline"));
    await expect(stopped).resolves.toBe(true);
    expect(target.readText()).toBe("Draft spoken words");
    expect(submit).not.toHaveBeenCalled();
    expect(session.getSnapshot().correctionState).toBe("failed");
  } finally {
    unsubscribe();
    chooseDraftCorrection(false);
    session.dispose();
    vi.unstubAllGlobals();
  }
});
