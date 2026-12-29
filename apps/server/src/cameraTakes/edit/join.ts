// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg trims and joins the clips. Effect has no video API.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  encodeTimeoutMs,
  isMediaTimeout,
  READ_TIMEOUT_MS,
  runFfmpeg,
  runFfprobe,
} from "./mediaTool.ts";

const FALLBACK_GATE_DB = -35;
const MIN_SILENCE_SEC = 0.5;
const EDGE_PAD_SEC = 0.05;
// The shutter click can sound before the pause, so a silence this close to an edge still counts.
const EDGE_REACH_SEC = 0.25;
// A phone's sound starts late and stops early, by less than the shortest word takes.
const SOUND_DRIFT_SEC = 0.1;
const JOIN_FADE_SEC = 0.01;
const MIN_RMS_WINDOWS = 30;
// Below this gap the quiet and loud windows are one mode, so the split would cut through speech.
const MIN_CLASS_SEPARATION_DB = 12;
const OUTPUT_BUFFER_BYTES = 64 * 1024 ** 2;

export interface SilenceRange {
  readonly start: number;
  readonly end: number;
}

/** `silencedetect` stderr to ranges; a silence still open at the end closes at `duration`. */
export function parseSilencedetect(stderr: string, duration: number): Array<SilenceRange> {
  const ranges: Array<SilenceRange> = [];
  let pendingStart: number | null = null;
  for (const line of stderr.split(/\r?\n/u)) {
    const startMatch = /silence_start:\s*(-?[\d.]+)/u.exec(line);
    if (startMatch?.[1]) {
      pendingStart = Math.max(0, Number.parseFloat(startMatch[1]));
      continue;
    }
    const endMatch = /silence_end:\s*(-?[\d.]+)/u.exec(line);
    if (endMatch?.[1] && pendingStart !== null) {
      const end = Math.max(pendingStart, Number.parseFloat(endMatch[1]));
      ranges.push({ start: pendingStart, end: Math.min(end, duration) });
      pendingStart = null;
    }
  }
  if (pendingStart !== null)
    ranges.push({ start: pendingStart, end: Math.max(pendingStart, duration) });
  return ranges;
}

/**
 * The part of a clip to keep: only a silence touching its start or its end is cut, with a short
 * pad left on the speech side. Pauses in the middle always stay. A clip that is silent throughout
 * is kept whole.
 */
export function edgeTrim(
  silences: ReadonlyArray<SilenceRange>,
  duration: number,
): { readonly start: number; readonly end: number } {
  const leading = silences.find((range) => range.start <= EDGE_REACH_SEC);
  const trailing = silences.findLast((range) => range.end >= duration - EDGE_REACH_SEC);
  const start = leading ? Math.max(0, leading.end - EDGE_PAD_SEC) : 0;
  const end = trailing ? Math.min(duration, trailing.start + EDGE_PAD_SEC) : duration;
  return end > start ? { start, end } : { start: 0, end: duration };
}

/** Per-window RMS levels in dB from `ametadata=print`; digital silence (`-inf`) has no level. */
function parseRmsLevels(text: string): Array<number> {
  const levels: Array<number> = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /RMS_level=(-?[\d.]+)/u.exec(line);
    const level = match?.[1] ? Number.parseFloat(match[1]) : Number.NaN;
    if (Number.isFinite(level)) levels.push(level);
  }
  return levels;
}

/**
 * The silence gate from the clip's own loudness: Otsu's split between the pause windows and the
 * speech windows. Null when there is too little audio or only one loudness mode to split.
 */
function speechGateDb(levels: ReadonlyArray<number>): number | null {
  if (levels.length < MIN_RMS_WINDOWS) return null;
  const sorted = levels.toSorted((left, right) => left - right);
  const total = sorted.reduce((sum, level) => sum + level, 0);
  let below = 0;
  let best: { threshold: number; separation: number; variance: number } | null = null;
  for (let index = 1; index < sorted.length; index++) {
    below += sorted[index - 1] ?? 0;
    const quietShare = index / sorted.length;
    const quietMean = below / index;
    const loudMean = (total - below) / (sorted.length - index);
    const variance = quietShare * (1 - quietShare) * (quietMean - loudMean) ** 2;
    if (!best || variance > best.variance) {
      best = {
        threshold: ((sorted[index - 1] ?? 0) + (sorted[index] ?? 0)) / 2,
        separation: loudMean - quietMean,
        variance,
      };
    }
  }
  if (!best || best.separation < MIN_CLASS_SEPARATION_DB) return null;
  return Math.min(-10, Math.max(-60, best.threshold));
}

interface ClipProbe {
  /** Media length shared by detection, validation and cutting. */
  readonly duration: number;
  readonly width: number;
  readonly height: number;
  /** Equal for clips whose streams can be joined without re-encoding. */
  readonly format: string;
}

