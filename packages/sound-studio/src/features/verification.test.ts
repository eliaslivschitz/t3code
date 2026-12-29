import { expect, it } from "vite-plus/test";
import { fits, type Graph, type Wire } from "../board.ts";
import { PipeEdit } from "../pipe-edit.ts";
import type { Server } from "../server.ts";
import { general } from "./general.ts";
import { tryGeneral } from "./general-trial.ts";
import { TrialFlow } from "./dictation-flow.ts";
import { judgePreview } from "./beads.ts";
import { threadBehavior } from "./thread.ts";
import type { PipeDesk } from "../pipe.ts";
import { video } from "./video.ts";
import { videoGraph, videoRun } from "./video-runs.ts";

it("requires both judge thresholds, including equality, and respects both switches", () => {
  const values = {
    "beads.enabled": true,
    "beads.judgeDoneThreshold": 0.87,
    "beads.judgeConfidence": 0.53,
  };
  expect(judgePreview(values, 87, 53)).toBe("שני הספים מתקיימים");
  expect(judgePreview(values, 86, 53)).toContain("השלמה");
  expect(judgePreview(values, 87, 52)).toContain("ביטחון");
  expect(judgePreview({ ...values, "beads.judgeEnabled": false }, 100, 100)).toBe("הבודק כבוי");
  expect(judgePreview({}, 100, 100)).toContain("כבוי");
});
it("never transfers model, rights or another thread when remembering behavior", () => {
  expect(
    threadBehavior(
      {
        "rights:t": "full-access",
        "model:t": "private",
        "page:t": false,
        "map:other": true,
        "settles:t": true,
      },
      "t",
    ),
  ).toEqual({ page: false, settles: true });
});

function editor() {
  const edit = new PipeEdit(general, { has: (s: string) => s === "canvases" } as unknown as Server);
  edit.base = { "named.general": [] };
  edit.doc = general.docs!.first!(edit.base)!;
  return edit;
}

it("all general templates keep each wire and define unique ports per side", () => {
  const edit = editor();
  for (const def of edit.board.kit.nodes)
    for (const side of [def.inputs, def.outputs])
      expect(new Set(side.map((p) => p.id)).size, def.type).toBe(side.length);
  for (const option of edit.presets)
    expect(fits(edit.board.kit, option.graph()), option.title).toBe(true);
});
it("an initial general canvas survives save, reopen and another edit under one ID", () => {
  const edit = editor();
  const draft = edit.presets.find((p) => p.title.includes("ניסוי מקומי"))!.graph();
  edit.board.open(draft);
  edit.check();
  const before = JSON.stringify(edit.reading.values);
  expect(edit.testSave()).toEqual({ missing: 0, problems: [], changed: [] });
  expect(JSON.stringify(edit.reading.values)).toBe(before);
  expect(edit.base).toEqual({ "named.general": [] });
  edit.base = edit.reading.values;
  edit.board.open(edit.toGraph(edit.base));
  edit.check();
  expect(edit.changes).toEqual([]);
  expect(tryGeneral(edit.board.graph).says.get("draft-out")?.[0]).toBe("בדיקת שער");
  edit.board.graph.nodes.find((n) => n.id === "test-switch")!.params.on = false;
  edit.check();
  expect(tryGeneral(edit.board.graph).says.get("gate-text")?.[1]).toBe("off");
  expect(edit.reading.values["named.general"]).toHaveLength(1);
  expect(edit.testSave().changed).toEqual([]);
});
const graph = (types: string[], wires: Wire[]): Graph => ({
  nodes: types.map((type) => ({ id: type, type, x: 0, y: 0, params: {} })),
  wires,
});
const link = (from: string, to: string, out = "out", input = "in") => ({
  from,
  to,
  out,
  in: input,
});
it("notices a connection silently removed by the settings reader before reopening", () => {
  const edit = editor();
  const draft = edit.presets.find((p) => p.title.includes("ניסוי מקומי"))!.graph();
  edit.board.open(draft);
  edit.board.graph.wires.push(link("typed-text", "draft-out", "absent"));
  edit.check();
  expect(edit.testSave().missing).toBe(1);
});
it("only takes the chosen route and never passes an invented model response", () => {
  const yes = link("router", "draft-out", "yes"),
    no = link("router", "agent-step", "no");
  const g = graph(
    ["typed-text", "router", "draft-out", "agent-step"],
    [link("typed-text", "router"), yes, no],
  );
  g.nodes[0]!.params.text = "hello";
  g.nodes[1]!.params.rule = "ell";
  const result = tryGeneral(g);
  expect(result.took!(yes)).toBe(true);
  expect(result.took!(no)).toBe(false);
  expect(result.says.get("draft-out")).toEqual(["hello", ""]);
  g.nodes[1]!.params.rule = "none";
  const other = tryGeneral(g);
  expect(other.says.get("agent-step")?.[1]).toBe("off");
  expect(other.says.get("draft-out")?.[1]).toBe("off");
});
it("reports nonstandard ports and actual active fanout instead of the last wire", () => {
  const a = link("keyword", "logic", "on", "a"),
    b = link("keyword", "gate-audio", "on", "gate");
  const g = graph(
    ["keyword", "logic", "gate-audio", "draft"],
    [a, b, link("logic", "gate-audio"), link("gate-audio", "draft")],
  );
  const trial = new TrialFlow(g);
  trial.receive([{ ...a, readings: [{ at: 0, end: 150, state: "yes" }] }]);
  expect(trial.tone("keyword")).toBe("passed");
  expect(trial.tone("logic")).toBe("waiting");
  expect(trial.tone(b)).toBeUndefined();
  trial.receive([{ ...b, readings: [{ at: 150, end: 220, state: "no" }] }]);
  expect(trial.tone(b)).toBe("blocked");
  expect(trial.tone(a)).toBe("passed");
});

