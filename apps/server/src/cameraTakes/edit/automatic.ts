// oxlint-disable effecttsgo/node-builtin-import -- local worker, outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { CameraSilenceStep } from "@t3tools/contracts/cameraTakes";

import { detectSilence, edgeTrim, keepSpeech, probeClip } from "./join.ts";
import {
  cleansSound,
  failureText,
  hasSpeech,
  MAX_ATTEMPTS,
  NO_SPEECH,
  saveTranscript,
  startAttempt,
  wantsEdit,
} from "./pipeline.ts";
import { newPlan, readPlan, savePlan, type PlanPatch } from "./plan.ts";
import { renderPlan } from "./produce.ts";
import { renameWhenFree, type EditSidecar, type JournalTake } from "./sidecar.ts";
import { transcribeVideo, transcriptionHost } from "./transcribe.ts";
import { displayCues, makeSrt } from "./video.ts";
import { readWords, writeWords } from "./words.ts";

/**
 * Every step the take arrived with: words from the original, then one encode that cuts, cleans and
 * captions. Only the worker runs it; an encode in the server would block the agents' video tools.
 */
export async function runSteps(
  take: JournalTake,
  worker: string,
  transcribe = transcribeVideo,
): Promise<EditSidecar> {
  const { path, steps } = take;
  const { attempt, hopeless, save, step } = await startAttempt(take, worker);
  if (hopeless) return save("failed", { error: "The computer stopped in the middle every time." });
  let doing = "transcript";
  try {
    const edits = wantsEdit(steps);
    const duration = edits ? await editableDuration(path) : 0;
    let transcript = "";
    let error: string | null = null;
    if (steps.transcribe) {
      transcript = await NodeFSP.readFile(`${path}.srt`, "utf8").catch(() => "");
      if (!hasSpeech(transcript)) {
        try {
          transcript = await step("transcribe", "transcribing", () =>
            saveTranscript(take, transcribe),
          );
        } catch (cause) {
          transcript = "";
          // Where Whisper never runs that is no failure: the agent asks the linked machine for them.
          if (!transcriptionHost()) {
            error = failureText(cause, "Could not save the transcript.");
            // The other steps do not need words, but a transcriber that broke once gets its retry.
            if (!edits || (error !== NO_SPEECH && attempt < MAX_ATTEMPTS))
              return await save("failed", { error });
          }
        }
      }
    }
    const { silence, sound, captions } = steps;
    const captioned = captions && transcript ? captions : null;
    doing = "edit";
    const keep = silence
      ? await step("silence", "rendering", () => speechRanges(path, duration, silence))
      : [];
    // An encode that changes nothing would only be a second copy of the video.
    if (!keep.length && !cleansSound(steps) && !captioned)
      return await save(error ? "failed" : "transcribed", { error });

    const patch: PlanPatch = {
      ...(silence ? { keep } : {}),
      ...(captioned
        ? {
            // Highlight groups the words by itself, from the raw lines.
            subtitles:
              captioned.style === "highlight"
                ? `${path}.srt`
                : await saveCaptions(path, transcript),
            style: captioned.style,
            ...(captioned.position === null ? {} : { position: captioned.position }),
          }
        : {}),
      ...sound,
    };
    // The agent continues from this plan. A plan that is already there is its own work, and an edit
    // that waits for its words is not the one to continue from.
    const final = error === null || error === NO_SPEECH;
    if (final && !(await readPlan(path))) await savePlan(path, patch);
    const outputPath = editedPath(take, patch);
    await step("render", "rendering", () => render(take, outputPath, patch));
    return await save("ready", { outputPath, error });
  } catch (cause) {
    return save("failed", { error: failureText(cause, `Could not save the ${doing}.`) });
  }
}

async function editableDuration(path: string) {
  const { duration, audioCodec } = await probeClip(path, false);
  if (!audioCodec) throw new Error("This video has no sound, so it was not edited.");
  return duration;
}

/** Empty when there is nothing to cut, which a plan reads as "keep everything". */
async function speechRanges(path: string, duration: number, silence: CameraSilenceStep) {
  const { silences } = await detectSilence(path, duration, silence.minSeconds);
  const keep =
    silence.mode === "edges"
      ? [edgeTrim(silences, duration)]
      : keepSpeech(silences, duration, silence.pad);
  const whole = keep.length === 1 && keep[0]?.start === 0 && keep[0].end >= duration;
  return whole ? [] : keep;
}

async function saveCaptions(path: string, transcript: string) {
  const words = await readWords(`${path}.srt`);
  const file = `${path}.captions.srt`;
  const cues = displayCues(transcript, words).filter((cue) => cue.end > cue.start && cue.text);
  await NodeFSP.writeFile(file, makeSrt(cues));
  await writeWords(file, words);
  return file;
}

/** The same name for the same edit, so a crash after the encode never makes a second copy. */
function editedPath({ takeId, path }: JournalTake, patch: PlanPatch) {
  const edit = NodeCrypto.createHash("sha256").update(JSON.stringify([takeId, patch]));
  return path.replace(/\.mp4$/iu, `_edit-${edit.digest("hex").slice(0, 32)}.mp4`);
}

/** Encodes in a folder of its own, so the finished name only ever holds a whole video. */
async function render(take: JournalTake, output: string, patch: PlanPatch) {
  if (await NodeFSP.stat(output).catch(() => null)) return;
  const folder = NodePath.join(NodePath.dirname(take.path), `._edit_${take.takeId}`);
  const clean = () => NodeFSP.rm(folder, { recursive: true, force: true, maxRetries: 10 });
  await clean();
  await NodeFSP.mkdir(folder);
  try {
    const file = NodePath.join(folder, "edit.mp4");
    await renderPlan(file, newPlan(take.path, patch), false);
    await renameWhenFree(file, output);
  } finally {
    // The video is safe by now; a folder that cannot be removed is not worth another encode.
    await clean().catch(() => {});
  }
}
