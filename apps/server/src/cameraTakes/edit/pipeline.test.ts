// oxlint-disable effecttsgo/node-builtin-import -- the edit pipeline writes notes beside real files and runs ffmpeg.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DEFAULT_CAMERA_TAKES_SETTINGS as defaults,
  type CameraTakeRecord,
} from "@t3tools/contracts/cameraTakes";
import { describe, expect, it, vi } from "@effect/vitest";

import { edgeTrim, joinClips, keepSpeech, parseSilencedetect } from "./join.ts";
import { isSettled, processTake, shouldProcess } from "./pipeline.ts";
import { readSidecar, type EditSidecar, type JournalTake } from "./sidecar.ts";
import { styleToAss, captionStyleFor } from "./textStyle.ts";
import { transcribeVideo } from "./transcribe.ts";
import { displayCues, runVideo, timedCues } from "./video.ts";
import { cueWords } from "./words.ts";

const base = {
  version: 1 as const,
  takeId: "take-1",
  hook: null,
  caption: null,
  outputPath: null,
  error: null,
  updatedAt: 1_000,
  attempt: 1,
};

function sidecar(patch: Partial<EditSidecar>): EditSidecar {
  return { ...base, status: "transcribing", ...patch };
}

const folder = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-camera-edit-"));

function take(directory: string, takeId: string, patch: Partial<JournalTake> = {}): JournalTake {
  return {
    takeId,
    path: NodePath.join(directory, `${takeId}.mp4`),
    fileName: `${takeId}.mp4`,
    capturedAt: 1_000,
    sizeBytes: 1,
    durationMs: 1_000,
    receivedAt: 10_000,
    group: null,
    steps: defaults,
    ...patch,
  };
}

const clip = (directory: string, index: number, receivedAt = 10_000) =>
  take(directory, `clip-${index}`, {
    group: { id: "group-1", index, count: 3 },
    capturedAt: 1_000 + index,
    receivedAt,
  });

