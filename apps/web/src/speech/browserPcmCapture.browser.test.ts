import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import { requestMicrophone } from "./requestMicrophone";
import { toastManager } from "../components/ui/toast";
import { render, stubGlobal } from "../../test/render";

it("records from the chosen microphone, cancels an unanswered prompt, and stops a late stream", async () => {
  let grantPermission!: (media: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => {
    grantPermission = resolve;
  });
  using microphone = vi.spyOn(navigator.mediaDevices, "getUserMedia").mockReturnValue(permission);
  const capture = createBrowserPcmCapture(
    {
      getMicrophoneId: async () => "blue-yeti",
      onLevel: vi.fn(),
      onError: vi.fn(),
    },
    async () => ({ locale: "en", transcribe: async () => "" }),
  );
  const abort = new AbortController();
  await capture.transcriber.prepare({ signal: abort.signal });
  const rejected = vi.fn();
  const preparing = capture.recorder.prepareToRecordAsync(abort.signal).catch(rejected);
  await vi.waitFor(() =>
    expect(microphone).toHaveBeenCalledExactlyOnceWith({
      audio: { deviceId: { exact: "blue-yeti" } },
    }),
  );
  abort.abort();
  const stop = vi.fn();
  try {
    await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(abort.signal.reason));
  } finally {
    grantPermission({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await preparing;
  }
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
});

it("falls back to the system default when the saved microphone is gone, and reports other failures", async () => {
  const media = {} as MediaStream;
  using microphone = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockRejectedValueOnce(new DOMException("gone", "OverconstrainedError"))
    .mockResolvedValueOnce(media);
  await expect(requestMicrophone("blue-yeti")).resolves.toBe(media);
  expect(microphone).toHaveBeenLastCalledWith({ audio: true });

  const denied = new DOMException("denied", "NotAllowedError");
  microphone.mockRejectedValueOnce(denied);
  await expect(requestMicrophone("blue-yeti")).rejects.toBe(denied);
  expect(microphone).toHaveBeenCalledTimes(3);
});

async function recordingMicrophone() {
  const resources = new DisposableStack();
  const openTrack = () =>
    Object.assign(new EventTarget(), {
      stop: vi.fn(),
      readyState: "live",
      label: "Default - Headset",
      getSettings: () => ({ deviceId: "default" }),
    });
  const tracks = [openTrack(), openTrack(), openTrack()];
  let context: (EventTarget & { state: AudioContextState }) | undefined;
  type Port = {
    onmessage?: (event: { data: Float32Array | string }) => void;
    postMessage: (message: string) => void;
    close: () => void;
  };
  let port: Port | undefined;
  const toWorklet: string[] = [];
  resources.use(
    stubGlobal(
      "AudioContext",
      class extends EventTarget {
        state: AudioContextState = "suspended";
        audioWorklet = { addModule: async () => {} };
        constructor() {
          super();
          context = this;
        }
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        resume = async () => {
          this.state = "running";
          this.dispatchEvent(new Event("statechange"));
        };
        close = async () => {};
      },
    ),
  );
  resources.use(
    stubGlobal(
      "AudioWorkletNode",
      class {
        port: Port = {
          postMessage: (message) => {
            if (message === "stop")
              queueMicrotask(() => this.port.onmessage?.({ data: "stopped" }));
            toWorklet.push(message);
          },
          close() {},
        };
        constructor() {
          port = this.port;
        }
        connect() {}
        disconnect() {}
      },
    ),
  );
  let opened = 0;
  resources.use(
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockImplementation(async () => {
      const track = tracks[opened++]!;
      return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    }),
  );
  const onError = vi.fn();
  const capture = createBrowserPcmCapture(
    { getMicrophoneId: async () => "default", onLevel: vi.fn(), onError },
    async () => ({ locale: "en", transcribe: async () => "" }),
  );
  const abort = new AbortController();
  await capture.transcriber.prepare({ signal: abort.signal });
  await capture.recorder.prepareToRecordAsync(abort.signal);
  capture.recorder.record();
  resources.defer(() => capture.cancelRecording());
  return {
    track: tracks[0]!,
    tracks,
    openings: () => opened,
    toWorklet,
    hears: (event: "reopen" | "dead" | "back") => port!.onmessage?.({ data: event }),
    context: context!,
    onError,
    cancel: capture.cancelRecording,
    recorder: capture.recorder,
    speak: (samples: number) => port!.onmessage?.({ data: new Float32Array(samples) }),
    [Symbol.dispose]: () => resources.dispose(),
  };
}

it("opens a silent microphone again and keeps recording, then offers to try again", async () => {
  using add = vi.spyOn(toastManager, "add").mockReturnValue("silent");
  using update = vi.spyOn(toastManager, "update").mockReturnValue(undefined);
  using close = vi.spyOn(toastManager, "close").mockReturnValue(undefined);
  using _devices = vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue([
    { kind: "audioinput", deviceId: "default", label: "Default - Headset" },
    { kind: "audioinput", deviceId: "silent", label: "Headset" },
    { kind: "audioinput", deviceId: "other", label: "Webcam" },
  ] as MediaDeviceInfo[]);
  using microphone = await recordingMicrophone();
  microphone.speak(1_600);
  microphone.hears("reopen");
  expect(microphone.track.stop).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(microphone.toWorklet).toEqual(["start", "reopened"]));
  expect(microphone.openings()).toBe(2);
  expect(add).not.toHaveBeenCalled();

  microphone.hears("dead");
  await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
  const notice = add.mock.calls[0]![0];
  expect(notice.title).toBe("Your microphone sends no sound");
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
  const listed = update.mock.calls[0]![1] as { data: { expandableContent: ReactNode } };
  await using choices = await render(listed.data.expandableContent);
  await expect.element(choices.getByRole("button", { name: "Webcam" })).toBeVisible();
  expect(choices.getByRole("button", { name: "Headset" }).elements()).toHaveLength(0);

  // The saved order still names the old one, as before settings are loaded.
  await choices.getByRole("button", { name: "Webcam" }).click();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenLastCalledWith({
    audio: { deviceId: { exact: "other" } },
  });
  expect(close).toHaveBeenCalledWith("silent");
  await vi.waitFor(() => expect(microphone.toWorklet.slice(2)).toEqual(["switched"]));
  microphone.speak(800);
  expect(microphone.onError).not.toHaveBeenCalled();
  await microphone.recorder.stop();
  const saved = await fetch(microphone.recorder.uri!).then((response) => response.arrayBuffer());
  expect(saved.byteLength).toBe(2_400 * Float32Array.BYTES_PER_ELEMENT);
  expect(microphone.tracks[2]!.stop).toHaveBeenCalledOnce();
});

