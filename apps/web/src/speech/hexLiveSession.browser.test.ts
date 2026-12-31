import {
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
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
  private heardMs = 0;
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
      this.heardMs += data.byteLength / 32;
      return this.reply({
        type: "hex-update",
        sessionId: "s",
        seq: 1,
        add: "",
        tentative: "",
        heldMs: this.heardMs,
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

type WorkletPort = {
  onmessage: ((event: { data: unknown }) => void) | undefined;
  readonly close: () => void;
  readonly postMessage: (message: string) => void;
};

/** A microphone whose sound the test feeds, and a computer that listens to it. */
function hexSpeech(tailAfterMs: number | null) {
  const stack = new DisposableStack();
  let port: WorkletPort | undefined;
  const tracks: Array<EventTarget & { readonly stop: () => void }> = [];
  const toWorklet: string[] = [];
  const sockets: HexSocket[] = [];
  stack.use(
    stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource = () => ({ connect: () => {}, disconnect: () => {} });
        resume = async () => {};
        close = async () => {};
      },
    ),
  );
  stack.use(
    stubGlobal(
      "AudioWorkletNode",
      class {
        private open = true;
        port: WorkletPort = {
          onmessage: undefined,
          close: () => void (this.open = false),
          postMessage: (message) => {
            toWorklet.push(message);
            if (message !== "stop" || tailAfterMs === null) return;
            setTimeout(() => {
              if (!this.open) return;
              this.port.onmessage?.({ data: new Float32Array(1_600) });
              this.port.onmessage?.({ data: "stopped" });
            }, tailAfterMs);
          },
        };
        constructor() {
          port = this.port;
        }
        connect() {}
        disconnect() {}
      },
    ),
  );
  stack.use(
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(async () => {
      const track = Object.assign(new EventTarget(), {
        stop: vi.fn(),
        readyState: "live",
        label: "Headset",
        getSettings: () => ({ deviceId: "headset" }),
      });
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    }),
  );
  stack.use(
    stubGlobal("fetch", async () =>
      Response.json({ ticket: "ticket", expiresAt: "2099-01-01T00:00:00.000Z" }),
    ),
  );
  stack.use(
    stubGlobal(
      "WebSocket",
      class extends HexSocket {
        constructor() {
          super();
          sockets.push(this);
        }
      },
    ),
  );
  chooseAudioDestination({ kind: "environment", environmentId });
  stack.defer(() => chooseAudioDestination(null));
  const grant = readAudioChoice();
  if (!grant || grant === "off") throw new Error("The grant was not saved.");
  return {
    grantId: grant.id,
    tracks,
    sockets,
    toWorklet,
    hears: (event: "reopen" | "dead" | "back") => port?.onmessage?.({ data: event }),
    speak: (seconds: number) => port?.onmessage?.({ data: new Float32Array(16_000 * seconds) }),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

it.each([
  { stall: "for a while", tailAfterMs: 3_000, text: "first last", sent: 1, phase: "idle" },
  { stall: "for good", tailAfterMs: null, text: "first", sent: 0, phase: "error" },
])(
  "sends dictation only with its end when the audio thread stalls $stall",
  async ({ tailAfterMs, text, sent, phase }) => {
    using speech = hexSpeech(tailAfterMs);

    let draft = "";
    let active = false;
    const correct = vi.fn(() => "skipped" as const);
    const submit = vi.fn();
    const session = new HexLiveSession({ prepared, grantId: speech.grantId });
    try {
      await session.start({
        ownerKey: "draft",
        isEditorLive: () => true,
        getEditorBridge: () => ({
          start: () => (active = true),
          isActive: () => active,
          update: ({ add }) => {
            draft += add;
          },
          composition: () => undefined,
          finish: () => ({
            committed: true,
            text: draft,
            ranges: [{ from: 0, to: draft.length, text: draft }],
            correctionId: 1,
          }),
          applyCorrection: () => true,
          undoCorrection: () => true,
          cancel: () => {},
          openPhrase: () => null,
          reheard: (words) => words,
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
    }
  },
);

it("goes on for as long as a speech step holds its text", async () => {
  using speech = hexSpeech(0);
  const session = new HexLiveSession({ prepared, grantId: speech.grantId });
  try {
    await session.start({
      ownerKey: "draft",
      isEditorLive: () => false,
      getEditorBridge: () => null,
      readDraftText: () => "",
      appendStoredTail: () => true,
    });
    using _timers = fakeTimers();
    for (let second = 0; second < 11 * 60; second += 10) {
      speech.speak(10);
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(session.state).toMatchObject({ phase: "recording" });
  } finally {
    session.dispose();
  }
});

it("tells a silent microphone from a lost connection, and goes on through both in another thread", async () => {
  using speech = hexSpeech(0);
  using add = vi.spyOn(toastManager, "add").mockReturnValue("silent");
  using close = vi.spyOn(toastManager, "close").mockImplementation(() => {});
  const session = new HexLiveSession({ prepared, grantId: speech.grantId });
  try {
    await session.start({
      ownerKey: "draft",
      isEditorLive: () => false,
      getEditorBridge: () => null,
      readDraftText: () => "",
      appendStoredTail: () => true,
    });
    speech.hears("reopen");
    await vi.waitFor(() => expect(speech.toWorklet).toContain("reopened"));
    expect(speech.tracks).toHaveLength(2);
    expect(speech.tracks[0]!.stop).toHaveBeenCalled();
    // A microphone that was let go of can still say that it ended.
    speech.tracks[0]!.dispatchEvent(new Event("ended"));
    expect(session.getSnapshot()).toMatchObject({
      state: { phase: "recording" },
      statusMessage: null,
    });

    session.leaveEditor(false);
    speech.hears("dead");
    await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
    expect(session.getSnapshot().statusMessage).toBeNull();

    await vi.waitFor(() => expect(speech.sockets).toHaveLength(1));
    speech.sockets[0]!.dispatchEvent(new Event("close"));
    await vi.waitFor(() => expect(session.getSnapshot().statusMessage).not.toBeNull());
    expect(close).not.toHaveBeenCalled();
    expect(session.state.phase).toBe("recording");

    speech.hears("back");
    expect(close).toHaveBeenCalledWith("silent");
    expect(session.getSnapshot().statusMessage).not.toBeNull();
  } finally {
    session.dispose();
  }
});
