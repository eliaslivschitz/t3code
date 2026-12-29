// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- local worker, outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { CameraTakesSettings, CameraTakeStepRun } from "@t3tools/contracts/cameraTakes";

import { readSidecar, writeSidecar, type EditSidecar, type JournalTake } from "./sidecar.ts";
import { parseSrt } from "./srt.ts";
import { transcribeVideo } from "./transcribe.ts";
import { wordsPath } from "./words.ts";

export const MAX_ATTEMPTS = 2;
/** A take that takes the worker down with it more often than this is given up. */
const MAX_RESTARTS = 5;
const STALE_MS = 30 * 60_000;
export const NO_SPEECH = "No speech was detected.";

export const hasSpeech = (srt: string) => parseSrt(srt).some((cue) => cue.text);

export async function saveTranscript(take: JournalTake, transcribe = transcribeVideo) {
  const file = `${take.path}.srt`;
  const srt = await transcribe(take.path, wordsPath(file), take.steps.transcribe?.language);
  if (!hasSpeech(srt)) throw new Error(NO_SPEECH);
  const tmp = `${file}.${NodeCrypto.randomBytes(16).toString("hex")}.tmp`;
  try {
    await NodeFSP.writeFile(tmp, srt);
    await NodeFSP.rename(tmp, file);
  } finally {
    await NodeFSP.rm(tmp, { force: true });
  }
  return srt;
}

/** What a person reads about a failure. A system error names files and codes instead. */
export const failureText = (cause: unknown, fallback: string) =>
  cause instanceof Error && !("code" in cause) ? cause.message.slice(0, 200) : fallback;

const isRunning = ({ status }: EditSidecar) =>
  status === "queued" || status === "transcribing" || status === "rendering";

/** Only one worker holds the lock, so a step another worker left open died with it. */
const isInterrupted = (existing: EditSidecar, worker: string | undefined) =>
  isRunning(existing) && existing.worker !== undefined && existing.worker !== worker;

/** One try at a take. Every note keeps what earlier tries left there. */
export async function startAttempt(take: JournalTake, worker?: string) {
  const existing = await readSidecar(take.path);
  const interrupted = existing !== null && isInterrupted(existing, worker);
  const restarts = interrupted ? (existing.restarts ?? 0) + 1 : 0;
  const hopeless = restarts > MAX_RESTARTS;
  const attempt = hopeless ? MAX_ATTEMPTS : (existing?.attempt ?? 0) + (interrupted ? 0 : 1);
  let timeline = (existing?.timeline ?? []).filter((entry) => entry.ms !== null);
  const save = async (
    status: EditSidecar["status"],
    patch: { readonly error?: string | null; readonly outputPath?: string } = {},
  ) => {
    const body: EditSidecar = {
      version: 1,
      hook: null,
      caption: null,
      outputPath: null,
      ...existing,
      takeId: take.takeId,
      status,
      error: null,
      ...patch,
      updatedAt: Date.now(),
      attempt,
      timeline,
      worker,
      restarts,
    };
    await writeSidecar(take.path, body);
    return body;
  };
  /** Without a status the note stays as it is until something is saved after the step. */
  const step = async <A>(
    name: CameraTakeStepRun["step"],
    status: EditSidecar["status"] | null,
    work: () => Promise<A>,
  ) => {
    const startedAt = Date.now();
    const note = (end: Pick<CameraTakeStepRun, "ms" | "error">) => {
      timeline = [
        ...timeline.filter((entry) => entry.step !== name),
        { step: name, startedAt, ...end },
      ];
    };
    note({ ms: null });
    if (status) await save(status);
    try {
      const result = await work();
      note({ ms: Date.now() - startedAt });
      return result;
    } catch (cause) {
      note({ ms: Date.now() - startedAt, error: failureText(cause, "The step failed.") });
      throw cause;
    }
  };
  return { existing, attempt, hopeless, save, step };
}

/** The transcript alone. The server runs it too, for "transcribe again" and for the agent. */
export async function processTake(
  take: JournalTake,
  transcribe = transcribeVideo,
): Promise<EditSidecar> {
  const { existing, save, step } = await startAttempt(take);
  if (existing?.status === "ready" && existing.outputPath) {
    await step("transcribe", null, () => saveTranscript(take, transcribe));
    // An edit made without its words is made again with them.
    return existing.error ? save("transcribed") : existing;
  }
  try {
    await step("transcribe", "transcribing", () => saveTranscript(take, transcribe));
  } catch (cause) {
    return save("failed", { error: failureText(cause, "Could not save the transcript.") });
  }
  return save("transcribed");
}

export const cleansSound = ({ sound }: CameraTakesSettings) =>
  sound !== null && (sound.denoise || sound.loudness);

/** True when the take asked for a new video, so its transcript alone does not finish it. */
export const wantsEdit = (steps: CameraTakesSettings) =>
  steps.silence !== null ||
  cleansSound(steps) ||
  (steps.captions !== null && steps.transcribe !== null);

/** A finished take, or one that already used its retries, leaves the queue. */
export function isSettled(existing: EditSidecar | null, steps: CameraTakesSettings): boolean {
  if (!existing) return false;
  // The server writes it after the transcript alone, the worker once all the steps are behind it.
  if (existing.status === "transcribed") return existing.worker !== undefined || !wantsEdit(steps);
  if (existing.status === "ready" && existing.outputPath) return true;
  return existing.status === "failed" && existing.attempt >= MAX_ATTEMPTS;
}

/** True when this take should be worked on now. */
export function shouldProcess(
  existing: EditSidecar | null,
  steps: CameraTakesSettings,
  worker?: string,
  now = Date.now(),
): boolean {
  if (!existing) return true;
  if (isSettled(existing, steps)) return false;
  if (!isRunning(existing) || isInterrupted(existing, worker)) return true;
  return now - existing.updatedAt > STALE_MS;
}
