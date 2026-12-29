// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg burns the captions. Effect has no video API.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { captionFilter } from "./captionFilter.ts";
import { isMediaTimeout, encodeTimeoutMs, runFfmpeg, runFfprobe } from "./mediaTool.ts";
import type { TimedText } from "./retime.ts";
import { secToSrt } from "./srt.ts";

export async function burnCaptioned(
  input: string,
  output: string,
  captionsSrt: string,
  hookText: string | null,
  caption: {
    readonly style?: string | undefined;
    readonly position?: number | undefined;
    readonly words?: ReadonlyArray<TimedText> | undefined;
  } = {},
): Promise<void> {
  const directory = NodePath.dirname(output);
  await NodeFSP.mkdir(directory, { recursive: true });
  const stamped = NodePath.join(
    directory,
    `._caption_${NodeCrypto.randomBytes(16).toString("hex")}.mp4`,
  );
  try {
    await burnSrt(input, stamped, captionsSrt, caption);
    const hook = hookText?.trim();
    if (!hook) {
      await NodeFSP.rename(stamped, output);
      return;
    }
    const hookSrt = `1\n${secToSrt(0)} --> ${secToSrt(3)}\n${hook}\n`;
    await burnSrt(stamped, output, hookSrt, { style: "hook" });
  } finally {
    await NodeFSP.rm(stamped, { force: true });
  }
}

async function burnSrt(
  input: string,
  output: string,
  srt: string,
  caption: NonNullable<Parameters<typeof burnCaptioned>[4]>,
): Promise<void> {
  const directory = NodePath.dirname(output);
  const { duration, ...dims } = await probeVideo(input);
  const assName = `._burn_${NodeCrypto.randomBytes(16).toString("hex")}.ass`;
  const filter = await captionFilter({
    ...caption,
    directory,
    fileName: assName,
    dims,
    srt,
    style: caption.style ?? "classic",
  });
  try {
    await runFfmpeg(
      [
        "-y",
        "-i",
        NodePath.resolve(input),
        "-vf",
        filter,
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
      { cwd: directory, timeout: encodeTimeoutMs(duration) },
    );
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    throw new Error("ffmpeg could not burn the captions.", { cause });
  } finally {
    await NodeFSP.rm(NodePath.join(directory, assName), { force: true });
  }
}

async function probeVideo(input: string): Promise<{ w: number; h: number; duration: number }> {
  const { stdout } = await runFfprobe([
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "format=duration:stream=width,height:stream_tags=rotate:stream_side_data=rotation",
    "-of",
    "json",
    NodePath.resolve(input),
  ]);
  const parsed = JSON.parse(stdout);
  const stream = parsed?.streams?.[0] as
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
  return { w, h, duration: Number(parsed?.format?.duration) };
}
