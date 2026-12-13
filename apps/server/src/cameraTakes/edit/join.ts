// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- ffmpeg trims and joins the clips. Effect has no video API.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { JournalTake, JournalTakeGroup } from "./sidecar.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

/** A group waits this long after its newest clip arrived, then joins the clips it has. */
const GROUP_CLIP_WAIT_MS = 30 * 60_000;

const FALLBACK_GATE_DB = -35;
const MIN_SILENCE_SEC = 0.5;
const EDGE_PAD_SEC = 0.05;
// The shutter click can sound before the pause, so a silence this close to an edge still counts.
const EDGE_REACH_SEC = 0.25;
const JOIN_FADE_SEC = 0.01;
const MIN_RMS_WINDOWS = 30;
// Below this gap the quiet and loud windows are one mode, so the split would cut through speech.
const MIN_CLASS_SEPARATION_DB = 12;
const OUTPUT_BUFFER_BYTES = 64 * 1024 ** 2;

type GroupClip = JournalTake & { readonly group: JournalTakeGroup };

export type GroupPlan =
  | { readonly kind: "wait" }
  | {
      readonly kind: "ready";
      readonly clips: ReadonlyArray<GroupClip>;
      readonly missing: ReadonlyArray<number>;
    };

/** Whether a group can be joined now, and its clips in `clipIndex` order. */
export function planGroup(
  members: ReadonlyArray<JournalTake>,
  now: number,
  waitMs = GROUP_CLIP_WAIT_MS,
): GroupPlan {
  const byTake = new Map<string, GroupClip>();
  for (const take of members) {
    if (take.group) byTake.set(take.takeId, { ...take, group: take.group });
  }
  const clips = [...byTake.values()].sort(
    (left, right) => left.group.index - right.group.index || left.capturedAt - right.capturedAt,
  );
  if (clips.length === 0) return { kind: "wait" };
  const count = Math.max(...clips.map((clip) => clip.group.count));
  const present = new Set(clips.map((clip) => clip.group.index));
  const missing = Array.from({ length: count }, (_, index) => index).filter(
    (index) => !present.has(index),
  );
  const newest = Math.max(...clips.map((clip) => clip.receivedAt));
  if (missing.length > 0 && now - newest < waitMs) return { kind: "wait" };
  return { kind: "ready", clips, missing };
}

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
  /** The sound's length; trims are measured on it. */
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

async function probeClip(path: string): Promise<ClipProbe> {
  let stdout: string;
  try {
    ({ stdout } = await exec(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration:stream_side_data=rotation",
        "-of",
        "json",
        NodePath.resolve(path),
      ],
      { windowsHide: true },
    ));
  } catch {
    throw new Error("ffprobe could not read a clip.");
  }
  const parsed = JSON.parse(stdout) as {
    streams?: ReadonlyArray<ProbeStream>;
    format?: { duration?: string };
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");
  if (!video || !audio) throw new Error("A clip has no picture or no sound to join.");
  const duration = Number(audio.duration ?? parsed.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("A clip has no length.");
  const rotation = video.side_data_list?.find(
    (item) => typeof item.rotation === "number",
  )?.rotation;
  const turned = Math.abs((rotation ?? 0) % 180) === 90;
  const width = Number(video.width);
  const height = Number(video.height);
  return {
    duration,
    width: turned ? height : width,
    height: turned ? width : height,
    format: [
      video.codec_name,
      video.width,
      video.height,
      video.pix_fmt,
      video.r_frame_rate,
      rotation ?? 0,
      audio.codec_name,
      audio.sample_rate,
      audio.channels,
    ].join("|"),
  };
}

async function measureGateDb(path: string): Promise<number> {
  try {
    const { stdout } = await exec(
      "ffmpeg",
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
      { windowsHide: true, maxBuffer: OUTPUT_BUFFER_BYTES },
    );
    return speechGateDb(parseRmsLevels(stdout)) ?? FALLBACK_GATE_DB;
  } catch {
    return FALLBACK_GATE_DB;
  }
}

async function keptRange(path: string, duration: number) {
  const gateDb = await measureGateDb(path);
  let stderr: string;
  try {
    ({ stderr } = await exec(
      "ffmpeg",
      [
        "-hide_banner",
        "-nostats",
        "-i",
        NodePath.resolve(path),
        "-vn",
        "-af",
        `silencedetect=noise=${gateDb.toFixed(1)}dB:d=${MIN_SILENCE_SEC}`,
        "-f",
        "null",
        "-",
      ],
      { windowsHide: true, maxBuffer: OUTPUT_BUFFER_BYTES },
    ));
  } catch {
    throw new Error("ffmpeg could not read a clip's sound.");
  }
  return edgeTrim(parseSilencedetect(stderr, duration), duration);
}

const seconds = (value: number) => value.toFixed(3);

/** One video and one sound chain per clip, cut to its kept range, then concatenated in order. */
function joinGraph(
  probes: ReadonlyArray<ClipProbe>,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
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
    chains.push(`[${index}:v:0]trim=${cut},setpts=PTS-STARTPTS${fit},setsar=1[v${index}]`);
    const fades = [
      index > 0 ? `,afade=t=in:st=0:d=${JOIN_FADE_SEC}` : "",
      index < last
        ? `,afade=t=out:st=${seconds(Math.max(0, range.end - range.start - JOIN_FADE_SEC))}:d=${JOIN_FADE_SEC}`
        : "",
    ].join("");
    chains.push(`[${index}:a:0]atrim=${cut},asetpts=PTS-STARTPTS${fades}[a${index}]`);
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
    ranges.push(await keptRange(clip, probe.duration));
  }
  const directory = NodePath.dirname(output);
  await NodeFSP.mkdir(directory, { recursive: true });
  const stamp = Date.now();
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
      await exec(
        "ffmpeg",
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
        { windowsHide: true, maxBuffer: OUTPUT_BUFFER_BYTES },
      );
    } else {
      await exec(
        "ffmpeg",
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
        { windowsHide: true, maxBuffer: OUTPUT_BUFFER_BYTES },
      );
    }
    await NodeFSP.rename(joining, output);
  } catch {
    throw new Error("ffmpeg could not join the clips.");
  } finally {
    await NodeFSP.rm(joining, { force: true });
    await NodeFSP.rm(list, { force: true });
  }
}
