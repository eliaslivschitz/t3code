// oxlint-disable effecttsgo/node-builtin-import -- plan files and retimed SRT are written beside a recording.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { retimeSrt } from "./retime.ts";
import { parseSrt, srtTimeToSeconds } from "./srt.ts";
import { runVideo } from "./video.ts";

const folder = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-camera-plan-"));

const sample = [
  "1",
  "00:00:01,000 --> 00:00:01,500",
  "Hello",
  "",
  "2",
  "00:00:03,000 --> 00:00:04,000",
  "Gone",
  "",
  "3",
  "00:00:08,500 --> 00:00:09,500",
  "Later",
  "",
].join("\n");

describe("edit plan", () => {
  it("moves cues onto the kept timeline and drops cues that were cut", () => {
    const cues = parseSrt(
      retimeSrt(sample, [
        { start: 0, end: 2 },
        { start: 8, end: 10 },
      ]),
    ).map((cue) => ({
      text: cue.text,
      start: srtTimeToSeconds(cue.startTime),
      end: srtTimeToSeconds(cue.endTime),
    }));
    expect(cues).toEqual([
      { text: "Hello", start: 1, end: 1.5 },
      { text: "Later", start: 2.5, end: 3.5 },
    ]);
    const spanning = parseSrt(
      retimeSrt("1\n00:00:01,500 --> 00:00:08,500\nAcross\n", [
        { start: 0, end: 2 },
        { start: 8, end: 10 },
      ]),
    )[0];
    expect(srtTimeToSeconds(spanning?.startTime ?? "")).toBeCloseTo(1.5);
    expect(srtTimeToSeconds(spanning?.endTime ?? "")).toBeCloseTo(2.5);
  });

  it("keeps each revision and rolls back to the previous one", async () => {
    const source = NodePath.join(folder(), "clip.mp4");
    const srt = `${source}.srt`;
    NodeFS.writeFileSync(srt, sample);
    expect(await runVideo({ op: "plan", source })).toMatchObject({ plan: null });
    await expect(runVideo({ op: "plan", source, rollback: true })).rejects.toThrow(
      "There is no earlier edit plan.",
    );
    await expect(runVideo({ op: "render", source })).rejects.toThrow("Save an edit plan first.");
    const first = [
      { start: 0, end: 2 },
      { start: 8, end: 10 },
    ];
    expect(await runVideo({ op: "plan", source, keep: first, subtitles: srt })).toMatchObject({
      plan: { revision: 1, undo: 0, keep: first, timed: "source", style: "classic" },
    });
    expect(
      await runVideo({ op: "plan", source, keep: [], clearSubtitles: true, style: "bold" }),
    ).toMatchObject({
      plan: { revision: 2, undo: 1, keep: null, subtitles: null, style: "bold" },
    });
    expect(await runVideo({ op: "plan", source, rollback: true })).toMatchObject({
      plan: { revision: 1, undo: 0, keep: first, subtitles: srt, style: "classic" },
    });
    const retimed = await runVideo({
      op: "retime",
      source,
      subtitles: srt,
      keep: first,
      hooks: [
        { text: "Stay", start: 1, end: 1.4 },
        { text: "Drop", start: 3, end: 3.4 },
      ],
    });
    if (!("subtitles" in retimed) || !retimed.subtitles || !("hooks" in retimed)) {
      throw new Error("Missing retimed subtitles");
    }
    expect(parseSrt(NodeFS.readFileSync(retimed.subtitles, "utf8")).map((cue) => cue.text)).toEqual(
      ["Hello", "Later"],
    );
    expect(retimed.hooks).toEqual([{ text: "Stay", start: 1, end: 1.4 }]);
  });
});
