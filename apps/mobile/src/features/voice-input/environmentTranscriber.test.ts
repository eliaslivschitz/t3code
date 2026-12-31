import type { SpeechUpload } from "@t3tools/shared/speech";
import { expect, it, vi } from "vite-plus/test";
import { createEnvironmentTranscriber } from "./environmentTranscriber";

it("never uploads a recording whose grant changed while the phone decoded it", async () => {
  let grant = 1;
  const decoding = Promise.withResolvers<void>();
  const decoded = Promise.withResolvers<Uint8Array>();
  const upload = vi.fn(async () => "hello");
  const transcriber = createEnvironmentTranscriber({
    canSend: () => grant === 1,
    prepare: async () => "en",
    decode: () => {
      decoding.resolve();
      return decoded.promise;
    },
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const transcription = recording.transcribe("file:///draft.m4a", options);
  await decoding.promise;
  grant++;
  decoded.resolve(new Uint8Array([0, 128, 0, 64]));
  await expect(transcription).rejects.toMatchObject({ code: "cancelled" });
  expect(upload).not.toHaveBeenCalled();
});

it("uploads the decoded 16-bit samples only after the recording is finished", async () => {
  const upload = vi.fn(async (pcm: SpeechUpload) => {
    expect(pcm).toEqual({ s16le: new Uint8Array([0, 128, 0, 64]) });
    return "hello";
  });
  const ready = Promise.withResolvers<string>();
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: () => ready.promise,
    decode: async () => new Uint8Array([255, 0, 128, 0, 64, 255]).subarray(1, 5),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  const starting = recording.start?.("file:///draft.m4a", options);
  expect(upload).not.toHaveBeenCalled();
  ready.resolve("en");
  await starting;
  expect(recording.locale).toBe("en");
  expect(upload).not.toHaveBeenCalled();
  await expect(recording.transcribe("file:///draft.m4a", options)).resolves.toBe("hello");
});

it("uploads an odd-length M4A intact and rechecks the grant after reading it", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  let granted = true;
  const upload = vi.fn(async () => "hello");
  const decode = vi.fn();
  const readM4a = vi.fn(async () => bytes);
  const transcriber = createEnvironmentTranscriber({
    canSend: () => granted,
    prepare: async () => "en",
    readM4a,
    decode,
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await recording.transcribe("file:///voice.m4a", options);
  expect(upload).toHaveBeenCalledWith({ m4a: bytes }, options.signal);
  readM4a.mockImplementationOnce(async () => {
    granted = false;
    return bytes;
  });
  await expect(recording.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
    code: "cancelled",
  });
  expect(upload).toHaveBeenCalledTimes(1);
  expect(decode).not.toHaveBeenCalled();
});

it("cuts a recording in the quiet next to a picture and never asks for words in silence", async () => {
  const sound = new Int16Array(16_000 * 6);
  // One voice from 1 s to 2.2 s, another from 2.4 s to 4 s, then silence.
  sound.fill(3_000, 16_000, 35_200);
  sound.fill(5_000, 38_400, 64_000);
  const upload = vi.fn(async (pcm: SpeechUpload) => {
    const samples = new Int16Array("s16le" in pcm ? pcm.s16le.slice().buffer : []);
    return [3_000, 5_000].filter((level) => samples.includes(level)).join("+");
  });
  const transcriber = createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => "en",
    decode: async () => new Uint8Array(sound.buffer),
    upload,
  });
  const options = { signal: new AbortController().signal };
  const recording = await transcriber.prepare(options);
  await expect(
    recording.transcribeParts?.("file:///draft.m4a", {
      ...options,
      cutsMillis: [2_000, 5_000, Infinity],
    }),
  ).resolves.toEqual(["3000", "5000", "", ""]);
  expect(upload).toHaveBeenCalledTimes(2);
});