type Take = Parameters<typeof videoGraph>[0];
const steps = {
  transcribe: { language: "auto" },
  title: true,
  silence: null,
  sound: null,
  captions: null,
  agent: null,
  post: null,
  instagram: null,
} as const;
const take = (over: Partial<Take> = {}) =>
  ({
    takeId: "take-0001",
    threadId: "camera:take:take-0001",
    fileName: "clip.mp4",
    receivedAt: 0,
    durationMs: 1000,
    sizeBytes: 5,
    steps,
    status: "transcribed",
    error: null,
    outputs: [],
    timeline: [{ step: "transcribe", startedAt: 0, ms: 2000 }],
    workerPending: false,
    instagram: null,
    ...over,
  }) as Take;
const file = (key: string) => ({ key, fileName: key.split("/").at(-1)!, sizeBytes: 5 });
const shown = (over: Partial<Take>) => {
  const { nodes, wires } = videoGraph(take(over)),
    fed = (id: string) => wires.find((w) => w.to === id)?.from;
  expect(fits(video.kit({} as never), { nodes, wires })).toBe(true);
  expect(fed("transcribe")).toBe("upload");
  for (const { id } of nodes.slice(2)) expect(fed(id)).toBe("transcribe");
  return nodes.slice(2).map((n) => n.id);
};
const { outputs: _, ...unseen } = take();
const said = (over: Partial<Take>, id: string) =>
  videoRun({} as PipeDesk, take(over)).says.get(id)?.[1];

it("shows a video with exactly the versions that the computer found", () => {
  const revision = "clip_edit-1.mp4",
    outputs = [file(`edits/${revision}`), file(revision), file("edits/short.mp4")];
  expect(shown({})).toEqual(["chat"]);
  expect(videoGraph(unseen).nodes.map((n) => n.id)).toEqual(["upload", "transcribe", "chat"]);
  expect(shown({ steps: { ...steps, silence: { mode: "all", minSeconds: 1, pad: 0 } } })).toEqual([
    "render",
    "chat",
  ]);
  expect(shown({ outputs: [file("edits/short.mp4")] })).toEqual(["render", "chat"]);
  // The first of two files with one name is the edit that counts.
  expect(shown({ outputs, revision, instagram: { status: "asked" } })).toEqual([
    "render",
    `output:${revision}`,
    "output:edits/short.mp4",
    "instagram",
    "chat",
  ]);
  // Nobody said which of them counts, and a joined video can lie beside another take.
  expect(shown({ outputs: outputs.slice(1) })).toEqual([
    `output:${revision}`,
    "output:edits/short.mp4",
    "chat",
  ]);
  expect(shown({ outputs: outputs.slice(2), revision })).toEqual([
    "render",
    "output:edits/short.mp4",
    "chat",
  ]);
  const { nodes } = videoGraph(take({ outputs, revision })),
    x = (id: string) => nodes.find((n) => n.id === id)!.x;
  expect(x("render")).toBe(x("transcribe"));
  expect(x(`output:${revision}`)).toBeGreaterThan(x("render"));
  expect(x("chat")).toBeLessThan(x("render"));
});
it("tells a failure that is over from one that is tried again, and from a step that was off", () => {
  const error = "Whisper stopped",
    failed = [{ step: "transcribe", startedAt: 0, ms: 5, error }] as const,
    speechless = [{ step: "transcribe", startedAt: 0, ms: 5, error: "No speech was detected." }],
    edited = { status: "ready", revision: "a.mp4", outputs: [file("a.mp4")] } as const;
  expect(said({}, "transcribe")).toBe("");
  expect(said({ status: "failed", timeline: failed }, "transcribe")).toBe("failed");
  expect(said({ status: "failed", timeline: failed, workerPending: true }, "transcribe")).toBe(
    "slow",
  );
  expect(said({ steps: { ...steps, transcribe: null }, timeline: [] }, "transcribe")).toBe("off");
  expect(said({ ...edited, timeline: speechless as Take["timeline"] }, "transcribe")).toBe("slow");
  expect(said({ ...edited, timeline: failed, error }, "transcribe")).toBe("failed");
  expect(said({ ...edited, timeline: failed, error }, "render")).toBe("");
  // A good version from the chat ends an older failure, and a later failure still shows beside it.
  for (const step of ["render", "silence"] as const) {
    const timeline = [{ step, startedAt: 100, ms: 5, error }];
    expect(said({ ...edited, timeline, editedAt: 200, workerPending: true }, "render")).toBe("");
    expect(said({ ...edited, timeline, editedAt: 50 }, "render")).toBe("slow");
    expect(said({ ...edited, timeline }, "render")).toBe("slow");
  }
  expect(said({ instagram: { status: "asked" } }, "instagram")).toBe("slow");
  expect(said({ instagram: { status: "declined" } }, "instagram")).toBe("off");
});
