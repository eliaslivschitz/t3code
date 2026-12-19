import { useEffect, useRef } from "react";

export const WEB_VOICE_TIMELINE_ACTION_REGEX =
  /^(?:(?:clip|tag):\d{1,3}:\d{1,3}:[0-3]|preview(?:-clear)?:[01]{1,300}|play-clear:\d{1,3}:\d{1,3}|chain:[01]{4}:(?:podcasts|spotify|youtube|broadcast|bypass):(?:40|70|100):[01]:(?:balanced|precision|recall)|start-live:[0-4]:0\.[0-8][0-9]|stop-live|clear-audio|cancel-chain|stop-play)$/;

const TARGET_SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 1_600;
const MAX_FRAMES = 300;
const FADE_SAMPLES = 64;
const ENGINE_LABEL = "מיקרופון מחשב (Web)";

type TimelineEntry = [number, number | null, number, number, number, number, number];

function computeSubPeaks(frame: Float32Array): [number, number, number, number] {
  const bins: [number, number, number, number] = [0, 0, 0, 0];
  for (let b = 0; b < 4; b++) {
    let sum = 0;
    const start = b * 400;
    for (let i = start; i < start + 400; i++) {
      const s = frame[i] ?? 0;
      sum += s * s;
    }
    bins[b] = Number(Math.sqrt(sum / 400).toFixed(4));
  }
  return bins;
}

function classifyEnergyFrame(frame: Float32Array, threshold: number): TimelineEntry {
  const peaks = computeSubPeaks(frame);
  const maxPeak = Math.max(peaks[0], peaks[1], peaks[2], peaks[3]);
  const score = Number(Math.min(0.8, maxPeak * 4).toFixed(4));
  const kind = maxPeak > 0.018 && score > threshold ? 1 : maxPeak > 0.018 ? 2 : 0;
  return [kind, maxPeak > 0.018 ? score : null, peaks[0], peaks[1], peaks[2], peaks[3], 0];
}

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE || input.length === 0) return input;
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.floor(input.length / ratio);
  if (outLength <= 0) return new Float32Array(0);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const next = Math.min(input.length - 1, idx + 1);
    const frac = pos - idx;
    out[i] = (input[idx] ?? 0) * (1 - frac) + (input[next] ?? 0) * frac;
  }
  return out;
}

function concatFrames(frames: ReadonlyArray<Float32Array>): Float32Array {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
}

function applyMask(raw: Float32Array, frameCount: number, mask: string): Float32Array {
  const out = new Float32Array(raw.length);
  for (let i = 0; i < frameCount; i++) {
    if (mask[i] !== "1") continue;
    const offset = i * FRAME_SAMPLES;
    out.set(raw.subarray(offset, offset + FRAME_SAMPLES), offset);
    const keepPrev = i > 0 && mask[i - 1] === "1";
    const keepNext = i + 1 < frameCount && mask[i + 1] === "1";
    for (let j = 0; j < FADE_SAMPLES; j++) {
      if (!keepPrev) out[offset + j] = (out[offset + j] ?? 0) * (j / FADE_SAMPLES);
      if (!keepNext) {
        const tailIdx = offset + FRAME_SAMPLES - 1 - j;
        out[tailIdx] = (out[tailIdx] ?? 0) * (j / FADE_SAMPLES);
      }
    }
  }
  return out;
}

