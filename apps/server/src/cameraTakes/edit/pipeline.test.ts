// oxlint-disable effecttsgo/node-builtin-import -- the edit pipeline writes notes beside real files and runs ffmpeg.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { edgeTrim, joinClips, parseSilencedetect, planGroup } from "./join.ts";
import { isSettled, processEdit, processTake, shouldProcess } from "./pipeline.ts";
import { readSidecar, writeSidecar, type EditSidecar, type JournalTake } from "./sidecar.ts";
import { CAPTION_STYLE_PRESETS } from "./textStyle.ts";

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
    ...patch,
  };
}

const clip = (directory: string, index: number, receivedAt = 10_000) =>
  take(directory, `clip-${index}`, {
    group: { id: "group-1", index, count: 3 },
    capturedAt: 1_000 + index,
    receivedAt,
  });

function fakeDeps() {
  const calls = {
    join: [] as Array<{ clips: ReadonlyArray<string>; output: string }>,
    burn: [] as Array<{ input: string; output: string; posY: number; color: string }>,
  };
  return {
    calls,
    deps: {
      transcribe: async () => "1\n00:00:00,000 --> 00:00:01,000\nשלום\n",
      ideas: async () => ({ hooks: ["Hook"], caption: "Caption" }),
      join: async (clips: ReadonlyArray<string>, output: string) => {
        calls.join.push({ clips, output });
      },
      burn: async (
        input: string,
        output: string,
        _srt: string,
        _hook: string | null,
        style: { posY: number; color: string },
      ) => {
        calls.burn.push({ input, output, posY: style.posY, color: style.color });
      },
      now: () => 5_000,
      log: () => {},
    },
  };
}

describe("camera edit queue", () => {
  it("retries a failed take once and keeps a fresh transcription in place", () => {
    expect(shouldProcess(null)).toBe(true);
    expect(isSettled(null)).toBe(false);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 1 }))).toBe(true);
    expect(shouldProcess(sidecar({ status: "failed", attempt: 2 }))).toBe(false);
    expect(isSettled(sidecar({ status: "failed", attempt: 2 }))).toBe(true);
    expect(
      isSettled(sidecar({ status: "ready", outputPath: "C:/Videos/clip.captioned.mp4" })),
    ).toBe(true);
    const now = 1_000 + 31 * 60_000;
    expect(shouldProcess(sidecar({ status: "transcribing", updatedAt: 1_000 }), 1_000)).toBe(false);
    expect(shouldProcess(sidecar({ status: "transcribing", updatedAt: 1_000 }), now)).toBe(true);
  });

  it("joins a group in clip order, and without a missing clip only after the wait", () => {
    const directory = "C:/Videos";
    const arrived = [clip(directory, 2), clip(directory, 0), clip(directory, 1)];
    const ready = planGroup(arrived, 10_000, 60_000);
    expect(ready.kind === "ready" && ready.clips.map((item) => item.takeId)).toEqual([
      "clip-0",
      "clip-1",
      "clip-2",
    ]);

    const partial = [clip(directory, 2, 10_000), clip(directory, 0, 20_000)];
    expect(planGroup(partial, 79_999, 60_000)).toEqual({ kind: "wait" });
    const late = planGroup(partial, 80_000, 60_000);
    expect(late.kind === "ready" && late.missing).toEqual([1]);
    expect(late.kind === "ready" && late.clips.map((item) => item.takeId)).toEqual([
      "clip-0",
      "clip-2",
    ]);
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
  });

  it("edits a single take on its own file with the classic captions, as before", async () => {
    const directory = folder();
    const { calls, deps } = fakeDeps();
    const single = take(directory, "take-1");
    const result = await processTake(single, deps);
    expect(calls.join).toEqual([]);
    expect(calls.burn).toEqual([
      {
        input: single.path,
        output: NodePath.join(directory, "take-1.captioned.mp4"),
        posY: 0.72,
        color: "#FFFFFF",
      },
    ]);
    expect(result).toMatchObject({ status: "ready", attempt: 1 });
    const written = JSON.parse(NodeFS.readFileSync(`${single.path}.t3edit.json`, "utf8"));
    expect(Object.keys(written).toSorted()).toEqual(
      [
        "attempt",
        "caption",
        "error",
        "hook",
        "outputPath",
        "status",
        "takeId",
        "updatedAt",
        "version",
      ].toSorted(),
    );
  });

  it("burns a group's joined file once and shows the edit on every clip", async () => {
    const directory = folder();
    const { calls, deps } = fakeDeps();
    const clips = [clip(directory, 0), clip(directory, 2)];
    await writeSidecar(clips[1]!.path, {
      ...sidecar({ takeId: "clip-2", status: "failed", attempt: 1 }),
      captionStyle: "tiktok",
      captionPosY: 0.6,
    });
    await processEdit({ clips, groupId: "group-1", missing: [1] }, deps);
    const joined = NodePath.join(directory, "clip-0.joined.mp4");
    expect(calls.join).toEqual([{ clips: [clips[0]!.path, clips[1]!.path], output: joined }]);
    expect(calls.burn).toEqual([
      {
        input: joined,
        output: NodePath.join(directory, "clip-0.joined.captioned.mp4"),
        posY: 0.6,
        color: CAPTION_STYLE_PRESETS.tiktok.color,
      },
    ]);
    for (const item of clips) {
      expect(await readSidecar(item.path)).toMatchObject({
        takeId: item.takeId,
        status: "ready",
        groupId: "group-1",
        missingClips: [1],
        captionStyle: "tiktok",
        outputPath: NodePath.join(directory, "clip-0.joined.captioned.mp4"),
        attempt: 1,
      });
    }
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
});
