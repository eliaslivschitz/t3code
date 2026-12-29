import {
  DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE as original,
  adaptiveDevelopmentSkill,
  adaptiveDevelopmentWorkflowAction,
  advanceAdaptiveDevelopmentRun,
  startAdaptiveDevelopmentRun,
  type AdaptiveDevelopmentPublication,
  type AdaptiveDevelopmentPipeline,
} from "@t3tools/contracts/adaptiveDevelopment";
import { expect, it } from "vite-plus/test";
import { PipeEdit } from "../pipe-edit.ts";
import type { Server } from "../server.ts";
import { development } from "./development.ts";
import { developmentGraph, readDevelopmentGraph } from "./development-graph.ts";

function editor() {
  const edit = new PipeEdit(development, { has: () => false } as unknown as Server);
  edit.base = {
    "development.template": original,
    "development.drafts": [],
    "development.published": [],
  };
  edit.doc = original.id;
  edit.board.open(edit.toGraph(edit.base));
  edit.check();
  return edit;
}

it("keeps revision routes across canvas edits, reload and restore without changing a running step", () => {
  const edit = editor();
  function afterRevision() {
    expect(edit.reading.problems).toEqual([]);
    const saved = edit.reading.values[
      "development.published"
    ] as readonly AdaptiveDevelopmentPublication[];
    const versions = saved[0]?.versions ?? [original];
    const pipeline = versions.at(-1)!;
    let run = startAdaptiveDevelopmentRun(versions, { explicit: { id: original.id } })!;
    for (const outcome of ["next", "next", "revise"] as const)
      run = advanceAdaptiveDevelopmentRun(run, outcome)!;
    const action = adaptiveDevelopmentWorkflowAction(run)!.step;
    expect(adaptiveDevelopmentSkill(pipeline).steps.find((s) => s.id === action.id)).toEqual(
      action,
    );
    return run;
  }
  expect(edit.changes).toEqual([]);
  const active = afterRevision();
  expect(active.pipeline.version).toBe(1);
  expect(active.stepId).toBe("plan");
  edit.board.setParam("return/plan", "target", "step/work");
  edit.board.setParam("step/work", "action", "verify");
  expect(adaptiveDevelopmentWorkflowAction(afterRevision())?.step).toMatchObject({
    id: "work",
    action: "verify",
  });
  expect(adaptiveDevelopmentWorkflowAction(active)?.step.action).toBe("plan");
  edit.base = edit.reading.values;
  edit.board.open(edit.toGraph(edit.base));
  edit.check();
  expect(edit.changes).toEqual([]);
  expect(afterRevision().stepId).toBe("work");
  expect(afterRevision().pipeline.version).toBe(2);
  edit.load(edit.presets.find((p) => p.title === "שחזור גרסה 1")!.graph());
  expect(afterRevision()).toEqual({ ...active, pipeline: { ...active.pipeline, version: 3 } });
  edit.board.undo();
  expect(afterRevision().stepId).toBe("work");
});

it("keeps a legacy draft separate until publication and never rewrites it on restore", () => {
  const edit = editor();
  const saved = { ...original, id: "local", description: "Local draft" };
  edit.doc = saved.id;
  edit.base = { ...edit.base, "development.drafts": [saved] };
  edit.board.open(edit.toGraph(edit.base));
  edit.check();
  expect(edit.changes).toEqual([]);
  edit.board.setParam("step/work", "action", "verify");
  expect(edit.changes.map((c) => c.path)).toEqual(["development.published"]);
  expect(edit.reading.values["development.drafts"]).toEqual([saved]);
  edit.base = edit.reading.values;
  edit.check();
  edit.load(edit.presets.find((p) => p.title === "טעינת הטיוטה השמורה")!.graph());
  expect(edit.reading.values["development.published"]).toMatchObject([
    { id: saved.id, versions: [{ version: 1 }, { ...saved, version: 2 }] },
  ]);
});

it("blocks an accidentally disconnected next step instead of turning it into a finish", () => {
  const edit = editor();
  edit.board.disconnect(edit.board.graph.wires.find((w) => w.from === "step/work")!);
  expect(edit.reading.problems).toContainEqual(expect.objectContaining({ node: "step/work" }));
  edit.board.undo();
  expect(edit.reading.problems).toEqual([]);
  expect(edit.changes).toEqual([]);
});

it("keeps a revision-only branch that rejoins the normal route and a return to the entry", () => {
  const pipeline = {
    ...original,
    entry: "start",
    steps: [
      { id: "start", title: "Check", action: "reassess", next: "finish", revise: "fix" },
      { id: "fix", title: "Revise", action: "execute", next: "finish" },
      { id: "finish", title: "Accept", action: "verify", next: null, revise: "start" },
    ],
  } satisfies AdaptiveDevelopmentPipeline;
  const graph = developmentGraph(pipeline);
  expect(graph.wires).toContainEqual({
    from: "step/start",
    out: "revise",
    to: "step/fix",
    in: "in",
  });
  expect(readDevelopmentGraph(graph, pipeline)).toEqual({ pipeline, problems: [] });
});
