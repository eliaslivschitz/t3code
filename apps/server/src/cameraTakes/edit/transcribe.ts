// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-random, effecttsgo/global-fetch -- local Whisper is a CLI beside ffmpeg, not an Effect service.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

const DEFAULT_VIBE_CLI = "C:\\Users\\elias\\AppData\\Local\\vibe\\vibe.exe";
const DEFAULT_VIBE_MODEL =
  "C:\\Users\\elias\\AppData\\Local\\github.com.thewh1teagle.vibe\\ggml-model.bin";

export async function transcribeVideo(videoPath: string): Promise<string> {
  const vibeCliPath = process.env.VIBE_CLI_PATH || DEFAULT_VIBE_CLI;
  const modelPath = process.env.VIBE_MODEL_PATH || DEFAULT_VIBE_MODEL;
  const language = process.env.CC_TRANSCRIBE_LANG || "he";
  const backend =
    ["sona.exe", "vibe-server.exe"]
      .map((exe) => NodePath.join(NodePath.dirname(vibeCliPath), exe))
      .find((candidate) => NodeFS.existsSync(candidate)) ??
    NodePath.join(NodePath.dirname(vibeCliPath), "sona.exe");
  if (!NodeFS.existsSync(backend)) throw new Error("The local Whisper program was not found.");
  if (!NodeFS.existsSync(modelPath)) throw new Error("The Whisper model was not found.");

  const wav = NodePath.join(NodePath.dirname(videoPath), `temp_${Date.now()}_audio.wav`);
  try {
    await exec(
      "ffmpeg",
      ["-i", videoPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav, "-y"],
      { windowsHide: true },
    );
  } catch {
    throw new Error("The take has no audio that can be transcribed.");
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
    const sona = NodeChildProcess.spawn(backend, ["serve", modelPath, "--port", "0"], {
      windowsHide: true,
    });
    let finished = false;
    const finish = (error?: Error, text?: string) => {
      if (finished) return;
      finished = true;
      sona.kill();
      if (error) reject(error);
      else resolve(text ?? "");
    };
    sona.stdout.on("data", (data: Buffer) => {
      const line = data.toString().trim();
      if (!line.includes('"status":"ready"')) return;
      let port = 0;
      try {
        port = Number(JSON.parse(line).port);
      } catch {
        finish(new Error("Whisper did not report a port."));
        return;
      }
      void requestSrt(port, wav, language).then(
        (text) => finish(undefined, text),
        (error: unknown) =>
          finish(error instanceof Error ? error : new Error("Transcription failed.")),
      );
    });
    sona.on("error", () => finish(new Error("Whisper did not start.")));
    sona.on("close", (code) => {
      if (!finished) finish(new Error(`Whisper stopped (${code ?? 0}).`));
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
  if (!response.ok) throw new Error("Whisper rejected the audio.");
  return response.text();
}
