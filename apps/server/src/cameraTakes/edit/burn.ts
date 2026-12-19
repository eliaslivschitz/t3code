// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg burns the captions. Effect has no video API.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { parseSrt, secToSrt, srtTimeToSeconds } from "./srt.ts";
import { captionStyleFor, DEFAULT_HOOK_STYLE, styleToAss, type TextStyle } from "./textStyle.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

export async function burnCaptioned(
  input: string,
  output: string,
  captionsSrt: string,
  hookText: string | null,
  captionStyle: TextStyle = captionStyleFor(),
): Promise<void> {
  const directory = NodePath.dirname(output);
  await NodeFSP.mkdir(directory, { recursive: true });
  const stamped = NodePath.join(
    directory,
    `._caption_${NodeCrypto.randomBytes(16).toString("hex")}.mp4`,
  );
  try {
    await burnSrt(input, stamped, captionsSrt, captionStyle);
    const hook = hookText?.trim();
    if (!hook) {
      await NodeFSP.rename(stamped, output);
      return;
    }
    const hookSrt = `1\n${secToSrt(0)} --> ${secToSrt(3)}\n${hook}\n`;
    await burnSrt(stamped, output, hookSrt, DEFAULT_HOOK_STYLE);
  } finally {
    await NodeFSP.rm(stamped, { force: true });
  }
}

async function burnSrt(
  input: string,
  output: string,
  srt: string,
  style: TextStyle,
): Promise<void> {
  const directory = NodePath.dirname(output);
  const dims = await probeDims(input);
  const events = parseSrt(srt)
    .filter((entry) => entry.text.trim().length > 0)
    .map((entry) => ({
      start: srtTimeToSeconds(entry.startTime),
      end: srtTimeToSeconds(entry.endTime),
      text: entry.text,
    }));
  const assName = `._burn_${NodeCrypto.randomBytes(16).toString("hex")}.ass`;
  await NodeFSP.writeFile(
    NodePath.join(directory, assName),
    styleToAss({ style, dims, events }),
    "utf8",
  );
  try {
    await exec(
      "ffmpeg",
      [
        "-y",
        "-i",
        NodePath.resolve(input),
        "-vf",
        `ass=${assName}`,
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
        "-movflags",
        "+faststart",
        "-c:a",
        "copy",
        NodePath.resolve(output),
      ],
      { cwd: directory, windowsHide: true },
    );
  } catch {
    throw new Error("ffmpeg could not burn the captions.");
  } finally {
    await NodeFSP.rm(NodePath.join(directory, assName), { force: true });
  }
}

async function probeDims(input: string): Promise<{ w: number; h: number }> {
  const { stdout } = await exec(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:stream_tags=rotate:stream_side_data=rotation",
      "-of",
      "json",
      NodePath.resolve(input),
    ],
    { windowsHide: true },
  );
  const stream = JSON.parse(stdout)?.streams?.[0] as
    | {
        width?: number;
        height?: number;
        tags?: { rotate?: string };
        side_data_list?: Array<{ rotation?: number }>;
      }
    | undefined;
  let w = Number(stream?.width);
  let h = Number(stream?.height);
  if (!w || !h) throw new Error("ffprobe could not read the video size.");
  const side = stream?.side_data_list?.find((item) => typeof item.rotation === "number");
  const rotation = side ? Number(side.rotation) : parseInt(stream?.tags?.rotate ?? "0", 10) || 0;
  if (Math.abs(rotation % 180) === 90) [w, h] = [h, w];
  return { w, h };
}
