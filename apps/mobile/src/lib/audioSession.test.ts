import { expect, it, vi } from "vite-plus/test";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "./audioSession";

const audio = vi.hoisted(() => ({
  setAudioModeAsync: vi.fn(),
  setIsAudioActiveAsync: vi.fn(),
  AudioModule: { setAudioSessionOwner: vi.fn() },
}));
vi.mock("expo-audio", () => audio);

it("waits for dictation to release its microphone before activating native duplex audio", async () => {
  const cancel = vi.fn();
  const recording = acquireAudioSession("recording", cancel);
  await activateAudioSession(recording);
  vi.clearAllMocks();
  const stop = vi.fn();
  const live = acquireAudioSession("live", undefined, stop);
  const activated = vi.fn();
  const activation = activateAudioSession(live).then(activated);
  expect(cancel).toHaveBeenCalledOnce();
  const playback = acquireAudioSession("playback");
  expect(await activateAudioSession(playback)).toBe(false);
  expect(activated).not.toHaveBeenCalled();
  expect(await activateAudioSession(acquireAudioSession("recording"))).toBe(false);
  await releaseAudioSession(recording);
  await activation;
  expect(activated).toHaveBeenCalledWith(true);
  expect(isAudioSessionOwner(live)).toBe(true);
  expect(audio.setAudioModeAsync.mock.calls).toEqual([[{ allowsRecording: false }]]);
  expect(audio.setIsAudioActiveAsync.mock.calls).toEqual([[false]]);
  vi.clearAllMocks();
  await releaseAudioSession(live);
  expect(stop).toHaveBeenCalledOnce();
  expect(audio.setAudioModeAsync).not.toHaveBeenCalled();
  expect(audio.setIsAudioActiveAsync).not.toHaveBeenCalled();
});

it("finishes native live teardown before configuring a successor acquired during release", async () => {
  const events: string[] = [];
  const cancel = vi.fn();
  const playback = acquireAudioSession("playback", cancel);
  const live = acquireAudioSession("live", undefined, async () => {
    await Promise.resolve();
    events.push("stopped");
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(await activateAudioSession(playback)).toBe(false);
  expect(await activateAudioSession(live)).toBe(true);
  const release = releaseAudioSession(live);
  const next = acquireAudioSession("recording");
  await activateAudioSession(next);
  events.push("recording");
  await release;
  expect(events).toEqual(["stopped", "recording"]);
  await releaseAudioSession(next);
});