interface ProbeStream {
  readonly codec_type?: string;
  readonly codec_name?: string;
  readonly width?: number;
  readonly height?: number;
  readonly pix_fmt?: string;
  readonly r_frame_rate?: string;
  readonly sample_rate?: string;
  readonly channels?: number;
  readonly duration?: string;
  readonly side_data_list?: ReadonlyArray<{ readonly rotation?: number }>;
}

export async function probeClip(path: string, requireBoth = true) {
  let stdout: string;
  try {
    ({ stdout } = await runFfprobe([
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration:stream_side_data=rotation",
      "-of",
      "json",
      NodePath.resolve(path),
    ]));
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    throw new Error("ffprobe could not read a clip.", { cause });
  }
  const parsed = JSON.parse(stdout) as {
    streams?: ReadonlyArray<ProbeStream>;
    format?: { duration?: string };
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");
  if (requireBoth && (!video || !audio))
    throw new Error("A clip has no picture or no sound to join.");
  const duration = Number(parsed.format?.duration ?? audio?.duration ?? video?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("A clip has no length.");
  const rotation = video?.side_data_list?.find(
    (item) => typeof item.rotation === "number",
  )?.rotation;
  const turned = Math.abs((rotation ?? 0) % 180) === 90;
  const width = Number(video?.width ?? 0);
  const height = Number(video?.height ?? 0);
  return {
    duration,
    width: turned ? height : width,
    height: turned ? width : height,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    frameRate: video?.r_frame_rate ?? null,
    format: [
      video?.codec_name,
      video?.width,
      video?.height,
      video?.pix_fmt,
      video?.r_frame_rate,
      rotation ?? 0,
      audio?.codec_name,
      audio?.sample_rate,
      audio?.channels,
    ].join("|"),
  };
}

async function measureGateDb(path: string): Promise<number> {
  try {
    const { stdout } = await runFfmpeg(
      [
        "-hide_banner",
        "-nostats",
        "-i",
        NodePath.resolve(path),
        "-vn",
        "-af",
        "astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-",
        "-f",
        "null",
        "-",
      ],
      { timeout: READ_TIMEOUT_MS, maxBuffer: OUTPUT_BUFFER_BYTES },
    );
    return speechGateDb(parseRmsLevels(stdout)) ?? FALLBACK_GATE_DB;
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    return FALLBACK_GATE_DB;
  }
}

export async function detectSilence(
  path: string,
  duration: number,
  minSeconds = MIN_SILENCE_SEC,
  threshold?: number,
) {
  const gateDb = threshold ?? (await measureGateDb(path));
  let stderr: string;
  try {
    ({ stderr } = await runFfmpeg(
      [
        "-hide_banner",
        "-nostats",
        "-i",
        NodePath.resolve(path),
        "-vn",
        "-af",
        `silencedetect=noise=${gateDb.toFixed(1)}dB:d=${minSeconds}`,
        "-f",
        "null",
        "-",
      ],
      { timeout: READ_TIMEOUT_MS, maxBuffer: OUTPUT_BUFFER_BYTES },
    ));
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    throw new Error("ffmpeg could not read a clip's sound.", { cause });
  }
  return { gateDb, silences: parseSilencedetect(stderr, duration) };
}

const seconds = (value: number) => value.toFixed(3);

/** One video and one sound chain per clip, cut to its kept range, then concatenated in order. */
function joinGraph(
  probes: ReadonlyArray<ClipProbe>,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
  singleInput = false,
): string {
  const target = probes[0];
  if (!target) throw new Error("There are no clips to join.");
  const chains: Array<string> = [];
  const pairs: Array<string> = [];
  const last = ranges.length - 1;
  ranges.forEach((range, index) => {
    const probe = probes[index];
    const cut = `start=${seconds(range.start)}:end=${seconds(range.end)}`;
    const fit =
      probe && (probe.width !== target.width || probe.height !== target.height)
        ? `,scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2`
        : "";
    chains.push(
      `[${singleInput ? 0 : index}:v:0]trim=${cut},setpts=PTS-STARTPTS${fit},setsar=1[v${index}]`,
    );
    const fades = [
      index > 0 ? `,afade=t=in:st=0:d=${JOIN_FADE_SEC}` : "",
      index < last
        ? `,afade=t=out:st=${seconds(Math.max(0, range.end - range.start - JOIN_FADE_SEC))}:d=${JOIN_FADE_SEC}`
        : "",
    ].join("");
    chains.push(
      `[${singleInput ? 0 : index}:a:0]atrim=${cut},asetpts=PTS-STARTPTS${fades}[a${index}]`,
    );
    pairs.push(`[v${index}][a${index}]`);
  });
  chains.push(`${pairs.join("")}concat=n=${ranges.length}:v=1:a=1[v][a]`);
  return chains.join(";");
}

/**
 * Cuts the silence at the start and end of every clip and joins them in the given order. Clips
 * with nothing to cut and the same stream format are copied, so nothing is re-encoded.
 */
export async function joinClips(clipPaths: ReadonlyArray<string>, output: string): Promise<void> {
  const probes: Array<ClipProbe> = [];
  const ranges: Array<{ start: number; end: number }> = [];
  for (const clip of clipPaths) {
    const probe = await probeClip(clip);
    probes.push(probe);
    ranges.push(edgeTrim((await detectSilence(clip, probe.duration)).silences, probe.duration));
  }
  const directory = NodePath.dirname(output);
  await NodeFSP.mkdir(directory, { recursive: true });
  const stamp = NodeCrypto.randomBytes(16).toString("hex");
  const joining = NodePath.join(directory, `._join_${stamp}.mp4`);
  const list = NodePath.join(directory, `._join_${stamp}.txt`);
  const untouched = ranges.every(
    (range, index) => range.start === 0 && range.end === probes[index]?.duration,
  );
  const sameFormat = probes.every((probe) => probe.format === probes[0]?.format);
  try {
    if (untouched && sameFormat) {
      const entries = clipPaths.map(
        (clip) => `file '${NodePath.resolve(clip).replaceAll("\\", "/").replaceAll("'", "'\\''")}'`,
      );
      await NodeFSP.writeFile(list, `${entries.join("\n")}\n`, "utf8");
      await runFfmpeg(
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          list,
          "-map",
          "0:v:0",
          "-map",
          "0:a:0",
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          joining,
        ],
        { timeout: READ_TIMEOUT_MS, maxBuffer: OUTPUT_BUFFER_BYTES },
      );
    } else {
      await runFfmpeg(
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          ...clipPaths.flatMap((clip) => ["-i", NodePath.resolve(clip)]),
          "-filter_complex",
          joinGraph(probes, ranges),
          "-map",
          "[v]",
          "-map",
          "[a]",
          "-c:v",
          "libx264",
          "-preset",
          process.env.CC_RENDER_PRESET || "medium",
          "-crf",
          process.env.CC_RENDER_CRF || "16",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-movflags",
          "+faststart",
          joining,
        ],
        {
          timeout: encodeTimeoutMs(probes.reduce((total, { duration }) => total + duration, 0)),
          maxBuffer: OUTPUT_BUFFER_BYTES,
        },
      );
    }
    await NodeFSP.rename(joining, output);
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    throw new Error("ffmpeg could not join the clips.", { cause });
  } finally {
    await NodeFSP.rm(joining, { force: true });
    await NodeFSP.rm(list, { force: true });
  }
}