export function useWebVoiceTimeline(options: {
  readonly enabled: boolean;
  readonly postMessage: (message: unknown) => void;
}) {
  const postRef = useRef(options.postMessage);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the iframe postMessage callback current without tearing down active capture
  useEffect(() => {
    postRef.current = options.postMessage;
  }, [options.postMessage]);

  const stateRef = useRef<{
    connected: boolean;
    recording: boolean;
    threshold: number;
    captureCtx: AudioContext | null;
    captureStream: MediaStream | null;
    captureNode: ScriptProcessorNode | null;
    pending: Float32Array;
    frames: Float32Array[];
    entries: TimelineEntry[];
    raw: Float32Array | null;
    playCtx: AudioContext | null;
    playSource: AudioBufferSourceNode | null;
    playTimer: ReturnType<typeof setInterval> | null;
    playToken: number;
  }>({
    connected: false,
    recording: false,
    threshold: 0.3,
    captureCtx: null,
    captureStream: null,
    captureNode: null,
    pending: new Float32Array(0),
    frames: [],
    entries: [],
    raw: null,
    playCtx: null,
    playSource: null,
    playTimer: null,
    playToken: 0,
  });

  const emit = (detail: Record<string, unknown>) => {
    postRef.current({ type: "t3-voice-timeline", detail: { version: 1, ...detail } });
  };

  const stopPlayback = (notify = true) => {
    const s = stateRef.current;
    s.playToken += 1;
    if (s.playTimer !== null) {
      clearInterval(s.playTimer);
      s.playTimer = null;
    }
    if (s.playSource !== null) {
      s.playSource.onended = null;
      try {
        s.playSource.stop();
      } catch {
        // Already stopped.
      }
      s.playSource = null;
    }
    if (notify) emit({ type: "position", index: -1 });
  };

  const teardownCapture = () => {
    const s = stateRef.current;
    s.recording = false;
    if (s.captureNode !== null) {
      s.captureNode.onaudioprocess = null;
      try {
        s.captureNode.disconnect();
      } catch {
        // Ignore disconnect race.
      }
      s.captureNode = null;
    }
    if (s.captureStream !== null) {
      for (const track of s.captureStream.getTracks()) track.stop();
      s.captureStream = null;
    }
    if (s.captureCtx !== null) {
      const ctx = s.captureCtx;
      s.captureCtx = null;
      void ctx.close().catch(() => {});
    }
  };

  const finishCapture = () => {
    const s = stateRef.current;
    if (!s.recording) return;
    teardownCapture();
    if (s.frames.length === 0) {
      s.raw = null;
      emit({ type: "clear" });
      return;
    }
    s.raw = concatFrames(s.frames);
    emit({
      type: "complete",
      engine: ENGINE_LABEL,
      threshold: s.threshold,
      latency: null,
      entries: s.entries,
    });
  };

  const startCapture = async (threshold: number) => {
    const s = stateRef.current;
    stopPlayback(false);
    teardownCapture();
    if (!navigator.mediaDevices?.getUserMedia) {
      emit({ type: "unavailable", engine: ENGINE_LABEL });
      return;
    }
    s.threshold = threshold;
    s.pending = new Float32Array(0);
    s.frames = [];
    s.entries = [];
    s.raw = null;
    s.connected = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, channelCount: 1 },
      });
      const ctx = new AudioContext();
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;

      s.captureStream = stream;
      s.captureCtx = ctx;
      s.captureNode = processor;
      s.recording = true;

      emit({ type: "start", engine: ENGINE_LABEL, threshold });

      processor.onaudioprocess = (event) => {
        if (!stateRef.current.recording) return;
        const down = downsampleTo16k(event.inputBuffer.getChannelData(0), ctx.sampleRate);
        if (down.length === 0) return;
        const merged = new Float32Array(s.pending.length + down.length);
        merged.set(s.pending, 0);
        merged.set(down, s.pending.length);
        let offset = 0;
        const batchOffset = s.entries.length;
        const batch: TimelineEntry[] = [];
        while (offset + FRAME_SAMPLES <= merged.length && s.frames.length < MAX_FRAMES) {
          const frame = merged.slice(offset, offset + FRAME_SAMPLES);
          s.frames.push(frame);
          const entry = classifyEnergyFrame(frame, s.threshold);
          s.entries.push(entry);
          batch.push(entry);
          offset += FRAME_SAMPLES;
        }
        s.pending = merged.slice(offset);
        if (batch.length > 0) {
          emit({ type: "frames", offset: batchOffset, entries: batch });
        }
        if (s.frames.length >= MAX_FRAMES) finishCapture();
      };

      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(ctx.destination);
    } catch {
      teardownCapture();
      emit({ type: "unavailable", engine: ENGINE_LABEL });
    }
  };

  const playBuffer = async (sourceId: string, samples: Float32Array, frameOffset: number) => {
    stopPlayback(false);
    if (samples.length === 0) return;
    const s = stateRef.current;
    const token = s.playToken;
    s.playCtx ??= new AudioContext();
    await s.playCtx.resume();
    if (token !== s.playToken) return;
    const buffer = s.playCtx.createBuffer(1, samples.length, TARGET_SAMPLE_RATE);
    buffer.copyToChannel(new Float32Array(samples), 0);
    const node = s.playCtx.createBufferSource();
    node.buffer = buffer;
    node.connect(s.playCtx.destination);
    node.onended = () => {
      if (s.playSource === node) stopPlayback(true);
    };
    s.playSource = node;
    const started = s.playCtx.currentTime;
    node.start();
    emit({ type: "position", source: sourceId, index: frameOffset });
    s.playTimer = setInterval(() => {
      if (s.playCtx === null) return;
      const idx = frameOffset + Math.floor((s.playCtx.currentTime - started) * 10);
      emit({ type: "position", source: sourceId, index: idx });
    }, 100);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops microphone capture and audio playback when the thread page unmounts
  useEffect(() => {
    const s = stateRef.current;
    return () => {
      s.recording = false;
      if (s.captureNode !== null) {
        s.captureNode.onaudioprocess = null;
        try {
          s.captureNode.disconnect();
        } catch {
          // Ignore disconnect race.
        }
        s.captureNode = null;
      }
      if (s.captureStream !== null) {
        for (const track of s.captureStream.getTracks()) track.stop();
        s.captureStream = null;
      }
      if (s.captureCtx !== null) {
        const ctx = s.captureCtx;
        s.captureCtx = null;
        void ctx.close().catch(() => {});
      }
      s.playToken += 1;
      if (s.playTimer !== null) {
        clearInterval(s.playTimer);
        s.playTimer = null;
      }
      if (s.playSource !== null) {
        s.playSource.onended = null;
        try {
          s.playSource.stop();
        } catch {
          // Already stopped.
        }
        s.playSource = null;
      }
      if (s.playCtx !== null) {
        const ctx = s.playCtx;
        s.playCtx = null;
        void ctx.close().catch(() => {});
      }
    };
  }, []);

  const handleAction = (action: string) => {
    if (!options.enabled) return;
    const s = stateRef.current;
    if (action === "open") {
      s.connected = true;
      emit({
        type: "ready",
        engine: ENGINE_LABEL,
        supportsLiveControl: true,
        hasProfile: false,
        desertAnt: { available: false, models: null },
      });
      return;
    }
    if (action === "close") {
      teardownCapture();
      stopPlayback(false);
      s.connected = false;
      s.raw = null;
      s.frames = [];
      s.entries = [];
      emit({ type: "closed" });
      return;
    }
    if (action === "stop-live") {
      finishCapture();
      return;
    }
    if (action === "stop-play") {
      stopPlayback(true);
      return;
    }
    if (action === "clear-audio") {
      if (s.recording) return;
      stopPlayback(false);
      s.raw = null;
      s.frames = [];
      s.entries = [];
      emit({ type: "clear" });
      return;
    }
    if (action.startsWith("start-live:")) {
      const parts = action.split(":");
      const th = Number(parts[2]);
      void startCapture(Number.isFinite(th) && th >= 0 && th < 0.9 ? th : 0.3);
      return;
    }
    if (!s.raw || s.recording) return;
    if (action.startsWith("preview:")) {
      const mask = action.slice("preview:".length);
      if (mask.length !== s.entries.length || !/^[01]+$/.test(mask)) return;
      void playBuffer("preview", applyMask(s.raw, s.entries.length, mask), 0);
      return;
    }
    const parts = action.split(":");
    const type = parts[0];
    const start = Number(parts[1]);
    const stop = Number(parts[2]);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(stop) ||
      start < 0 ||
      start >= stop ||
      stop > s.entries.length
    ) {
      return;
    }
    if (type === "clip") {
      const sourceId = start === 0 && stop === s.entries.length ? "raw" : "clip";
      void playBuffer(sourceId, s.raw.slice(start * FRAME_SAMPLES, stop * FRAME_SAMPLES), start);
      return;
    }
    if (type === "tag") {
      const tag = Number(parts[3]);
      if (!Number.isInteger(tag) || tag < 0 || tag > 3) return;
      for (let i = start; i < stop; i++) {
        const entry = s.entries[i];
        if (entry) entry[6] = tag;
      }
    }
  };

  return { handleAction };
}