it("takes the notice away when sound returns or the recording ends, and reports a microphone that does not open", async () => {
  // A sound system that hangs never lists its microphones.
  using _hangs = vi
    .spyOn(navigator.mediaDevices, "enumerateDevices")
    .mockReturnValue(new Promise(() => {}));
  using add = vi.spyOn(toastManager, "add").mockReturnValue("silent");
  using close = vi.spyOn(toastManager, "close").mockReturnValue(undefined);
  using microphone = await recordingMicrophone();
  microphone.hears("dead");
  await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
  microphone.hears("back");
  expect(close).toHaveBeenCalledOnce();

  using microphones = vi
    .spyOn(navigator.mediaDevices, "getUserMedia")
    .mockRejectedValue(new DOMException("gone", "NotReadableError"));
  microphone.hears("reopen");
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2));
  expect(microphone.toWorklet).toEqual(["start", "not-reopened"]);
  expect(add.mock.lastCall![0].title).toBe("Your microphone sends no sound");
  microphones.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
  add.mock.lastCall![0].actionProps!.onClick!({} as never);
  await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(3));
  expect(add.mock.lastCall![0].title).toBe("The microphone is not allowed");
  expect(microphone.onError).not.toHaveBeenCalled();
  microphone.cancel();
  expect(close).toHaveBeenCalledTimes(3);
});

it("cancels a microphone that is still being opened when the recording stops", async () => {
  using microphone = await recordingMicrophone();
  microphone.speak(800);
  const late = Promise.withResolvers<MediaStream>();
  using _slow = vi.spyOn(navigator.mediaDevices, "getUserMedia").mockReturnValue(late.promise);
  using add = vi.spyOn(toastManager, "add").mockReturnValue("silent");
  microphone.hears("reopen");
  await vi.waitFor(() => expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled());
  await microphone.recorder.stop();
  const stop = vi.fn();
  late.resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(microphone.toWorklet).not.toContain("reopened");
  expect(add).not.toHaveBeenCalled();
});

it("reports a microphone that is unplugged", async () => {
  using ending = await recordingMicrophone();
  ending.track.dispatchEvent(new Event("ended"));
  expect(ending.onError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: "microphone-disconnected" }),
  );
});

it("reports a failure when the audio context stops running mid-recording", async () => {
  using microphone = await recordingMicrophone();
  microphone.context.state = "suspended";
  microphone.context.dispatchEvent(new Event("statechange"));
  await vi.waitFor(() => expect(microphone.onError).toHaveBeenCalled());
});

it("stays quiet when its own cleanup closes the audio context", async () => {
  using microphone = await recordingMicrophone();
  microphone.cancel();
  microphone.context.state = "closed";
  microphone.context.dispatchEvent(new Event("statechange"));
  expect(microphone.onError).not.toHaveBeenCalled();
});

it("closes a microphone that opened and could not be connected", async () => {
  using microphone = await recordingMicrophone();
  using add = vi.spyOn(toastManager, "add").mockReturnValue("silent");
  using _connect = vi
    .spyOn(AudioContext.prototype, "createMediaStreamSource")
    .mockImplementation(() => {
      throw new DOMException("closed", "InvalidStateError");
    });
  microphone.hears("reopen");
  await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
  expect(microphone.tracks[1]!.stop).toHaveBeenCalledOnce();
  expect(microphone.toWorklet.at(-1)).toBe("not-reopened");
});

it("does not open a microphone again once the recording is stopping", async () => {
  using microphone = await recordingMicrophone();
  const stopping = microphone.recorder.stop();
  microphone.hears("reopen");
  await stopping;
  expect(microphone.openings()).toBe(1);
});