/** Keep ranges in playback order. The filter script avoids Windows command length limits. */
export async function cutVideo(
  source: string,
  output: string,
  ranges: ReadonlyArray<SilenceRange>,
) {
  const probe = await probeClip(source);
  const timeline = keptTimeline(ranges, probe.duration);
  const script = `${output}.filters`;
  try {
    await NodeFSP.writeFile(script, joinGraph([probe], timeline, true));
    await runFfmpeg(
      [
        "-loglevel",
        "error",
        "-i",
        source,
        "-filter_complex_script",
        script,
        "-map",
        "[v]",
        "-map",
        "[a]",
        "-c:v",
        "libx264",
        "-preset",
        process.env.CC_RENDER_PRESET || "medium",
        "-crf",
        process.env.CC_RENDER_CRF || "16",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        output,
      ],
      { timeout: encodeTimeoutMs(probe.duration) },
    );
    return timeline;
  } finally {
    await NodeFSP.rm(script, { force: true });
  }
}

export function keptTimeline(ranges: ReadonlyArray<SilenceRange>, duration: number) {
  if (!ranges.length) throw new Error("There is nothing to keep.");
  let cursor = 0;
  return ranges.map(({ start, end }) => {
    if (!(
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      start >= 0 &&
      Math.min(end, duration) - start >= 0.04 &&
      end <= duration + 0.05
    ))
      throw new Error("Invalid cut range.");
    const outputStart = cursor;
    cursor += Math.min(end, duration) - start;
    return { start, end: Math.min(end, duration), outputStart, outputEnd: cursor };
  });
}

export function keepSpeech(silences: ReadonlyArray<SilenceRange>, duration: number, pad: number) {
  const keep: SilenceRange[] = [];
  let start = 0;
  for (const silence of silences) {
    const end = silence.start <= SOUND_DRIFT_SEC ? 0 : Math.min(duration, silence.start + pad);
    const resume = silence.end >= duration - SOUND_DRIFT_SEC ? duration : silence.end - pad;
    if (resume <= end) continue;
    if (end - start >= 0.04) keep.push({ start, end });
    start = resume;
  }
  if (duration - start >= 0.04) keep.push({ start, end: duration });
  return keep;
}
