import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HEX_LIVE_PROTOCOL_VERSION } from "@t3tools/contracts/speech";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";

import { createFloatingDictation } from "../../../../../packages/client-runtime/src/voice-input/floatingDictation";
import { createHexPcmRecorder, type HexPcmRecorderHandle } from "../../native/hexPcmRecorder";
import {
  HexLiveMobileSession,
  type HexLiveMobileRoute,
  type HexLiveMobileTarget,
} from "./hexLiveMobileSession";
import { chooseDraftCorrection } from "./draftCorrectionPreference";
import { scheduleDraftCorrection } from "./scheduleDraftCorrection";
import { acceptDraftEdits, replacementForRange } from "@t3tools/client-runtime/voice-input";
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
  requestStreamUrl: vi.fn(async (): Promise<unknown> => "ws://example.test/voice"),
}));
vi.mock("./voiceDestination", () => ({ runSpeech: requestStreamUrl }));
vi.mock("@t3tools/client-runtime/voice-input", async () => {
  const { openHexLiveStream } =
    await import("../../../../../packages/client-runtime/src/voice-input/hexStream");
  const { openRecoveringStream } =
    await import("../../../../../packages/client-runtime/src/voice-input/recoveringStream");
  const { SpokenPictures } =
    await import("../../../../../packages/client-runtime/src/voice-input/spokenPictures");
  const { isFloatingDictation } =
    await import("../../../../../packages/client-runtime/src/voice-input/floatingDictation");
  return {
    getEnvironmentSpeechStreamUrl: vi.fn(),
    openHexLiveStream,
    openRecoveringStream,
    SpokenPictures,
    isFloatingDictation,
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

function setup(
  recorderOverrides: Partial<HexPcmRecorderHandle> = {},
  route?: HexLiveMobileRoute,
  dependencies: Partial<ConstructorParameters<typeof HexLiveMobileSession>[0]> = {},
) {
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
    getRoute: () =>
      route ?? {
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
        atOnce: false,
        canSend: () => true,
      },
    requestPermission: async () => true,
    configureRecording: async () => releaseRecording,
    selectInput: () => null,
    publishAudioLevels: () => {},
    keepAwake: () => () => {},
    ...dependencies,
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

    // Appending text after the span still allows native range Undo to succeed.
    setDraft("Draftfixed words three");
    registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
      const text = target.readText() ?? "";
      if (text.slice(start, end) !== expected) return { accepted: false, reason: "range" };
      const value = `${text.slice(0, start)}${replacement}${text.slice(end)}`;
      setDraft(value);
      return { accepted: true, value, eventCount: 1 };
    });
    await expect(session.undoCorrection("composer", correctionId)).resolves.toBe(true);
    expect(target.readText()).toBe("Draft spoken words three");
    expect(session.getSnapshot().correctionState).toBeNull();
    expect(session.getSnapshot().correctionPreview).toBeUndefined();
    expect(composerCorrectionUndo()).toBeNull();

    // A rejected/stale undo leaves the draft untouched and dismisses the dead bar.
    await expect(session.undoCorrection("composer", correctionId)).resolves.toBe(false);
    expect(target.readText()).toBe("Draft spoken words three");
    expect(session.getSnapshot().correctionPreview).toBeUndefined();

    // Suppress routine skipped state when correction runs and produces no edits.
    const prepared = {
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
    };
    const skippedStates: string[] = [];
    vi.mocked(acceptDraftEdits).mockClear();
    vi.mocked(acceptDraftEdits).mockReturnValueOnce([]);
    vi.mocked(replacementForRange).mockReturnValueOnce(null);
    requestStreamUrl.mockResolvedValueOnce({ edits: [] });
    const skippedState = await scheduleDraftCorrection({
      prepared,
      canSend: () => true,
      ownerKey: "composer",
      text: "Draft spoken words",
      spans: [{ start: 6, end: 18 }],
      readText: () => "Draft spoken words",
      commitText: () => true,
      onState: (state) => {
        skippedStates.push(state);
      },
    });
    expect(skippedState).toBe("skipped");
    expect(vi.mocked(acceptDraftEdits)).toHaveBeenCalledOnce();
    expect(skippedStates).toEqual(["correcting", "skipped"]);
    expect(session.getSnapshot().correctionState).toBeNull();

    // Pasting an identical copy before the corrected span makes fixed-offset Undo ambiguous: reject safely.
    let undoDraft = "תבדוק עם זה עובד";
    registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
      if (undoDraft.slice(start, end) !== expected) return { accepted: false, reason: "range" };
      undoDraft = `${undoDraft.slice(0, start)}${replacement}${undoDraft.slice(end)}`;
      return { accepted: true, value: undoDraft, eventCount: 1 };
    });
    vi.mocked(replacementForRange).mockReturnValueOnce("תבדוק אם זה עובד");
    requestStreamUrl.mockResolvedValueOnce({ edits: [{ old: "עם", new: "אם" }] });
    await expect(
      scheduleDraftCorrection({
        prepared,
        canSend: () => true,
        ownerKey: "composer",
        text: undoDraft,
        spans: [{ start: 0, end: undoDraft.length }],
        readText: () => undoDraft,
        commitText: (next) => {
          undoDraft = next;
          return true;
        },
        commitUndoText: (next) => {
          undoDraft = next;
          return true;
        },
      }),
    ).resolves.toBe("applied");
    expect(undoDraft).toBe("תבדוק אם זה עובד");
    undoDraft = "תבדוק אם זה עובד תבדוק אם זה עובד";
    await expect(composerCorrectionUndo()!.run()).resolves.toBe(false);
    expect(undoDraft).toBe("תבדוק אם זה עובד תבדוק אם זה עובד");
    expect(composerCorrectionUndo()).toBeNull();

    // Typing while Undo awaits native replace must not be overwritten by a stale reverted.value.
    let raceDraft = "תבדוק עם זה עובד";
    const pendingNativeUndo = Promise.withResolvers<void>();
    let replaceCalls = 0;
    registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
      replaceCalls += 1;
      if (replaceCalls === 1) {
        if (raceDraft.slice(start, end) !== expected) return { accepted: false, reason: "range" };
        raceDraft = `${raceDraft.slice(0, start)}${replacement}${raceDraft.slice(end)}`;
        return { accepted: true, value: raceDraft, eventCount: 1 };
      }
      const snapshot = `${raceDraft.slice(0, start)}${replacement}${raceDraft.slice(end)}`;
      await pendingNativeUndo.promise;
      return { accepted: true, value: snapshot, eventCount: 2 };
    });
    vi.mocked(replacementForRange).mockReturnValueOnce("תבדוק אם זה עובד");
    requestStreamUrl.mockResolvedValueOnce({ edits: [{ old: "עם", new: "אם" }] });
    await expect(
      scheduleDraftCorrection({
        prepared,
        canSend: () => true,
        ownerKey: "composer",
        text: raceDraft,
        spans: [{ start: 0, end: raceDraft.length }],
        readText: () => raceDraft,
        commitText: (next) => {
          raceDraft = next;
          return true;
        },
        commitUndoText: (next) => {
          raceDraft = next;
          return true;
        },
      }),
    ).resolves.toBe("applied");
    const undoPromise = composerCorrectionUndo()!.run();
    raceDraft = "תבדוק אם זה עובד תוספת חדשה";
    pendingNativeUndo.resolve();
    await expect(undoPromise).resolves.toBe(false);
    expect(raceDraft).toBe("תבדוק אם זה עובד תוספת חדשה");

    // Failed commitUndoText must not report success.
    let failedCommitDraft = "תבדוק עם זה עובד";
    let failReplaceCalls = 0;
    registerComposerRangeReplacer("composer", async ({ start, end, expected, replacement }) => {
      failReplaceCalls += 1;
      if (failedCommitDraft.slice(start, end) !== expected) {
        return { accepted: false, reason: "range" };
      }
      if (failReplaceCalls === 1) {
        failedCommitDraft = `${failedCommitDraft.slice(0, start)}${replacement}${failedCommitDraft.slice(end)}`;
        return { accepted: true, value: failedCommitDraft, eventCount: 1 };
      }
      const next = `${failedCommitDraft.slice(0, start)}${replacement}${failedCommitDraft.slice(end)}`;
      return { accepted: true, value: next, eventCount: 2 };
    });
    vi.mocked(replacementForRange).mockReturnValueOnce("תבדוק אם זה עובד");
    requestStreamUrl.mockResolvedValueOnce({ edits: [{ old: "עם", new: "אם" }] });
    await expect(
      scheduleDraftCorrection({
        prepared,
        canSend: () => true,
        ownerKey: "composer",
        text: failedCommitDraft,
        spans: [{ start: 0, end: failedCommitDraft.length }],
        readText: () => failedCommitDraft,
        commitText: (next) => {
          failedCommitDraft = next;
          return true;
        },
        commitUndoText: () => false,
      }),
    ).resolves.toBe("applied");
    await expect(composerCorrectionUndo()!.run()).resolves.toBe(false);
    expect(failedCommitDraft).toBe("תבדוק אם זה עובד");
    expect(composerCorrectionUndo()).toBeNull();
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

