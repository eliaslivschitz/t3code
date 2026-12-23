// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg renders, previews and grabs frames. Effect has no video API.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { keptTimeline, probeClip } from "./join.ts";
import type { EditPlan } from "./plan.ts";
import { captionFilter } from "./captionFilter.ts";
import { parseSrt, secToSrt } from "./srt.ts";
import { normalizeKeep, retimeHooks, retimeSrt } from "./retime.ts";
import { readWords, retimeWords } from "./words.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const PREVIEW_LONG_SIDE = 640;
/** Node refuses a longer timer, and one that is not a whole number. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export async function enhanceAudio(
  source: string,
  output: string,
  options: { readonly denoise: boolean; readonly loudness: boolean },
): Promise<void> {
  await probeClip(source);
  const filter = audioFilter(options.denoise, options.loudness);
  if (!filter) throw new Error("Choose denoise, loudness, or both.");
  try {
    await exec(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-loglevel",
        "error",
        "-i",
        source,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-c:v",
        "copy",
        "-af",
        filter,
        ...audioEncode(false),
        output,
      ],
      { windowsHide: true, timeout: 30 * 60_000 },
    );
  } catch {
    throw new Error("ffmpeg could not clean the audio.");
  }
}

export async function previewFile(source: string, output: string): Promise<void> {
  const probe = await probeClip(source, false);
  const scale = previewScale(probe.width, probe.height);
  try {
    await exec(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-loglevel",
        "error",
        "-i",
        source,
        ...(scale ? ["-vf", `scale=${scale}`] : []),
        ...videoEncode(true),
        ...audioEncode(true),
        output,
      ],
      { windowsHide: true, timeout: 30 * 60_000 },
    );
  } catch {
    throw new Error("ffmpeg could not make a preview.");
  }
}

export async function extractFrames(
  source: string,
  folder: string,
  request: { readonly times?: ReadonlyArray<number>; readonly count?: number },
): Promise<Array<{ readonly time: number; readonly file: string }>> {
  const probe = await probeClip(source, false);
  const times = (
    request.times?.length ? request.times : evenTimes(probe.duration, request.count ?? 6)
  ).slice(0, 12);
  if (!times.length) throw new Error("No frames were requested.");
  const directory = NodePath.join(folder, `frames-${NodeCrypto.randomBytes(16).toString("hex")}`);
  await NodeFSP.mkdir(directory, { recursive: true });
  const frames: Array<{ time: number; file: string }> = [];
  for (const [index, time] of times.entries()) {
    const at = Math.min(Math.max(0, time), Math.max(0, probe.duration - 0.04));
    const file = NodePath.join(directory, `${String(index + 1).padStart(2, "0")}.jpg`);
    try {
      await exec(
        "ffmpeg",
        ["-y", "-ss", at.toFixed(3), "-i", source, "-frames:v", "1", "-q:v", "3", file],
        { windowsHide: true, timeout: 60_000 },
      );
    } catch {
      throw new Error("ffmpeg could not grab a frame.");
    }
    frames.push({ time: at, file });
  }
  return frames;
}

/** One encode of the saved plan. Subtitles on the source timeline are retimed through `keep`. */
export async function renderPlan(output: string, plan: EditPlan, preview: boolean): Promise<void> {
  const probe = await probeClip(plan.source);
  const keep = plan.keep ?? [{ start: 0, end: probe.duration }];
  const subtitles = await readSubtitles(plan.subtitles);
  const onOutput = plan.timed === "output";
  const srt = !subtitles || onOutput || !plan.keep ? subtitles : retimeSrt(subtitles, plan.keep);
  const hooks = onOutput || !plan.keep ? plan.hooks : retimeHooks(plan.hooks, plan.keep);
  const whole =
    !plan.keep && !srt.trim() && !hooks.length && !plan.denoise && !plan.loudness && !preview;
  if (whole) {
    await NodeFSP.copyFile(plan.source, output);
    return;
  }
  const directory = NodePath.dirname(output);
  const stamp = NodeCrypto.randomBytes(16).toString("hex");
  const temps: Array<string> = [];
  const script = NodePath.join(directory, `._render_${stamp}.filters`);
  temps.push(script);
  const caption = (
    name: string,
    srt: string,
    look: Pick<Parameters<typeof captionFilter>[0], "style" | "position" | "words">,
  ) => {
    const fileName = `._${name}_${stamp}.ass`;
    temps.push(NodePath.join(directory, fileName));
    return captionFilter({
      ...look,
      directory,
      fileName,
      dims: { w: probe.width, h: probe.height },
      srt,
    });
  };
  try {
    const videoFilters: Array<string> = [];
    if (srt.trim() && parseSrt(srt).some((cue) => cue.text.trim())) {
      const words = plan.subtitles ? await readWords(plan.subtitles) : [];
      videoFilters.push(
        await caption("captions", srt, {
          style: plan.style,
          position: plan.position,
          words: onOutput || !plan.keep ? words : retimeWords(words, normalizeKeep(plan.keep)),
        }),
      );
    }
    if (hooks.length) {
      const hookSrt = hooks
        .map(
          (hook, index) =>
            `${index + 1}\n${secToSrt(hook.start)} --> ${secToSrt(hook.end)}\n${hook.text.replaceAll("\n", " ")}`,
        )
        .join("\n\n");
      videoFilters.push(await caption("hooks", `${hookSrt}\n`, { style: "hook" }));
    }
    if (preview) {
      const scale = previewScale(probe.width, probe.height);
      if (scale) videoFilters.push(`scale=${scale}`);
    }
    const audio = audioFilter(plan.denoise, plan.loudness);
    await NodeFSP.writeFile(
      script,
      cutGraph(keptTimeline(keep, probe.duration), videoFilters, audio),
    );
    await exec(
      "ffmpeg",
      [
        "-y",
        "-nostdin",
        "-loglevel",
        "error",
        "-i",
        plan.source,
        "-filter_complex_script",
        script,
        "-map",
        "[v]",
        "-map",
        "[a]",
        ...videoEncode(preview),
        ...audioEncode(preview),
        output,
      ],
      // On a busy machine 4K takes 20 times its own length, so the limit grows with the video.
      {
        cwd: directory,
        windowsHide: true,
        timeout: Math.min(
          MAX_TIMEOUT_MS,
          Math.max(30 * 60_000, Math.ceil(probe.duration) * 60_000),
        ),
      },
    );
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid cut range.") throw error;
    if (error instanceof Error && error.message === "There is nothing to keep.") throw error;
    throw new Error(
      preview ? "ffmpeg could not make a preview." : "ffmpeg could not render the edit.",
      { cause: error },
    );
  } finally {
    await Promise.all(
      temps.map((file) =>
        NodeFSP.rm(file, { force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}),
      ),
    );
  }
}

