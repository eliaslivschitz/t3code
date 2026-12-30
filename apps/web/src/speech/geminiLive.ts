import {
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  createGeminiLiveProtocolSession,
  liveCaptureRate,
  type GeminiLiveAudioFrame,
  type GeminiLiveProtocolSession,
  type LiveCallFailure,
  type LiveCallOptions,
} from "@t3tools/client-runtime/voice-input";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import workletUrl from "./pcmWorklet.ts?worker&url";
import { requestMicrophone } from "./requestMicrophone";

/** Short, so the provider hears the caller stop as soon as it can. */
const CHUNK_SECONDS = 0.04;
/** A microphone that dies sooner than this after opening is not opened again. */
const STEADY_MICROPHONE_MS = 2_000;

/** Runs one call on this computer's microphone and speaker until `signal` aborts. */
export async function openGeminiLive(
  options: LiveCallOptions,
  signal: AbortSignal,
  onClose: (failure: LiveCallFailure | "microphone-lost" | null) => void,
): Promise<GeminiLiveProtocolSession["sendVideoJpegBase64"]> {
  const output = new AudioContext();
  const playing = new Set<AudioBufferSourceNode>();
  const cueSources = new Set<AudioBufferSourceNode>();
  let microphone: MediaStream | undefined;
  let stopped = false;
  let nextTime = 0;

  const stopPlayback = () => {
    for (const source of playing) source.stop();
    playing.clear();
    cueSources.clear();
    nextTime = 0;
  };
  const stopCue = () => {
    for (const source of cueSources) {
      try {
        source.stop();
      } catch {
        // The chime can already have ended.
      }
      playing.delete(source);
    }
    cueSources.clear();
    if (playing.size === 0) nextTime = output.currentTime;
  };
  const play = (frame: GeminiLiveAudioFrame) => {
    if (stopped || frame.pcm16.length === 0) return;
    if (frame.cue) {
      if (cueSources.size === 0 && nextTime > output.currentTime + 0.02) return;
    } else if (cueSources.size > 0) stopCue();
    const buffer = output.createBuffer(1, frame.pcm16.length, frame.sampleRate);
    buffer.copyToChannel(
      Float32Array.from(frame.pcm16, (sample) => sample / 32768),
      0,
    );
    const source = output.createBufferSource();
    source.buffer = buffer;
    source.connect(output.destination);
    playing.add(source);
    if (frame.cue) cueSources.add(source);
    source.onended = () => {
      playing.delete(source);
      cueSources.delete(source);
      source.disconnect();
    };
    // A reply arrives faster than it is spoken, so its frames queue up behind each other.
    nextTime = Math.max(nextTime, output.currentTime);
    source.start(nextTime);
    nextTime += buffer.duration;
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    microphone?.getTracks().forEach((track) => track.stop());
    stopPlayback();
    void output.close();
  };

  signal.addEventListener("abort", stop, { once: true });
  // A phone call or another app can suspend the audio, which silences both sides.
  output.addEventListener("statechange", () => {
    if (!stopped && output.state !== "running") output.resume().catch(() => {});
  });
  try {
    await output.resume();
    const openMicrophone = async () => {
      const preferred = await chooseRecordingMicrophone();
      signal.throwIfAborted();
      const stream = await requestMicrophone(preferred, signal, {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
      microphone = stream;
      // Hanging up just before this found no microphone to stop.
      if (signal.aborted) stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
      return stream;
    };
    const opened = await openMicrophone();
    const session = createGeminiLiveProtocolSession({
      ...options,
      signal,
      onAudioPcm16: play,
      onInterrupted: stopPlayback,
      // A wait cue must stop without cutting model speech that is already queued.
      onFlushPlayback: stopCue,
      onClose,
    });
    window.addEventListener("online", session.networkChanged, { signal });
    await output.audioWorklet.addModule(workletUrl);
    signal.throwIfAborted();
    const rate = liveCaptureRate(options);
    const recorder = new AudioWorkletNode(output, "t3-pcm-capture", {
      channelCount: 1,
      processorOptions: { chunkSamples: rate * CHUNK_SECONDS, targetRate: rate },
    });
    recorder.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data instanceof Float32Array) session.sendAudioPcm16(floatToPcm16(data), rate);
    };
    // Chromium only pulls an AudioWorklet while it stays connected to destination.
    // Zero gain keeps that clock without playing the microphone back out the speakers.
    const sink = output.createGain();
    sink.gain.value = 0;
    recorder.connect(sink);
    sink.connect(output.destination);
    const record = (stream: MediaStream) => {
      const source = output.createMediaStreamSource(stream);
      source.connect(recorder);
      const since = performance.now();
      stream.getAudioTracks()[0]?.addEventListener(
        "ended",
        () => {
          source.disconnect();
          const steady = performance.now() - since > STEADY_MICROPHONE_MS;
          // An unplugged headset leaves the computer's other microphone.
          (steady ? openMicrophone().then(record) : Promise.reject()).catch(() => {
            if (!signal.aborted) onClose("microphone-lost");
          });
        },
        { signal },
      );
    };
    record(opened);
    // What the caller says before the line is ready is kept and answered.
    recorder.port.postMessage("start", []);
    return session.sendVideoJpegBase64;
  } catch (error) {
    stop();
    throw error;
  }
}

function floatToPcm16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]!));
    pcm[i] = sample * (sample < 0 ? 32768 : 32767);
  }
  return pcm;
}

export async function shareGeminiScreen(
  signal: AbortSignal,
  send: (jpeg: string) => void,
  onEnd: () => void,
  source: "camera" | "screen" = "screen",
) {
  const captureAppFrame = window.desktopBridge?.captureAppFrame;
  if (source === "screen" && captureAppFrame) {
    let timer: ReturnType<typeof setTimeout>;
    const capture = async () => {
      const jpeg = await captureAppFrame();
      if (signal.aborted) return;
      send(jpeg);
      timer = setTimeout(
        () =>
          void capture().catch(() => {
            if (!signal.aborted) onEnd();
          }),
        GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
      );
    };
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    await capture();
    return;
  }
  const stream =
    source === "camera"
      ? await navigator.mediaDevices.getUserMedia({ video: { frameRate: 1 }, audio: false })
      : await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 1 },
          audio: false,
        });
  const video = document.createElement("video");
  const canvas = document.createElement("canvas");
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };
  if (signal.aborted) {
    stop();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", stop, { once: true });
  stream.getVideoTracks()[0]?.addEventListener("ended", onEnd, { signal });
  video.srcObject = stream;
  video.muted = true;
  await video.play();
  signal.throwIfAborted();
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  const capture = () => {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    send(canvas.toDataURL("image/jpeg", 0.8).split(",")[1]!);
  };
  capture();
  timer = setInterval(capture, GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS);
}