it.each(["verified", "unverified", "left draft", "background", "left while sending"] as const)(
  "only sends a verified dictation while still in the original draft (%s)",
  async (scenario) => {
    const verifiedQuiet = scenario !== "unverified";
    let quiet: (() => void) | undefined;
    const onDraft = vi.fn();
    const sendAfterQuiet = vi.fn();
    const { session, target, setDraft } = setup(
      {},
      {
        prepared: null,
        atOnce: false,
        canSend: () => true,
        onDraft,
        open: (input) => {
          expect(input.stopOnQuiet).toBe(true);
          quiet = input.onQuietLimit;
          return {
            feedPcm16le: () => {},
            cancel: () => {},
            finish: async () => ({
              sessionId: "here",
              seq: 1,
              add: "hello",
              text: "hello",
              verifiedQuiet,
            }),
          };
        },
      },
    );
    try {
      setDraft("");
      const open = vi.fn();
      const submit = vi.fn();
      await session.start({ ...target, open, sendAfterQuiet });
      session.ownerBlurred("unrelated");
      if (scenario === "left draft") {
        session.ownerBlurred(target.ownerKey);
        session.openDraft();
        expect(open).toHaveBeenCalledOnce();
      }
      if (scenario === "background") session.appMovedToBackground(true);
      expect(session.getSnapshot().state.phase).toBe("recording");
      if (scenario === "left while sending") {
        expect(session.queueSubmission(target.ownerKey, submit)).toBe(true);
        session.ownerBlurred(target.ownerKey);
      } else {
        expect(quiet).toBeDefined();
        quiet?.();
      }
      await session.stop();
      expect(onDraft).toHaveBeenCalledWith("here", target.ownerKey, "hello");
      expect(submit).not.toHaveBeenCalled();
      expect(sendAfterQuiet).toHaveBeenCalledTimes(scenario === "verified" ? 1 : 0);
    } finally {
      session.dispose();
      vi.unstubAllGlobals();
    }
  },
);

