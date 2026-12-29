// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- local media and ffmpeg adapter.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { CameraCaptionStyle, type CameraTakeRecord } from "@t3tools/contracts/cameraTakes";
import * as Schema from "effect/Schema";

import { burnCaptioned } from "./burn.ts";
import { cutVideo, detectSilence, joinClips, keepSpeech, probeClip } from "./join.ts";
import { presentPlan, readPlan, rollbackPlan, savePlan } from "./plan.ts";
import { processTake } from "./pipeline.ts";
import { enhanceAudio, extractFrames, previewFile, renderPlan } from "./produce.ts";
import { normalizeKeep, retimeHooks, retimeSrt, type TimedText } from "./retime.ts";
import { parseJournalTake, readSidecar, writeSidecar } from "./sidecar.ts";
import { parseSrt, secToSrt, srtTimeToSeconds } from "./srt.ts";
import { transcribeVideo } from "./transcribe.ts";
import { cueWords, readWords, retimeWords, wordsPath, writeWords } from "./words.ts";

const FilePath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));
const Source = { source: Schema.optionalKey(FilePath) };
const Seconds = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 86400 }));
const RangeFields = { start: Seconds, end: Seconds };
const Range = Schema.Struct(RangeFields);
const Cue = Schema.Struct({
  ...RangeFields,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
});
const count = Schema.isMaxLength(500);
const Hook = Schema.Struct({
  ...RangeFields,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});
const Position = Schema.Number.check(Schema.isBetween({ minimum: 0.05, maximum: 0.95 }));
export const Probe = Schema.Struct(Source);
export const Transcribe = Schema.Struct({
  ...Source,
  refresh: Schema.optionalKey(Schema.Boolean),
  subtitles: Schema.optionalKey(FilePath),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export const Silence = Schema.Struct({
  ...Source,
  minSeconds: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: 0.05, maximum: 60 })),
  ),
  thresholdDb: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: -100, maximum: -1 })),
  ),
  pad: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 2 }))),
});
export const Cut = Schema.Struct({
  ...Source,
  keep: Schema.Array(Range).check(Schema.isMinLength(1), count),
});
export const Subtitles = Schema.Struct({
  ...Source,
  cues: Schema.optionalKey(
    Schema.Array(Cue).check(Schema.isMinLength(1), Schema.isMaxLength(5000)),
  ),
});
export const Burn = Schema.Struct({
  ...Source,
  subtitles: Schema.optionalKey(FilePath),
  style: Schema.optionalKey(CameraCaptionStyle),
  position: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: 0.05, maximum: 0.95 })),
  ),
  hook: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export const Join = Schema.Struct({
  clips: Schema.Array(FilePath).check(Schema.isMinLength(2), Schema.isMaxLength(32)),
});
export const Retime = Schema.Struct({
  ...Source,
  keep: Schema.Array(Range).check(Schema.isMinLength(1), count),
  subtitles: Schema.optionalKey(FilePath),
  hooks: Schema.optionalKey(Schema.Array(Hook).check(Schema.isMaxLength(20))),
});
export const AudioEnhance = Schema.Struct({
  ...Source,
  denoise: Schema.optionalKey(Schema.Boolean),
  loudness: Schema.optionalKey(Schema.Boolean),
});
export const Preview = Schema.Struct(Source);
export const Frames = Schema.Struct({
  ...Source,
  times: Schema.optionalKey(
    Schema.Array(Seconds).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  ),
  count: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 }))),
});
export const Render = Schema.Struct(Source);
export const Plan = Schema.Struct({
  ...Source,
  keep: Schema.optionalKey(Schema.Array(Range).check(count)),
  subtitles: Schema.optionalKey(FilePath),
  clearSubtitles: Schema.optionalKey(Schema.Boolean),
  timed: Schema.optionalKey(Schema.Literals(["source", "output"])),
  hooks: Schema.optionalKey(Schema.Array(Hook).check(Schema.isMaxLength(20))),
  denoise: Schema.optionalKey(Schema.Boolean),
  loudness: Schema.optionalKey(Schema.Boolean),
  style: Schema.optionalKey(CameraCaptionStyle),
  position: Schema.optionalKey(Position),
  rollback: Schema.optionalKey(Schema.Boolean),
});

export type VideoRequest =
  | ({ op: "probe" } & typeof Probe.Type)
  | ({ op: "transcribe" } & typeof Transcribe.Type)
  | ({ op: "silence" } & typeof Silence.Type)
  | ({ op: "cut" } & typeof Cut.Type)
  | ({ op: "subtitles" } & typeof Subtitles.Type)
  | ({ op: "burn" } & typeof Burn.Type)
  | ({ op: "join" } & typeof Join.Type)
  | ({ op: "retime" } & typeof Retime.Type)
  | ({ op: "enhance" } & typeof AudioEnhance.Type)
  | ({ op: "preview" } & typeof Preview.Type)
  | ({ op: "frames" } & typeof Frames.Type)
  | ({ op: "render" } & typeof Render.Type)
  | ({ op: "plan" } & typeof Plan.Type);

