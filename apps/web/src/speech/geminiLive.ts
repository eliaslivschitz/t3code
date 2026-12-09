import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  askLiveThread,
  createGeminiLiveProtocolSession,
  mintGeminiLiveToken,
  type LiveCallOptions,
  type GeminiLiveAudioFrame,
  type GeminiLiveProtocolSession,
} from "@t3tools/client-runtime/voice-input";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import workletUrl from "./pcmWorklet.ts?worker&url";
import { requestMicrophone } from "./requestMicrophone";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

export async function openGeminiLive(
  prepared: PreparedConnection,
  signal: AbortSignal,
  onClose: (failed: boolean) => void,
  onReady: () => void,
  options: LiveCallOptions = {},
) {
  const output = new AudioContext();
  let recorder: AudioWorkletNode | undefined;
  let microphone: MediaStream | undefined;
  let sink: GainNode | undefined;
  let session: GeminiLiveProtocolSession | undefined;
  const playing = new Set<AudioBufferSourceNode>();
  const cueSources = new Set<AudioBufferSourceNode>();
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
  const stopCapture = () => {
    if (stopped) return;
    stopped = true;
    microphone?.getTracks().forEach((track) => track.stop());
    recorder?.port.close();
    recorder?.disconnect();
    sink?.disconnect();
    stopPlayback();
    void output.close();
  };
  const play = (frame: GeminiLiveAudioFrame) => {
    if (stopped || signal.aborted || frame.pcm16.length === 0 || output.state !== "running") return;
    if (frame.cue) {
      if (cueSources.size === 0 && nextTime > output.currentTime + 0.02) return;
    } else if (cueSources.size > 0) stopCue();
    if (nextTime - output.currentTime > 10) stopPlayback();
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
    nextTime = Math.max(nextTime, output.currentTime);
    source.start(nextTime);
    nextTime += buffer.duration;
  };

  signal.addEventListener("abort", stopCapture, { once: true });
  try {
    await output.resume();
    const microphoneId = await chooseRecordingMicrophone();
    signal.throwIfAborted();
    microphone = await requestMicrophone(microphoneId, signal, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    microphone.getAudioTracks()[0]?.addEventListener(
      "ended",
      () => {
        if (!signal.aborted) onClose(true);
      },
      { signal },
    );
    await output.audioWorklet.addModule(workletUrl);
    signal.throwIfAborted();
    recorder = new AudioWorkletNode(output, "t3-pcm-capture", {
      channelCount: 1,
      processorOptions: { chunkSamples: 1600, unlimitedDuration: true },
    });
    // Chromium only pulls an AudioWorklet while it stays connected to destination.
    // Zero gain keeps that clock without playing the microphone back out the speakers.
    sink = output.createGain();
    sink.gain.value = 0;
    output.createMediaStreamSource(microphone).connect(recorder);
    recorder.connect(sink);
    sink.connect(output.destination);
    recorder.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data instanceof Float32Array) session?.sendAudioPcm16(floatToPcm16(data));
    };
    const mint = () =>
      runEnvironmentSpeech(
        mintGeminiLiveToken(
          prepared,
          Boolean(options.onSendMessage),
          Boolean(options.visibleThread),
          options.provider,
        ),
        { signal },
      );
    const { token, threadSearch } = await mint();
    signal.throwIfAborted();
    const threadId = options.threadId;
    session = createGeminiLiveProtocolSession({
      ...options,
      askThread:
        options.askThread ??
        (threadId === undefined
          ? undefined
          : (question) =>
              runEnvironmentSpeech(
                askLiveThread(prepared, threadId, question, options.preferences?.language),
                { signal },
              ).then((result) => result.answer)),
      allowThreadSearch: threadSearch === true,
      mintToken: () => mint().then((next) => next.token),
      token,
      signal,
      onReady: () => {
        recorder?.port.postMessage("start", []);
        onReady();
      },
      onAudioPcm16: play,
      onInterrupted: stopPlayback,
      // A wait cue must stop without cutting model speech that is already queued.
      onFlushPlayback: stopCue,
      onClose,
    });
    return (jpeg: string, force = false) => {
      session?.sendVideoJpegBase64(jpeg, force);
    };
  } catch (error) {
    if (!signal.aborted) stopCapture();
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