it("keeps the words of a draft that takes them at once until the end, also when it fails", async () => {
  const dictate = async (
    end: (input: Parameters<NonNullable<HexLiveMobileRoute["open"]>>[0]) => Promise<never> | null,
  ) => {
    const { session, target } = setup(
      {},
      {
        prepared: null,
        atOnce: true,
        canSend: () => true,
        open: (input) => {
          input.onUpdate({ sessionId: "here", seq: 1, add: "first", tentative: "" });
          input.onUpdate({ sessionId: "here", seq: 2, add: "second", tentative: "open" });
          return {
            feedPcm16le: () => {},
            cancel: () => {},
            finish: () => {
              expect(target.readText()).toBe("Draft");
              return (
                end(input) ?? Promise.resolve({ sessionId: "here", seq: 3, add: "last", text: "" })
              );
            },
          };
        },
      },
    );
    await session.start(target);
    expect(session.getSnapshot().preview).toBe("first second open");
    expect(target.readText()).toBe("Draft");
    await session.stop();
    expect(session.getSnapshot().preview).toBeUndefined();
    session.dispose();
    return target.readText();
  };
  try {
    expect(await dictate(() => null)).toBe("Draft first second last");
    expect(await dictate(() => Promise.reject(new Error("gone")))).toBe("Draft first second open");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([true, false])(
  "previews the complete composing span and commits the final words once in an external editor (at once: %s)",
  async (atOnce) => {
    const longPhrase = "מילה ".repeat(45).trim();
    const { session } = setup(
      {},
      {
        prepared: null,
        atOnce,
        canSend: () => true,
        open: (input) => {
          input.onUpdate({ sessionId: "here", seq: 1, add: "first", tentative: "partial" });
          input.onUpdate({ sessionId: "here", seq: 2, add: "", tentative: longPhrase });
          return {
            feedPcm16le: () => {},
            cancel: () => {},
            finish: async () => ({ sessionId: "here", seq: 3, add: "last", text: "first last" }),
          };
        },
      },
    );
    const update = vi.fn();
    let started: Promise<void> | undefined;
    let stopped: Promise<boolean> | undefined;
    const bridge = createFloatingDictation({
      session: () => ({
        subscribe: session.subscribe,
        getSnapshot: session.getSnapshot,
        start: (target) => (started = session.start(target)),
        stop: () => {
          stopped = session.stop();
        },
        cancel: (key) => session.cancel(key),
      }),
      describe: (state) => state.phase,
      update,
    });
    try {
      bridge.receive("editor", "start");
      await started;
      expect(update).toHaveBeenCalledWith("editor", "draft", "first partial");
      expect(update).toHaveBeenCalledWith("editor", "draft", `first ${longPhrase}`);
      expect(update).not.toHaveBeenCalledWith("editor", "idle", expect.anything());
      bridge.receive("editor", "stop");
      await stopped;
      expect(update.mock.calls.filter(([, phase]) => phase === "idle")).toEqual([
        ["editor", "idle", "first last"],
      ]);
    } finally {
      bridge.dispose();
      session.dispose();
      vi.unstubAllGlobals();
    }
  },
);

function pictureTarget() {
  const inDraft = new Set<string>();
  const pictures: NonNullable<HexLiveMobileTarget["pictures"]> = {
    directory: () => "file:///pictures",
    room: () => 5,
    add: ({ picture, uri, sizeBytes }) => {
      inDraft.add(picture);
      return {
        attachment: {
          id: picture,
          type: "image",
          name: picture,
          mimeType: "image/jpeg",
          sizeBytes,
          fileUri: uri,
          previewUri: uri,
        },
        reference: `![${picture}](t3:${picture})`,
      };
    },
    has: ({ attachment }) => inDraft.has(attachment.id),
    remove: ({ attachment }) => inDraft.delete(attachment.id),
  };
  return { pictures, inDraft };
}

/** Live words from a computer or from the phone itself, in the hands of the test. */
function liveWords(
  finish: () => ReturnType<ReturnType<NonNullable<HexLiveMobileRoute["open"]>>["finish"]>,
) {
  const words = Promise.withResolvers<Parameters<NonNullable<HexLiveMobileRoute["open"]>>[0]>();
  const route: HexLiveMobileRoute = {
    prepared: null,
    atOnce: false,
    canSend: () => true,
    open: (input) => {
      words.resolve(input);
      return { feedPcm16le: () => {}, bufferedBytes: () => 0, cancel: () => {}, finish };
    },
  };
  return { route, words: words.promise };
}

it("keeps a picture when the user edits its phrase and stops before the words are final", async () => {
  const { route, words } = liveWords(async () => ({
    sessionId: "session",
    seq: 2,
    add: "these words",
    text: "these words",
  }));
  const { session, target, setDraft } = setup({}, route);
  const { pictures, inDraft } = pictureTarget();
  const take = (picture: string) =>
    session.addPicture({ picture, uri: "x", sizeBytes: 1, atMillis: 0, held: false });
  try {
    await session.start({ ...target, pictures });
    const { onUpdate } = await words;
    take("A");
    take("B");
    onUpdate({ sessionId: "session", seq: 1, add: "", tentative: "these words" });
    setDraft("Draft these own words");
    inDraft.delete("B");
    await session.stop();
    expect(target.readText()).toBe("Draft these own words ![A](t3:A)");
  } finally {
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps a picture between the words around it when those before it are heard again", async () => {
  const { route, words } = liveWords(async () => ({
    sessionId: "session",
    seq: 3,
    add: "after it",
    text: "",
  }));
  const { session, target } = setup({}, { ...route, atOnce: true });
  const { pictures } = pictureTarget();
  try {
    await session.start({ ...target, pictures });
    const { onUpdate } = await words;
    const reheard = [{ was: "words before", text: "many more words before" }];
    onUpdate({ sessionId: "session", seq: 1, add: "words before", tentative: "", reheard });
    expect(session.getSnapshot().preview).toBe("many more words before");
    session.addPicture({ picture: "A", uri: "x", sizeBytes: 1, atMillis: 0, held: false });
    onUpdate({ sessionId: "session", seq: 2, add: "", tentative: "" });
    await session.stop();
    expect(target.readText()).toBe("Draft many more words before ![A](t3:A) after it");
  } finally {
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps the recording while the end of a dictation did not reach the draft", async () => {
  const copies = { begin: vi.fn(() => "copy"), keep: vi.fn(), drop: vi.fn() };
  let sound: Uint8Array | null = new Uint8Array(32_000);
  const { route, words } = liveWords(() => Promise.reject(new Error("gone")));
  const heard = Promise.withResolvers<Uint8Array | null>();
  const { session, target, releaseRecording } = setup(
    {
      readFrame: async () => {
        const next = sound;
        sound = null;
        return next ?? heard.promise;
      },
      stop: async () => heard.resolve(null),
    },
    route,
    { copies },
  );
  try {
    await session.start(target);
    const { onUpdate } = await words;
    await vi.waitFor(() => expect(sound).toBeNull());
    onUpdate({ sessionId: "session", seq: 1, add: "first", tentative: "open", heldMs: 400 });
    await session.stop();
    expect(target.readText()).toBe("Draft first open");
    expect(copies.keep).toHaveBeenCalledWith("copy", 600);
    expect(copies.drop).not.toHaveBeenCalled();
    expect(releaseRecording).toHaveBeenCalledOnce();
  } finally {
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("gives the microphone to a voice call before the last words came", async () => {
  const last = Promise.withResolvers<never>();
  const finishing = Promise.withResolvers<void>();
  const { route } = liveWords(() => {
    finishing.resolve();
    return last.promise;
  });
  const { session, target, releaseRecording } = setup({}, route);
  try {
    await session.start(target);
    void session.stop();
    await finishing.promise;
    expect(releaseRecording).toHaveBeenCalledOnce();
  } finally {
    session.cancel();
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("keeps a picture where it was taken while the user edits the same phrase", async () => {
  const words = Promise.withResolvers<Parameters<NonNullable<HexLiveMobileRoute["open"]>>[0]>();
  const finished = Promise.withResolvers<{
    sessionId: string;
    seq: number;
    add: string;
    text: string;
  }>();
  const finishing = Promise.withResolvers<void>();
  const { session, target, setDraft } = setup(
    {},
    {
      prepared: null,
      atOnce: false,
      canSend: () => true,
      open: (input) => {
        words.resolve(input);
        return {
          feedPcm16le: () => {},
          cancel: () => {},
          finish: () => {
            finishing.resolve();
            return finished.promise;
          },
        };
      },
    },
  );
  const { pictures, inDraft } = pictureTarget();
  const take = (picture: string) =>
    session.addPicture({
      picture,
      uri: `file:///${picture}.jpg`,
      sizeBytes: 1,
      atMillis: 0,
      held: false,
    });
  try {
    await session.start({ ...target, pictures });
    const { onUpdate } = await words.promise;
    expect(take("A")).toBe(true);
    onUpdate({ sessionId: "session", seq: 1, add: "", tentative: "these words" });
    expect(target.readText()).toBe("Draft these words");
    // The phrase belongs to the user now, so its final words are dropped.
    setDraft("Draft these own words");
    onUpdate({ sessionId: "session", seq: 2, add: "these words", tentative: "" });
    const stopped = session.stop();
    await finishing.promise;
    expect(take("B")).toBe(true);
    finished.resolve({ sessionId: "session", seq: 3, add: "more", text: "these words more" });
    await expect(stopped).resolves.toBe(true);
    expect(target.readText()).toBe("Draft these own words more ![B](t3:B) ![A](t3:A)");
    expect([...inDraft]).toEqual(["A", "B"]);
    expect(take("C")).toBe(false);
  } finally {
    session.dispose();
    vi.unstubAllGlobals();
  }
});

it("opens a silent microphone again once, goes on with the same recording, and lets the person choose another", async () => {
  vi.useFakeTimers();
  const status = { canRecord: true, isRecording: true, durationMillis: 0, metering: -160 };
  const listening = Promise.withResolvers<Uint8Array | null>();
  const reopen = vi.fn(async () => {});
  const setInput = vi.fn(async () => {});
  const drop = vi.fn();
  const selectInput = vi.fn((): string | null => null);
  const stop = vi.fn(async () => {});
  const finish = vi.fn(async () => ({ sessionId: "here", seq: 1, add: "", text: "" }));
  const { session, target } = setup(
    { getStatus: () => status, readFrame: () => listening.promise, reopen, setInput, stop },
    {
      prepared: null,
      atOnce: false,
      canSend: () => true,
      open: () => ({ feedPcm16le: () => {}, cancel: () => {}, finish }),
    },
    { copies: { begin: () => "copy", keep: vi.fn(), drop }, selectInput },
  );
  const record = async (seconds: number) => {
    for (let ticks = 0; ticks < seconds * 10; ticks++) {
      status.durationMillis += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  const silent = () => session.getSnapshot().silentMicrophone === true;
  try {
    await session.start(target);
    await record(5);
    expect(reopen).toHaveBeenCalledOnce();
    expect(silent()).toBe(false);
    await record(5);
    expect(silent()).toBe(true);

    // The settings are over the composer now, with another microphone first.
    selectInput.mockReturnValue("usb");
    await session.reopenMicrophone();
    expect(setInput).toHaveBeenCalledExactlyOnceWith("usb");
    expect(reopen).toHaveBeenCalledTimes(2);
    expect(silent()).toBe(false);

    status.metering = -40;
    await record(1);
    status.metering = -160;
    session.setInBackground(true);
    await record(17);
    expect(silent()).toBe(true);
    expect(reopen).toHaveBeenCalledTimes(2);
    // A phone call has its own notice.
    Object.assign(status, { paused: true });
    await record(2);
    expect(session.getSnapshot()).toMatchObject({ paused: true, silentMicrophone: false });

    expect(session.getSnapshot().state.phase).toBe("recording");
    expect(stop).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
  } finally {
    listening.resolve(null);
    session.dispose();
    vi.useRealTimers();
  }
});
