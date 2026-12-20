import { useEffect, useRef } from "react";

export const WEB_VOICE_TIMELINE_ACTION_REGEX =
  /^(?:(?:clip|tag):\d{1,3}:\d{1,3}:[0-3]|preview(?:-clear)?:[01]{1,300}|play-clear:\d{1,3}:\d{1,3}|chain:[01]{4}:(?:podcasts|spotify|youtube|broadcast|bypass):(?:40|70|100):[01]:(?:balanced|precision|recall)|start-live:[0-4]:0\.[0-8][0-9]|stop-live|clear-audio|cancel-chain|stop-play|enroll|enroll-mask:[01]{1,300}|reset-profile|set-learning:[01]|set-auto-who:[01]|undo-learning|set-model:(?:base|v2|large)|export-timeline)$/;

const TARGET_SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 1_600;
const MAX_FRAMES = 300;
const FADE_SAMPLES = 64;
const ENGINE_LABEL = "מיקרופון מחשב (Web)";
const ANDROID_ONLY_STATUS =
  "טביעת קול, מודלים ו־NPU זמינים רק ב־T3+ לאנדרואיד. כאן פועלים מיקרופון, גל, השמעה ותיוג.";

// [kind, score, peak x4, tag, speakerId]; speakerId is -1 for silence, 0 for "me" once claimed.
type TimelineEntry = [number, number | null, number, number, number, number, number, number];
// Cheap per-frame voice descriptor: [zero-crossing rate, high-frequency energy ratio].
type Feature = readonly [number, number];
type WebProfile = { readonly mean: Feature; readonly sigma: Feature };

const FEATURE_SIGMA_FLOOR: Feature = [0.02, 0.03];
const ME_DISTANCE = 2.2;
const MIN_PROFILE_FRAMES = 3;
const MIN_SPLIT_FRAMES = 8;
const MIN_SPLIT_SEPARATION = 3.5;
const MIN_SPLIT_SHARE = 0.2;
const PROFILE_SAVED_STATUS = "הדובר סומן כ'אני' (מצב דפדפן, על Fold 8 נשמרת טביעת ONNX מלאה)";
const NO_MIC_API_STATUS = "המיקרופון אינו זמין בדפדפן או בהקשר הזה (נדרש HTTPS או localhost).";
const PROFILE_TOO_SHORT_STATUS = "הקטע שנבחר קצר מדי לזיהוי. בחרו קטע ארוך יותר של הדובר.";

function frameFeature(frame: Float32Array): Feature {
  let energy = 1e-9;
  let diff = 0;
  let crossings = 0;
  let prev = frame[0] ?? 0;
  for (let i = 1; i < frame.length; i++) {
    const s = frame[i] ?? 0;
    energy += s * s;
    const d = s - prev;
    diff += d * d;
    if (s >= 0 !== prev >= 0) crossings++;
    prev = s;
  }
  return [crossings / Math.max(1, frame.length - 1), Math.min(1, diff / (4 * energy))];
}

function smoothedFeature(features: ReadonlyArray<Feature | null>, index: number): Feature | null {
  let a = 0;
  let b = 0;
  let n = 0;
  for (let i = Math.max(0, index - 1); i <= Math.min(features.length - 1, index + 1); i++) {
    const f = features[i];
    if (!f) continue;
    a += f[0];
    b += f[1];
    n++;
  }
  return n === 0 || !features[index] ? null : [a / n, b / n];
}

function buildProfile(picked: ReadonlyArray<Feature>): WebProfile {
  const n = picked.length;
  const mean: Feature = [
    picked.reduce((sum, f) => sum + f[0], 0) / n,
    picked.reduce((sum, f) => sum + f[1], 0) / n,
  ];
  const std = (k: 0 | 1) =>
    Math.sqrt(picked.reduce((sum, f) => sum + (f[k] - mean[k]) ** 2, 0) / n);
  return {
    mean,
    sigma: [Math.max(std(0), FEATURE_SIGMA_FLOOR[0]), Math.max(std(1), FEATURE_SIGMA_FLOOR[1])],
  };
}

function profileDistance(profile: WebProfile, f: Feature): number {
  const z0 = (f[0] - profile.mean[0]) / profile.sigma[0];
  const z1 = (f[1] - profile.mean[1]) / profile.sigma[1];
  return Math.sqrt((z0 * z0 + z1 * z1) / 2);
}

