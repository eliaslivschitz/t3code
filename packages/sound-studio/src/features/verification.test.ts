import { expect, it } from "vite-plus/test";
import { fits, type Graph, type Wire } from "../board.ts";
import { PipeEdit } from "../pipe-edit.ts";
import type { Server } from "../server.ts";
import { general } from "./general.ts";
import { tryGeneral } from "./general-trial.ts";
import { TrialFlow } from "./dictation-flow.ts";
import { judgePreview } from "./beads.ts";
import { threadBehavior } from "./thread.ts";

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