export function mediaPath(file: string | undefined) {
  if (
    !file ||
    !NodePath.isAbsolute(file) ||
    !/\.(mp4|mov|mkv|webm|m4v|wav|mp3|flac|m4a|ogg|aac)$/iu.test(file)
  )
    throw new Error("An absolute media path is required.");
  return NodePath.resolve(file);
}

export function timedCues(srt: string) {
  return parseSrt(srt).map((cue) => ({
    start: srtTimeToSeconds(cue.startTime),
    end: srtTimeToSeconds(cue.endTime),
    text: cue.text,
  }));
}

// Divide long segments only for display, keeping the original SRT intact.
export function displayCues(srt: string, spoken: ReadonlyArray<TimedText> = []) {
  return timedCues(srt).flatMap((cue) => {
    const { start, end, text } = cue;
    const { words } = cueWords(cue, spoken);
    const parts = Math.min(
      words.length,
      Math.max(Math.ceil(words.length / 5), Math.ceil(text.length / 28)),
    );
    return Array.from({ length: parts }, (_, index) => {
      const first = Math.round((index * words.length) / parts);
      const after = Math.round(((index + 1) * words.length) / parts);
      return {
        start: index === 0 ? start : (words[first]?.start ?? start),
        end: words[after]?.start ?? end,
        text: words
          .slice(first, after)
          .map((word) => word.text)
          .join(" "),
      };
    });
  });
}

export function makeSrt(cues: ReadonlyArray<typeof Cue.Type>) {
  if (!cues.length) throw new Error("No subtitle cues.");
  return cues
    .map(({ start, end, text }, index) => {
      if (end <= start || !text.trim() || /\n\s*\n/u.test(text))
        throw new Error("Invalid subtitle cue.");
      return `${index + 1}\n${secToSrt(start)} --> ${secToSrt(end)}\n${text.trim()}\n`;
    })
    .join("\n");
}

async function readSubtitles(file: string) {
  if (!NodePath.isAbsolute(file) || !/\.srt$/iu.test(file))
    throw new Error("Expected an SRT file.");
  return NodeFSP.readFile(file, "utf8");
}

async function transcript(source: string, take: CameraTakeRecord | undefined, refresh: boolean) {
  const file = `${source}.srt`;
  if (take && source === take.path) {
    const status = await readSidecar(source);
    if (!refresh) {
      const saved = await NodeFSP.readFile(file, "utf8").catch(() => null);
      if (saved) return { file, srt: saved };
    }
    // The worker always returns to a take it began, however long that takes. A transcript saved
    // here meanwhile would replace its note and lose the edit.
    if (
      (status?.status === "transcribing" || status?.status === "rendering") &&
      (status.worker || Date.now() - status.updatedAt < 30 * 60_000)
    )
      return { status: "transcribing" as const };
    const journal = parseJournalTake(JSON.stringify(take));
    if (!journal) throw new Error("Invalid camera recording.");
    const result = await processTake(journal);
    if (result.status === "failed") throw new Error("Local transcription failed.");
    return { file, srt: await NodeFSP.readFile(file, "utf8") };
  }
  const path = NodePath.join(
    NodePath.dirname(source),
    `transcript-${NodeCrypto.randomBytes(16).toString("hex")}.srt`,
  );
  const srt = await transcribeVideo(source, wordsPath(path));
  await NodeFSP.writeFile(path, srt, { flag: "wx" });
  return { file: path, srt };
}

