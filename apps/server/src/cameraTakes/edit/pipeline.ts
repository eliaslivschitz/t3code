// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- local worker, outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import { readSidecar, writeSidecar, type EditSidecar, type JournalTake } from "./sidecar.ts";
import { parseSrt } from "./srt.ts";
import { transcribeVideo } from "./transcribe.ts";
import { wordsPath } from "./words.ts";

const MAX_ATTEMPTS = 2;
const STALE_MS = 30 * 60_000;

export async function saveTranscript(source: string, transcribe = transcribeVideo) {
  const file = `${source}.srt`;
  const srt = await transcribe(source, wordsPath(file));
  if (!parseSrt(srt).some((cue) => cue.text)) throw new Error("No speech was detected.");
  const tmp = `${file}.${NodeCrypto.randomBytes(16).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(tmp, srt);
    await NodeFSP.rename(tmp, file);
  } finally {
    await NodeFSP.rm(tmp, { force: true });
  }
  return srt;
}

export async function processTake(
  take: JournalTake,
  transcribe = transcribeVideo,
): Promise<EditSidecar> {
  const existing = await readSidecar(take.path);
  if (existing?.status === "ready" && existing.outputPath) {
    await saveTranscript(take.path, transcribe);
    return existing;
  }
  const save = async (status: EditSidecar["status"], error: string | null = null) => {
    const body: EditSidecar = {
      version: 1,
      hook: null,
      caption: null,
      outputPath: null,
      ...existing,
      takeId: take.takeId,
      status,
      error,
      updatedAt: Date.now(),
      attempt: (existing?.attempt ?? 0) + 1,
    };
    await writeSidecar(take.path, body);
    return body;
  };
  await save("transcribing");
  try {
    await saveTranscript(take.path, transcribe);
  } catch (cause) {
    return save(
      "failed",
      cause instanceof Error && !("code" in cause)
        ? cause.message.slice(0, 200)
        : "Could not save the transcript.",
    );
  }
  return save("transcribed");
}

/** A finished take, or one that already used its retries, leaves the queue. */
export function isSettled(existing: EditSidecar | null): boolean {
  if (!existing) return false;
  if (existing.status === "transcribed") return true;
  if (existing.status === "ready" && existing.outputPath) return true;
  return existing.status === "failed" && existing.attempt >= MAX_ATTEMPTS;
}

/** True when this take should be transcribed now. */
export function shouldProcess(existing: EditSidecar | null, now = Date.now()): boolean {
  if (!existing) return true;
  if (isSettled(existing)) return false;
  if (
    existing.status === "queued" ||
    existing.status === "transcribing" ||
    existing.status === "rendering"
  ) {
    return now - existing.updatedAt > STALE_MS;
  }
  return true;
}
