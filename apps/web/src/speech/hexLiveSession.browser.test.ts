import {
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../test/render";
import { HexLiveSession } from "./hexLiveSession";
import { chooseAudioDestination, readAudioChoice } from "./voiceConsent";

const environmentId = EnvironmentId.make("hex");
const target = new PrimaryConnectionTarget({
  environmentId,
  label: "Hex",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const prepared: PreparedConnection = {
  environmentId,
  label: target.label,
  httpBaseUrl: target.httpBaseUrl,
  socketUrl: target.wsBaseUrl,
  httpAuthorization: null,
  target,
};

/** Hears whatever arrives and answers with "last" only when the end of the speech did. */
class HexSocket extends EventTarget {
  readyState = 1;
  private heard = 0;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  private reply(event: object) {
    queueMicrotask(() =>
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })),
    );
  }
  send(data: string | Uint8Array) {
    const times = { hexMs: 0, soonMs: 0, open: true, quietMs: 0 };
    if (typeof data !== "string") {
      this.heard += 1;
      return this.reply({
        type: "hex-update",
        sessionId: "s",
        seq: 1,
        add: "",
        tentative: "",
        ...times,
      });
    }
    const { type } = JSON.parse(data) as { type: string };
    if (type === "start")
      this.reply({
        type: "ready",
        mode: "hex-live",
        protocolVersion: 1,
        format: "pcm16le",
        sessionId: "s",
      });
    if (type === "finish")
      this.reply({ type: "finished", text: this.heard ? "first last" : "first" });
  }
  close() {
    this.readyState = 3;
  }
}

it.each([
  { stall: "for a while", tailAfterMs: 3_000, text: "first last", sent: 1, phase: "idle" },
  { stall: "for good", tailAfterMs: null, text: "first", sent: 0, phase: "error" },
])(
  "sends dictation only with its end when the audio thread stalls $stall",
  async ({ tailAfterMs, text, sent, phase }) => {
    using _context = stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource = () => ({ connect: () => {} });
        resume = async () => {};
        close = async () => {};
      },
    );
    using _worklet = stubGlobal(
      "AudioWorkletNode",
      class {
        private open = true;
        port = {
          onmessage: undefined as ((event: { data: unknown }) => void) | undefined,
          close: () => void (this.open = false),
          postMessage: (message: string) => {
            if (message !== "stop" || tailAfterMs === null) return;
            setTimeout(() => {
              if (!this.open) return;
              this.port.onmessage?.({ data: new Float32Array(1_600) });
              this.port.onmessage?.({ data: "stopped" });
            }, tailAfterMs);
          },
        };
        connect() {}
        disconnect() {}
      },
    );
    using _microphone = vi
      .spyOn(navigator.mediaDevices, "getUserMedia")
      .mockResolvedValue({ getTracks: () => [] } as unknown as MediaStream);
    using _fetch = stubGlobal("fetch", async () =>
      Response.json({ ticket: "ticket", expiresAt: "2099-01-01T00:00:00.000Z" }),
    );
    using _socket = stubGlobal("WebSocket", HexSocket);
    chooseAudioDestination({ kind: "environment", environmentId });
    const grant = readAudioChoice();
    if (!grant || grant === "off") throw new Error("The grant was not saved.");

    let draft = "";
    let active = false;
    const correct = vi.fn(() => "skipped" as const);
    const submit = vi.fn();
    const session = new HexLiveSession({ prepared, grantId: grant.id });
    try {
      await session.start({
        ownerKey: "draft",
        isEditorLive: () => true,
        getEditorBridge: () => ({
          start: () => (active = true),
          isActive: () => active,
          update: ({ add }) => {
            draft += add;
            return "applied";
          },
          finish: () => ({
            committed: true,
            text: draft,
            ranges: [{ from: 0, to: draft.length, text: draft }],
            correctionId: 1,
          }),
          applyCorrection: () => true,
          undoCorrection: () => true,
          cancel: () => {},
        }),
        readDraftText: () => draft,
        appendStoredTail: () => false,
        correctCommittedSpan: correct,
      });
      expect(session.state).toMatchObject({ phase: "recording" });
      using _timers = fakeTimers();
      session.queueSubmission("draft", submit);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(draft).toBe(text);
      expect(session.state.phase).toBe(phase);
      expect(submit).toHaveBeenCalledTimes(sent);
      expect(correct).toHaveBeenCalledTimes(sent);
    } finally {
      session.dispose();
      chooseAudioDestination(null);
    }
  },
);
