import { decodeFile } from "../audio.ts";
import { SR } from "../types.ts";

const SECONDS = 60;
const LIMIT = SECONDS * SR;

/** Only use whole-buffer decoding for a known size of uncompressed audio.
 * Metadata duration alone is unreliable for compressed files and containers. */
export function pcmPrefix(header: DataView, fileBytes: number) {
  if (
    header.byteLength < 44 ||
    header.getUint32(0) !== 0x52494646 ||
    header.getUint32(8) !== 0x57415645 ||
    header.getUint32(12) !== 0x666d7420 ||
    header.getUint32(16, true) !== 16 ||
    header.getUint16(20, true) !== 1 ||
    header.getUint16(34, true) !== 16 ||
    header.getUint32(36) !== 0x64617461
  )
    return;
  const channels = header.getUint16(22, true);
  const rate = header.getUint32(24, true);
  const bytes = header.getUint32(40, true);
  if (
    (channels !== 1 && channels !== 2) ||
    rate < 8000 ||
    rate > 48000 ||
    !bytes ||
    bytes + 44 !== fileBytes ||
    header.getUint32(4, true) + 8 !== fileBytes ||
    bytes % (channels * 2) ||
    header.getUint16(32, true) !== channels * 2 ||
    header.getUint32(28, true) !== rate * channels * 2
  )
    return;
  return Math.min(bytes, SECONDS * rate * channels * 2);
}

// Exactly one minute of mono samples at most. Nothing is written to the audio output.
const TAP = `registerProcessor("file-trial", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.audio = new Float32Array(${LIMIT});
    this.n = 0;
    this.port.onmessage = () => this.finish();
  }
  finish() {
    if (!this.audio) return;
    const part = this.audio.subarray(0, this.n);
    this.port.postMessage(part, [part.buffer]);
    this.audio = null;
  }
  process(inputs) {
    const x = inputs[0][0];
    if (!this.audio) return false;
    if (!x) return true;
    const n = Math.min(x.length, this.audio.length - this.n);
    this.audio.set(x.subarray(0, n), this.n);
    this.n += n;
    if (this.n === this.audio.length) this.finish();
    return !!this.audio;
  }
});`;

/** Read only the first minute. Long recordings stay in the browser's streaming media decoder. */
export async function trialAudio(
  file: File,
  signal: AbortSignal,
  progress: (seconds: number) => void,
) {
  const header = new DataView(await file.slice(0, 44).arrayBuffer());
  signal.throwIfAborted();
  const bytes = pcmPrefix(header, file.size);
  if (bytes !== undefined) {
    const wav = await file.slice(0, 44 + bytes).arrayBuffer();
    signal.throwIfAborted();
    const view = new DataView(wav);
    view.setUint32(4, bytes + 36, true);
    view.setUint32(40, bytes, true);
    const samples = await decodeFile(wav);
    signal.throwIfAborted();
    return samples.subarray(0, LIMIT);
  }
  if (!globalThis.AudioWorkletNode) throw new Error("במכשיר הזה צריך קובץ WAV רגיל של 16 ביט.");
  const context = new AudioContext({ sampleRate: SR, latencyHint: "playback" });
  const media = new Audio();
  const url = URL.createObjectURL(file);
  const module = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
  const result = Promise.withResolvers<Float32Array>();
  const abort = () => result.reject(signal.reason);
  const timeout = setTimeout(
    () => result.reject(new Error("קריאת הקובץ נעצרה. אפשר לנסות קובץ WAV.")),
    90000,
  );
  signal.addEventListener("abort", abort, { once: true });
  let tap: AudioWorkletNode | undefined;
  let source: MediaElementAudioSourceNode | undefined;
  let closed = false;
  const begin = async () => {
    await Promise.all([context.resume(), context.audioWorklet.addModule(module)]);
    if (closed) return;
    source = context.createMediaElementSource(media);
    tap = new AudioWorkletNode(context, "file-trial", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    tap.onprocessorerror = () => result.reject(new Error("קריאת השמע נכשלה."));
    tap.port.onmessage = ({ data }: MessageEvent<Float32Array>) => result.resolve(data);
    media.onerror = () =>
      result.reject(new Error("לא ניתן לקרוא את השמע בקובץ הזה. נסו WAV או MP3."));
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- An AudioWorklet MessagePort has no origin argument.
    media.onended = () => tap?.port.postMessage("end");
    media.ontimeupdate = () => progress(Math.min(SECONDS, media.currentTime));
    media.src = url;
    source.connect(tap).connect(context.destination);
    await media.play();
  };
  try {
    void begin().catch(result.reject);
    const audio = await result.promise;
    if (!audio.some((v) => v !== 0)) throw new Error("לא זוהה שמע בקובץ. בדקו שיש פס קול.");
    return audio;
  } finally {
    closed = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    media.onended = media.onerror = media.ontimeupdate = null;
    media.pause();
    media.removeAttribute("src");
    media.load();
    source?.disconnect();
    tap?.disconnect();
    tap?.port.close();
    URL.revokeObjectURL(url);
    URL.revokeObjectURL(module);
    void context.close().catch(() => undefined);
  }
}
