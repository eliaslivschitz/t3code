// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg and ffprobe run outside Effect here.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import * as Schema from "effect/Schema";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const MINUTE_MS = 60_000;
/** Node refuses a longer timer, and one that is not a whole number. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** ffprobe only reads headers, which takes seconds even on a busy machine. */
const PROBE_TIMEOUT_MS = 5 * MINUTE_MS;
/** For reading sound or copying streams: the disk sets the pace, minutes for hours of 4K. */
export const READ_TIMEOUT_MS = 60 * MINUTE_MS;
const UNKNOWN_LENGTH_TIMEOUT_MS = 12 * 60 * MINUTE_MS;

/** A media tool ran past its limit and was killed. */
class MediaTimeoutError extends Schema.TaggedError<MediaTimeoutError>()("MediaTimeoutError", {
  program: Schema.String,
  timeoutMs: Schema.Number,
}) {
  override get message(): string {
    return `${this.program} was stopped after ${Math.round(this.timeoutMs / MINUTE_MS)} minutes.`;
  }
}

export const isMediaTimeout = Schema.is(MediaTimeoutError);

/**
 * On a busy machine a 4K encode takes 20 times the video's own length. This allows 60 times, and
 * never less than half an hour.
 */
export const encodeTimeoutMs = (seconds: number) =>
  Number.isFinite(seconds)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(30 * MINUTE_MS, Math.ceil(seconds) * MINUTE_MS))
    : UNKNOWN_LENGTH_TIMEOUT_MS;

async function run(
  program: "ffmpeg" | "ffprobe",
  args: ReadonlyArray<string>,
  options: NodeChildProcess.ExecFileOptions & { readonly timeout: number },
) {
  try {
    // A stuck ffmpeg can ignore SIGTERM.
    const { stdout, stderr } = await execFile(program, args, {
      ...options,
      encoding: "utf8",
      windowsHide: true,
      killSignal: "SIGKILL",
    });
    return { stdout, stderr };
  } catch (cause) {
    // Node also kills a child that prints too much, and then sets `code`.
    if (
      cause instanceof Error &&
      "killed" in cause &&
      cause.killed &&
      !("code" in cause && cause.code)
    )
      throw new MediaTimeoutError({ program, timeoutMs: options.timeout });
    throw cause;
  }
}

/** `-nostdin`, as ffmpeg otherwise waits for an answer nobody can type. */
export const runFfmpeg = (
  args: ReadonlyArray<string>,
  options: NodeChildProcess.ExecFileOptions & { readonly timeout: number },
) => run("ffmpeg", ["-nostdin", ...args], options);

export const runFfprobe = (args: ReadonlyArray<string>) =>
  run("ffprobe", args, { timeout: PROBE_TIMEOUT_MS });