function cutGraph(
  ranges: ReadonlyArray<{ start: number; end: number }>,
  videoFilters: ReadonlyArray<string>,
  audio: string,
): string {
  const lines: Array<string> = [];
  const pairs: Array<string> = [];
  ranges.forEach((range, index) => {
    const cut = `start=${range.start.toFixed(3)}:end=${range.end.toFixed(3)}`;
    lines.push(`[0:v:0]trim=${cut},setpts=PTS-STARTPTS,setsar=1[v${index}]`);
    lines.push(`[0:a:0]atrim=${cut},asetpts=PTS-STARTPTS[a${index}]`);
    pairs.push(`[v${index}][a${index}]`);
  });
  const videoIn = videoFilters.length ? "vc" : "v";
  lines.push(`${pairs.join("")}concat=n=${ranges.length}:v=1:a=1[${videoIn}][ac]`);
  let video = videoIn;
  videoFilters.forEach((filter, index) => {
    const next = index === videoFilters.length - 1 ? "v" : `vf${index}`;
    lines.push(`[${video}]${filter}[${next}]`);
    video = next;
  });
  lines.push(audio ? `[ac]${audio}[a]` : "[ac]anull[a]");
  return lines.join(";");
}

function audioFilter(denoise: boolean, loudness: boolean): string {
  const filters: Array<string> = [];
  if (denoise) filters.push("afftdn=nr=12:nf=-25");
  if (loudness) filters.push("loudnorm=I=-16:TP=-1.5:LRA=11");
  return filters.join(",");
}

function evenTimes(duration: number, count: number): Array<number> {
  const total = Math.min(12, Math.max(1, count));
  return Array.from({ length: total }, (_, index) => ((index + 0.5) / total) * duration);
}

function previewScale(width: number, height: number): string | null {
  const longSide = Math.max(width, height);
  if (!longSide || longSide <= PREVIEW_LONG_SIDE) return null;
  const scale = PREVIEW_LONG_SIDE / longSide;
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return `${even(width)}:${even(height)}`;
}

function videoEncode(preview: boolean): Array<string> {
  return preview
    ? [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "30",
        "-pix_fmt",
        "yuv420p",
        "-fps_mode",
        "passthrough",
      ]
    : [
        "-c:v",
        "libx264",
        "-preset",
        process.env.CC_RENDER_PRESET || "medium",
        "-crf",
        process.env.CC_RENDER_CRF || "16",
        "-pix_fmt",
        "yuv420p",
        "-fps_mode",
        "passthrough",
      ];
}

function audioEncode(preview: boolean): Array<string> {
  return ["-c:a", "aac", "-b:a", preview ? "96k" : "128k", "-movflags", "+faststart"];
}

async function readSubtitles(file: string | null): Promise<string> {
  if (!file) return "";
  try {
    return await NodeFSP.readFile(file, "utf8");
  } catch {
    throw new Error("The subtitle file is missing.");
  }
}