export async function runVideo(request: VideoRequest, take?: CameraTakeRecord) {
  const source = mediaPath(
    request.op === "join" ? request.clips[0] : (request.source ?? take?.path),
  );
  const folder = NodePath.dirname(take?.path ?? source);
  // The recording's name comes first, so its thread page can tell its edits from another take's.
  const original = take?.path ?? source;
  const output = NodePath.join(
    folder,
    `${NodePath.basename(original, NodePath.extname(original))}_${request.op === "preview" ? "preview" : "edit"}-${NodeCrypto.randomBytes(16).toString("hex")}.mp4`,
  );
  switch (request.op) {
    case "probe":
      return { source, ...(await probeClip(source, false)) };
    case "transcribe": {
      const saved = request.subtitles
        ? { file: request.subtitles, srt: await readSubtitles(request.subtitles) }
        : await transcript(source, take, request.refresh === true);
      if (!saved.srt) return { source, status: saved.status ?? "no-speech" };
      const all = timedCues(saved.srt);
      const offset = request.offset ?? 0;
      const spoken = await readWords(saved.file);
      const cues = all.slice(offset, offset + 80).map((cue) => {
        const { exact, words } = cueWords(cue, spoken);
        return { ...cue, ...(exact ? { words } : { estimatedWords: words }) };
      });
      return {
        source,
        subtitles: saved.file,
        cues,
        nextOffset: offset + cues.length < all.length ? offset + cues.length : null,
      };
    }
    case "silence": {
      const { duration } = await probeClip(source, false);
      const detected = await detectSilence(
        source,
        duration,
        request.minSeconds,
        request.thresholdDb,
      );
      return {
        source,
        duration,
        ...detected,
        keep: keepSpeech(detected.silences, duration, request.pad ?? 0.1),
      };
    }
    case "subtitles": {
      const spoken = await readWords(`${source}.srt`);
      const cues =
        request.cues ?? displayCues(await NodeFSP.readFile(`${source}.srt`, "utf8"), spoken);
      const subtitles = NodePath.join(
        folder,
        `subtitles-${NodeCrypto.randomBytes(16).toString("hex")}.srt`,
      );
      await NodeFSP.writeFile(subtitles, makeSrt(cues), { flag: "wx" });
      await writeWords(subtitles, spoken);
      return { subtitles, count: cues.length };
    }
    case "plan": {
      const changing =
        request.keep !== undefined ||
        request.subtitles !== undefined ||
        request.clearSubtitles === true ||
        request.timed !== undefined ||
        request.hooks !== undefined ||
        request.denoise !== undefined ||
        request.loudness !== undefined ||
        request.style !== undefined ||
        request.position !== undefined;
      const stored = request.rollback
        ? await rollbackPlan(source)
        : changing
          ? await savePlan(source, request)
          : await readPlan(source);
      return { source, plan: stored ? presentPlan(stored) : null };
    }
    case "retime": {
      let srt: string;
      if (request.subtitles) srt = await readSubtitles(request.subtitles);
      else {
        try {
          srt = await NodeFSP.readFile(`${source}.srt`, "utf8");
        } catch {
          throw new Error("The subtitle file is missing.");
        }
      }
      const retimed = retimeSrt(srt, request.keep);
      const hooks = retimeHooks(request.hooks ?? [], request.keep);
      if (!retimed.trim() && !hooks.length) throw new Error("Nothing survived the cuts.");
      const subtitles = NodePath.join(
        folder,
        `retimed-${NodeCrypto.randomBytes(16).toString("hex")}.srt`,
      );
      if (retimed.trim()) {
        await NodeFSP.writeFile(subtitles, retimed, { flag: "wx" });
        const spoken = await readWords(request.subtitles ?? `${source}.srt`);
        await writeWords(subtitles, retimeWords(spoken, normalizeKeep(request.keep)));
      }
      return { source, subtitles: retimed.trim() ? subtitles : null, hooks };
    }
    case "frames":
      return { source, frames: await extractFrames(source, folder, request) };
    case "preview": {
      try {
        const plan = await readPlan(source);
        if (plan) await renderPlan(output, plan, true);
        else await previewFile(source, output);
      } catch (error) {
        await NodeFSP.rm(output, { force: true });
        throw error;
      }
      return { source, output, preview: true };
    }
    case "cut":
    case "join":
    case "burn":
    case "enhance":
    case "render":
      break;
  }
  let timeline: Awaited<ReturnType<typeof cutVideo>> | undefined;
  try {
    if (request.op === "cut") {
      timeline = await cutVideo(source, output, request.keep);
    } else if (request.op === "join") {
      await joinClips(request.clips.map(mediaPath), output);
    } else if (request.op === "enhance") {
      await enhanceAudio(source, output, {
        denoise: request.denoise ?? true,
        loudness: request.loudness ?? true,
      });
    } else if (request.op === "render") {
      const plan = await readPlan(source);
      if (!plan) throw new Error("Save an edit plan first.");
      await renderPlan(output, plan, false);
    } else {
      const subtitles = request.subtitles ?? `${source}.srt`;
      const supplied = await readSubtitles(subtitles);
      const words = await readWords(subtitles);
      const srt =
        request.subtitles || request.style === "highlight"
          ? supplied
          : makeSrt(displayCues(supplied, words));
      if (!timedCues(srt).some((cue) => cue.text)) throw new Error("Empty subtitles.");
      await burnCaptioned(source, output, srt, request.hook ?? null, {
        style: request.style,
        position: request.position,
        words,
      });
    }
  } catch (error) {
    await NodeFSP.rm(output, { force: true });
    throw error;
  }
  if (take) {
    // The worker owns .t3edit.json. Finishing a late transcription must never replace an export.
    await writeSidecar(
      take.path,
      {
        version: 1,
        takeId: take.takeId,
        status: "ready",
        updatedAt: Date.now(),
        attempt: 1,
        outputPath: output,
        hook: request.op === "burn" ? (request.hook ?? null) : null,
        caption: null,
        error: null,
      },
      true,
    );
  }
  // An undefined field is not JSON, and the agent would get an error for a finished video.
  return { source, output, ...(timeline ? { timeline } : {}), availableInGallery: !!take };
}
