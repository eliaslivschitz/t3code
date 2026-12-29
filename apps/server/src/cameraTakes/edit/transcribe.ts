// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-random, effecttsgo/global-fetch -- Vibe runs its own local Whisper server.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { CameraTranscribeStep } from "@t3tools/contracts/cameraTakes";

import { isMediaTimeout, READ_TIMEOUT_MS, runFfmpeg } from "./mediaTool.ts";
import { parseWords, srtFromWords } from "./words.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

const local = process.env.LOCALAPPDATA ?? "";

/** The linked machine that transcribes for this one. Set it where Whisper must never run. */
export const transcriptionHost = () => process.env.T3CODE_TRANSCRIPTION_ENVIRONMENT_ID || undefined;

/** Writes the speech in `source` to `output` as mono Opus, small enough to send to another machine. */
export async function extractSpeech(source: string, output: string) {
  try {
    await runFfmpeg(
      ["-i", source, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "32k", output],
      { timeout: READ_TIMEOUT_MS },
    );
  } catch (cause) {
    if (isMediaTimeout(cause)) throw cause;
    throw new Error(
      cause instanceof Error && "code" in cause && cause.code === "ENOENT"
        ? "ffmpeg is not installed on this machine."
        : "ffmpeg could not read audio from this file.",
      { cause },
    );
  }
}

/**
 * Whisper with real word times when the video-studio skill's script can run here, else Vibe.
 * Only the first writes `wordsFile`, so an older one is removed.
 */
export async function transcribeVideo(
  videoPath: string,
  wordsFile?: string,
  language: CameraTranscribeStep["language"] = "auto",
): Promise<string> {
  if (transcriptionHost())
    throw new Error(
      "This machine does not transcribe. Pass the file to video_transcribe as source to run it on the linked machine.",
    );
  if (!wordsFile) return transcribeWithVibe(videoPath, language);
  await NodeFS.promises.rm(wordsFile, { force: true });
  const script =
    process.env.T3_TRANSCRIBE_SCRIPT ||
    NodePath.join(NodeOS.homedir(), ".t3", "skills", "video-studio", "scripts", "asr.py");
  if (NodeFS.existsSync(script)) {
    try {
      await exec(
        process.env.T3_PYTHON || "python",
        [script, videoPath, wordsFile, ...(language === "auto" ? [] : ["--language", language])],
        { windowsHide: true, timeout: 30 * 60_000 },
      );
      const srt = srtFromWords(
        parseWords(JSON.parse(await NodeFS.promises.readFile(wordsFile, "utf8"))),
      );
      if (srt) return srt;
    } catch {
      // Python or its model is missing; Vibe still gives a transcript.
    }
    await NodeFS.promises.rm(wordsFile, { force: true });
  }
  return transcribeWithVibe(videoPath, language);
}

async function transcribeWithVibe(
  videoPath: string,
  asked: CameraTranscribeStep["language"],
): Promise<string> {
  const vibeCliPath = process.env.VIBE_CLI_PATH || NodePath.join(local, "vibe", "vibe.exe");
  const modelPath =
    process.env.VIBE_MODEL_PATH ||
    NodePath.join(local, "github.com.thewh1teagle.vibe", "ggml-model.bin");
  const language = asked === "auto" ? process.env.CC_TRANSCRIBE_LANG || "he" : asked;
  // Older Vibe installations bundled the same server under the name sona.exe.
  const backend = ["vibe-server.exe", "sona.exe"]
    .map((exe) => NodePath.join(NodePath.dirname(vibeCliPath), exe))
    .find((candidate) => NodeFS.existsSync(candidate));
  if (!backend) throw new Error("The local Vibe server was not found.");
  if (!NodeFS.existsSync(modelPath)) throw new Error("Vibe's local Whisper model was not found.");

  const wav = NodePath.join(
    NodePath.dirname(videoPath),
    `temp_${NodeCrypto.randomBytes(16).toString("hex")}_audio.wav`,
  );
  try {
    await runFfmpeg(["-i", videoPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav, "-y"], {
      timeout: READ_TIMEOUT_MS,
    });
  } catch (cause) {
    await NodeFS.promises.rm(wav, { force: true });
    if (isMediaTimeout(cause)) throw cause;
    throw new Error("The take has no audio that can be transcribed.", { cause });
  }

  try {
    return await transcribeWav(backend, modelPath, wav, language);
  } finally {
    await NodeFS.promises.rm(wav, { force: true });
  }
}

function transcribeWav(
  backend: string,
  modelPath: string,
  wav: string,
  language: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const vibe = NodeChildProcess.spawn(backend, ["serve", modelPath, "--port", "0"], {
      windowsHide: true,
    });
    vibe.stderr.resume();
    const timeout = setTimeout(() => finish(new Error("Vibe timed out.")), 60 * 60_000);
    let finished = false;
    const finish = (error?: Error, text?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      vibe.kill();
      if (error) reject(error);
      else resolve(text ?? "");
    };
    vibe.stdout.on("data", (data: Buffer) => {
      const line = data.toString().trim();
      if (!line.includes('"status":"ready"')) return;
      let port = 0;
      try {
        port = Number(JSON.parse(line).port);
      } catch {
        finish(new Error("Vibe did not report a port."));
        return;
      }
      void requestSrt(port, wav, language).then(
        (text) => finish(undefined, text),
        (error: unknown) =>
          finish(error instanceof Error ? error : new Error("Transcription failed.")),
      );
    });
    vibe.on("error", () => finish(new Error("Vibe did not start.")));
    vibe.on("close", (code) => {
      if (!finished) finish(new Error(`Vibe stopped (${code ?? 0}).`));
    });
  });
}

async function requestSrt(port: number, wav: string, language: string): Promise<string> {
  const boundary = `----NodeFormBoundary${Math.random().toString(36).slice(2)}`;
  const fileData = await NodeFS.promises.readFile(wav);
  const fileName = NodePath.basename(wav);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: audio/wav\r\n\r\n`,
  );
  const tail = Buffer.from(
    `\r\n--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${language}` +
      `\r\n--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\nsrt` +
      `\r\n--${boundary}--\r\n`,
  );
  const response = await fetch(`http://127.0.0.1:${port}/v1/audio/transcriptions`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, fileData, tail]),
  });
  if (!response.ok) throw new Error("Vibe rejected the audio.");
  return response.text();
}