describe("camera edit queue", () => {
  it("retries a failed take once and keeps a fresh transcription in place", () => {
    expect(shouldProcess(null, defaults)).toBe(true);
    expect(isSettled(null, defaults)).toBe(false);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 1 }), defaults)).toBe(true);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 2 }), defaults)).toBe(false);
    expect(isSettled(sidecar({ status: "failed", attempt: 2 }), defaults)).toBe(true);
    expect(
      isSettled(sidecar({ status: "ready", outputPath: "C:/Videos/clip.captioned.mp4" }), defaults),
    ).toBe(true);
    const running = sidecar({ status: "transcribing", updatedAt: 1_000 });
    const later = 1_000 + 31 * 60_000;
    expect(shouldProcess(running, defaults, "worker", 1_000)).toBe(false);
    expect(shouldProcess(running, defaults, "worker", later)).toBe(true);
  });

  it("keeps a take in line until its edit is made, and picks up what a dead worker left", () => {
    const edited = { ...defaults, sound: { denoise: true, loudness: false } };
    expect(isSettled(sidecar({ status: "transcribed" }), defaults)).toBe(true);
    expect(isSettled(sidecar({ status: "transcribed" }), edited)).toBe(false);
    // The worker's own means that no step had anything to do.
    expect(isSettled(sidecar({ status: "transcribed", worker: "first" }), edited)).toBe(true);
    const rendering = sidecar({ status: "rendering", updatedAt: 1_000, worker: "first" });
    expect(shouldProcess(rendering, edited, "first", 1_000)).toBe(false);
    expect(shouldProcess(rendering, edited, "second", 1_000)).toBe(true);
  });

  // Whisper on a server without a GPU takes every core, so no engine may start there.
  it("never transcribes on a machine that hands it to a linked one", async () => {
    vi.stubEnv("T3CODE_TRANSCRIPTION_ENVIRONMENT_ID", "environment-laptop");
    try {
      await expect(transcribeVideo("talk.wav")).rejects.toThrow("does not transcribe");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("cuts silence only where it touches a clip's start or end", () => {
    const stderr = [
      "[silencedetect @ 0x1] silence_start: 0",
      "[silencedetect @ 0x1] silence_end: 1.2 | silence_duration: 1.2",
      "[silencedetect @ 0x1] silence_start: 3",
      "[silencedetect @ 0x1] silence_end: 4 | silence_duration: 1",
      "[silencedetect @ 0x1] silence_start: 6.5",
    ].join("\n");
    const silences = parseSilencedetect(stderr, 8);
    expect(silences.at(-1)).toEqual({ start: 6.5, end: 8 });
    const kept = edgeTrim(silences, 8);
    expect(kept.start).toBeCloseTo(1.15);
    expect(kept.end).toBeCloseTo(6.55);
    expect(edgeTrim([{ start: 3, end: 4 }], 8)).toEqual({ start: 0, end: 8 });
    expect(edgeTrim([{ start: 0, end: 8 }], 8)).toEqual({ start: 0, end: 8 });
    // Sound that ends just before the picture must not leave its last moment as "speech".
    expect(keepSpeech([{ start: 0.02, end: 7.99 }], 8, 0.1)).toEqual([]);
  });

  it("splits long automatic captions without losing words or changing the cue boundaries", () => {
    const text = "A quick test with a few more words this time";
    const parts = displayCues(`1\n00:00:02,000 --> 00:00:07,000\n${text}\n`);
    expect(parts.map((part) => part.text).join(" ")).toBe(text);
    expect(parts.map(({ start, end }) => [start, end])).toEqual([
      [2, 4.5],
      [4.5, 7],
    ]);
  });

  it("keeps spoken times for a corrected cue and draws Hebrew runs right to left", () => {
    const spoken = [
      { text: "או", start: 1, end: 1.4 },
      { text: "לעשות", start: 1.4, end: 2.5 },
    ];
    const cue = { start: 1, end: 2.5, text: "לא לעשות" };
    expect(cueWords(cue, spoken)).toMatchObject({
      exact: true,
      words: [
        { text: "לא", start: 1 },
        { text: "לעשות", start: 1.4 },
      ],
    });
    expect(cueWords({ ...cue, text: "לא לעשות כלום" }, spoken)).toMatchObject({
      exact: false,
      words: [{ start: 1 }, { start: 1.5 }, { start: 2 }],
    });
    // libass places runs left to right, so the first Hebrew word has to be written last.
    const ass = styleToAss({
      style: captionStyleFor("highlight"),
      dims: { w: 1080, h: 1920 },
      events: [{ ...cue, spoken: 0 }],
    });
    expect(ass.indexOf("לעשות")).toBeLessThan(ass.indexOf("לא"));
  });

  it("saves only a transcript per clip and leaves the original untouched", async () => {
    const directory = folder();
    const single = clip(directory, 0);
    NodeFS.writeFileSync(single.path, "original");
    const srt = "1\n00:00:00,000 --> 00:00:01,000\nHello\n";
    const result = await processTake(single, async () => srt);
    expect(result).toMatchObject({ status: "transcribed", outputPath: null, attempt: 1 });
    expect(isSettled(await readSidecar(single.path), defaults)).toBe(true);
    expect(NodeFS.readFileSync(single.path, "utf8")).toBe("original");
    expect(NodeFS.readFileSync(`${single.path}.srt`, "utf8")).toBe(srt);
    expect(NodeFS.readdirSync(directory)).toHaveLength(3);
    const other = clip(directory, 1);
    expect((await processTake(other, async () => "")).status).toBe("failed");
    expect(isSettled(await readSidecar(other.path), defaults)).toBe(false);
    await processTake(other, async () => "");
    expect(shouldProcess(await readSidecar(other.path), defaults)).toBe(false);
    expect(await processTake(other, async () => srt)).toMatchObject({
      status: "transcribed",
      attempt: 3,
      error: null,
    });
    expect(NodeFS.readFileSync(`${other.path}.srt`, "utf8")).toBe(srt);
  });
});

const ffmpegReady = NodeChildProcess.spawnSync("ffmpeg", ["-version"]).status === 0;

/** Tone where `speech` says, faint noise elsewhere, over a long-GOP picture like a phone's. */
function fixture(directory: string, name: string, seconds: number, speech: string): string {
  const output = NodePath.join(directory, name);
  const sound = `aevalsrc='if(${speech},0.3*sin(2*PI*440*t),0.002*(random(0)*2-1))':s=48000:d=${seconds}`;
  const made = NodeChildProcess.spawnSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=320x240:rate=30:d=${seconds}`,
      "-f",
      "lavfi",
      "-i",
      sound,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      output,
    ],
    { windowsHide: true },
  );
  if (made.status !== 0) throw new Error(made.stderr.toString());
  return output;
}

function silencesIn(file: string): Array<{ start: number; end: number }> {
  const run = NodeChildProcess.spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-af",
      "silencedetect=noise=-35dB:d=0.5",
      "-f",
      "null",
      "-",
    ],
    { windowsHide: true },
  );
  return parseSilencedetect(run.stderr.toString(), Number.POSITIVE_INFINITY);
}

function durationOf(file: string): number {
  const run = NodeChildProcess.spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { windowsHide: true },
  );
  return Number(run.stdout.toString().trim());
}

describe("camera clip join", () => {
  it.skipIf(!ffmpegReady)(
    "cuts only the chosen silences and burns a new subtitle file on the resulting timeline",
    async () => {
      const directory = folder();
      const source = fixture(directory, "original.mp4", 4, "between(t,1,1.7)+between(t,2.5,3.2)");
      const detected = await runVideo({ op: "silence", source, thresholdDb: -35, pad: 0.05 });
      if (!("keep" in detected) || !detected.keep) throw new Error("Missing cut plan");
      expect(detected.keep).toHaveLength(2);
      const cut = await runVideo({ op: "cut", source, keep: detected.keep });
      if (!("timeline" in cut) || !cut.timeline) throw new Error("Missing timeline");
      expect(cut.timeline[1]?.outputStart).toBeCloseTo(0.8, 1);
      expect(durationOf(cut.output)).toBeCloseTo(1.6, 1);
      const cues = [{ start: 0.1, end: 0.7, text: "Hello" }];
      const saved = await runVideo({ op: "subtitles", source: cut.output, cues });
      if (!("subtitles" in saved) || !saved.subtitles) throw new Error("Missing SRT");
      expect(timedCues(NodeFS.readFileSync(saved.subtitles, "utf8"))).toEqual(cues);
      const burn = await runVideo({ op: "burn", source: cut.output, subtitles: saved.subtitles });
      if (!("output" in burn) || !burn.output) throw new Error("Missing export");
      expect(durationOf(burn.output)).toBeCloseTo(1.6, 1);
      // An undefined field cannot be sent to the agent, which then sees an error.
      expect(burn).toStrictEqual(JSON.parse(JSON.stringify(burn)));
      expect(durationOf(source)).toBeCloseTo(4, 1);
    },
  );
  it.skipIf(!ffmpegReady)(
    "trims each clip's edges, keeps the pause inside, joins in order",
    async () => {
      const directory = folder();
      // 1.0 s lead-in, a 0.8 s pause between two words, 0.8 s tail: keeps 0.95 to 3.25.
      const first = fixture(directory, "a.mp4", 4, "between(t,1,1.7)+between(t,2.5,3.2)");
      // 0.6 s lead-in, one word, 0.7 s tail: keeps 0.55 to 1.85.
      const second = fixture(directory, "b.mp4", 2.5, "between(t,0.6,1.8)");
      const output = NodePath.join(directory, "a.joined.mp4");
      await joinClips([first, second], output);
      expect(durationOf(output)).toBeCloseTo(3.6, 1);
      const [pause, ...rest] = silencesIn(output);
      expect(rest).toEqual([]);
      expect(pause?.start).toBeCloseTo(0.75, 1);
      expect(pause?.end).toBeCloseTo(1.55, 1);
    },
  );

  it.skipIf(!ffmpegReady)(
    "renders a saved plan in one pass and leaves the gallery download alone for a preview",
    async () => {
      const directory = folder();
      const source = fixture(directory, "original.mp4", 4, "between(t,1,1.7)+between(t,2.5,3.2)");
      const subtitles = NodePath.join(directory, "original.srt");
      NodeFS.writeFileSync(
        subtitles,
        [
          "1",
          "00:00:01,100 --> 00:00:01,600",
          "Hello",
          "",
          "2",
          "00:00:02,000 --> 00:00:02,300",
          "Gone",
          "",
        ].join("\n"),
      );
      const keep = [
        { start: 1, end: 1.8 },
        { start: 2.5, end: 3.3 },
      ];
      const take = { takeId: "take-1", path: source } as CameraTakeRecord;
      await runVideo({
        op: "plan",
        source,
        keep,
        subtitles,
        denoise: false,
        loudness: false,
      });
      await runVideo({ op: "plan", source, keep: [{ start: 0, end: 4 }] });
      const restored = await runVideo({ op: "plan", source, rollback: true });
      expect(restored).toMatchObject({ plan: { keep, undo: 0 } });
      const rendered = await runVideo({ op: "render", source }, take);
      if (!("output" in rendered)) throw new Error("Missing render");
      expect(durationOf(rendered.output)).toBeCloseTo(1.6, 1);
      const download = JSON.parse(NodeFS.readFileSync(`${source}.t3export.json`, "utf8")) as {
        outputPath: string;
      };
      expect(download.outputPath).toBe(rendered.output);
      const preview = await runVideo({ op: "preview", source }, take);
      if (!("output" in preview) || !("preview" in preview)) throw new Error("Missing preview");
      expect(preview.preview).toBe(true);
      expect(durationOf(preview.output)).toBeCloseTo(1.6, 1);
      expect(JSON.parse(NodeFS.readFileSync(`${source}.t3export.json`, "utf8"))).toMatchObject({
        outputPath: rendered.output,
      });
      const frames = await runVideo({ op: "frames", source, count: 2 });
      if (!("frames" in frames)) throw new Error("Missing frames");
      expect(frames.frames).toHaveLength(2);
      expect(frames.frames.every((frame) => NodeFS.existsSync(frame.file))).toBe(true);
    },
  );
});