function scoreEntryAgainstProfile(entry: TimelineEntry, profile: WebProfile, f: Feature) {
  const distance = profileDistance(profile, f);
  const me = distance <= ME_DISTANCE;
  entry[0] = me ? 1 : 2;
  entry[1] = Number((1 / (1 + distance)).toFixed(4));
  entry[7] = me ? 0 : entry[7] > 0 ? entry[7] : 1;
}

// Splits voiced frames into two speakers when their spectral descriptors are clearly bimodal.
// The speaker heard first is 0. Anything ambiguous stays a single speaker.
function splitSpeakers(entries: TimelineEntry[], features: ReadonlyArray<Feature | null>) {
  const voiced: number[] = [];
  for (let i = 0; i < entries.length; i++) if (features[i] && entries[i]?.[0] !== 0) voiced.push(i);
  if (voiced.length < MIN_SPLIT_FRAMES) return;
  const points = voiced.map((i) => smoothedFeature(features, i) ?? [0, 0]);
  const mean: [number, number] = [
    points.reduce((sum, p) => sum + p[0]!, 0) / points.length,
    points.reduce((sum, p) => sum + p[1]!, 0) / points.length,
  ];
  const std: [number, number] = [
    Math.max(
      Math.sqrt(points.reduce((sum, p) => sum + (p[0]! - mean[0]) ** 2, 0) / points.length),
      FEATURE_SIGMA_FLOOR[0],
    ),
    Math.max(
      Math.sqrt(points.reduce((sum, p) => sum + (p[1]! - mean[1]) ** 2, 0) / points.length),
      FEATURE_SIGMA_FLOOR[1],
    ),
  ];
  const z = points.map((p) => [(p[0]! - mean[0]) / std[0], (p[1]! - mean[1]) / std[1]] as const);
  const key = (p: readonly [number, number]) => p[0] + p[1];
  let lo = z[0]!;
  let hi = z[0]!;
  for (const p of z) {
    if (key(p) < key(lo)) lo = p;
    if (key(p) > key(hi)) hi = p;
  }
  let centroids = [lo, hi];
  let labels: number[] = [];
  for (let iteration = 0; iteration < 10; iteration++) {
    labels = z.map((p) => {
      const d0 = (p[0] - centroids[0]![0]) ** 2 + (p[1] - centroids[0]![1]) ** 2;
      const d1 = (p[0] - centroids[1]![0]) ** 2 + (p[1] - centroids[1]![1]) ** 2;
      return d1 < d0 ? 1 : 0;
    });
    centroids = [0, 1].map((c) => {
      const members = z.filter((_, i) => labels[i] === c);
      if (members.length === 0) return centroids[c]!;
      return [
        members.reduce((sum, p) => sum + p[0], 0) / members.length,
        members.reduce((sum, p) => sum + p[1], 0) / members.length,
      ] as const;
    });
  }
  const axis = [centroids[1]![0] - centroids[0]![0], centroids[1]![1] - centroids[0]![1]] as const;
  const axisLength = Math.hypot(axis[0], axis[1]);
  if (axisLength < 1e-6) return;
  const projection = z.map((p) => (p[0] * axis[0] + p[1] * axis[1]) / axisLength);
  const stats = [0, 1].map((c) => {
    const values = projection.filter((_, i) => labels[i] === c);
    const m = values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
    const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / Math.max(1, values.length);
    return { count: values.length, mean: m, variance };
  });
  const [a, b] = [stats[0]!, stats[1]!];
  const separation =
    (Math.SQRT2 * Math.abs(b.mean - a.mean)) / Math.sqrt(a.variance + b.variance + 1e-9);
  const share = Math.min(a.count, b.count) / voiced.length;
  if (separation < MIN_SPLIT_SEPARATION || share < MIN_SPLIT_SHARE) return;
  // A 5-frame majority vote removes isolated flips between neighbouring frames.
  const smoothed = labels.map((_, i) => {
    let ones = 0;
    let n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(labels.length - 1, i + 2); j++) {
      ones += labels[j]!;
      n++;
    }
    return ones * 2 > n ? 1 : 0;
  });
  const firstLabel = smoothed[0] ?? 0;
  voiced.forEach((frame, i) => {
    const entry = entries[frame];
    if (entry) entry[7] = smoothed[i] === firstLabel ? 0 : 1;
  });
}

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
  return [
    kind,
    maxPeak > 0.018 ? score : null,
    peaks[0],
    peaks[1],
    peaks[2],
    peaks[3],
    0,
    kind === 0 ? -1 : 0,
  ];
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
    features: Array<Feature | null>;
    profile: WebProfile | null;
    autoWho: boolean;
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
    features: [],
    profile: null,
    autoWho: true,
    raw: null,
    playCtx: null,
    playSource: null,
    playTimer: null,
    playToken: 0,
  });

  const emit = (detail: Record<string, unknown>) => {
    postRef.current({ type: "t3-voice-timeline", detail: { version: 1, ...detail } });
  };

  const emitProfileState = () => {
    const s = stateRef.current;
    emit({
      type: "profileState",
      engine: ENGINE_LABEL,
      hasProfile: s.profile !== null,
      learning: false,
      autoWho: s.autoWho,
      updates: 0,
      sourceCount: 0,
      modelId: "web-energy",
      models: null,
    });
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
    if (s.profile === null) splitSpeakers(s.entries, s.features);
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
      emit({
        type: "unavailable",
        engine: ENGINE_LABEL,
        message: NO_MIC_API_STATUS,
      });
      return;
    }
    s.threshold = threshold;
    s.pending = new Float32Array(0);
    s.frames = [];
    s.entries = [];
    s.features = [];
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
          const feature = entry[0] === 0 ? null : frameFeature(frame);
          if (feature && s.profile) scoreEntryAgainstProfile(entry, s.profile, feature);
          s.features.push(feature);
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
    } catch (error) {
      teardownCapture();
      emit({
        type: "unavailable",
        engine: ENGINE_LABEL,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const playBuffer = async (sourceId: string, samples: Float32Array, frameOffset: number) => {
    stopPlayback(false);
    if (samples.length === 0) return;
    const s = stateRef.current;
    const token = s.playToken;
    if (!s.playCtx) s.playCtx = new AudioContext();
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
        host: "web",
        engine: ENGINE_LABEL,
        supportsLiveControl: true,
        hasProfile: s.profile !== null,
        autoWho: s.autoWho,
        modelId: "web-energy",
        learning: false,
        updates: 0,
        sourceCount: 0,
        desertAnt: { available: false, models: null },
      });
      return;
    }
    if (action === "set-auto-who:0" || action === "set-auto-who:1") {
      s.autoWho = action.endsWith("1");
      emitProfileState();
      return;
    }
    if (
      action === "enroll" ||
      action === "reset-profile" ||
      action === "undo-learning" ||
      action === "export-timeline" ||
      action.startsWith("set-learning:") ||
      action.startsWith("set-model:")
    ) {
      emit({
        type: "status",
        engine: ENGINE_LABEL,
        err: false,
        message: ANDROID_ONLY_STATUS,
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
      s.features = [];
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
      s.features = [];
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
    if (action.startsWith("enroll-mask:")) {
      const mask = action.slice("enroll-mask:".length);
      if (mask.length !== s.entries.length || !/^[01]+$/.test(mask)) return;
      const picked: Feature[] = [];
      for (let i = 0; i < mask.length; i++) {
        const feature = mask[i] === "1" ? s.features[i] : null;
        if (feature) picked.push(feature);
      }
      if (picked.length < MIN_PROFILE_FRAMES) {
        emit({
          type: "status",
          engine: ENGINE_LABEL,
          err: true,
          message: PROFILE_TOO_SHORT_STATUS,
        });
        return;
      }
      const profile = buildProfile(picked);
      s.profile = profile;
      s.entries.forEach((entry, i) => {
        const feature = smoothedFeature(s.features, i);
        if (feature) scoreEntryAgainstProfile(entry, profile, feature);
      });
      emit({ type: "profileReady", engine: ENGINE_LABEL, hasProfile: true });
      emitProfileState();
      emit({
        type: "complete",
        engine: ENGINE_LABEL,
        threshold: s.threshold,
        latency: null,
        entries: s.entries,
      });
      emit({ type: "status", engine: ENGINE_LABEL, err: false, message: PROFILE_SAVED_STATUS });
      return;
    }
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
