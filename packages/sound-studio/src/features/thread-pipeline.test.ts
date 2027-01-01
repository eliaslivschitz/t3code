import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { expect, it } from "vite-plus/test";
import { fits } from "../board.ts";
import { PipeEdit } from "../pipe-edit.ts";
import type { Values } from "../pipe.ts";
import type { Server } from "../server.ts";
import { thread } from "./thread.ts";
import { READY, TURNS, withRule } from "./threads-rules.ts";
import { threads } from "./threads.ts";

const other = (id: string, scope: Record<string, Json>, more: Record<string, Json> = {}): Json => ({
  id,
  name: id,
  enabled: true,
  scope,
  on: "turn_starting",
  outcomes: ["completed"],
  action: "session",
  session: { start: "fresh" },
  ...more,
});
const base: Values = {
  "page:t": false,
  "model:t": { instanceId: "codex", model: "m" },
  "rights:t": "full-access",
  "map:t": false,
  "settles:t": true,
  "memory:t": { פתק: "מה שהוחלט" },
  "lifecycleHooks.rules": [],
  "lifecycleHooks.flows": [],
  "lifecycleHooks.decisions": [],
  [TURNS]: [
    other("everyone", { type: "global" }),
    other("mine", { type: "thread", threadId: "t" }, { when: { idle: true, quietMinutes: 90 } }),
    other("else", { type: "thread", threadId: "u" }),
  ],
};
function open(pipe: typeof thread, doc: string, values = base) {
  const edit = new PipeEdit(pipe, { has: () => false } as unknown as Server);
  edit.doc = doc;
  edit.base = values;
  edit.board.open(edit.toGraph(values));
  edit.check();
  return edit;
}
const scope = { type: "thread", threadId: "t" } as const;

it("draws only the chat's own rules, and saves every other rule as it was", () => {
  const edit = open(thread, "t");
  expect(edit.reading.problems).toEqual([]);
  expect(edit.changes).toEqual([]);
  expect(edit.board.graph.nodes.filter((n) => n.type === "rule").map((n) => n.params.id)).toEqual([
    "mine",
  ]);
  edit.board.setParam("rule:mine", "quiet", false);
  expect(edit.reading.values[TURNS]).toEqual([
    other("everyone", { type: "global" }),
    other("mine", { type: "thread", threadId: "t" }, { when: { idle: true } }),
    other("else", { type: "thread", threadId: "u" }),
  ]);
  edit.board.remove("rule:mine");
  edit.board.remove("memory:פתק");
  expect((edit.reading.values[TURNS] as { id: string }[]).map((r) => r.id)).toEqual([
    "everyone",
    "else",
  ]);
  expect(edit.reading.values["memory:t"]).toEqual({});
});

it("every ready rule fits both canvases and says the same after it is saved", () => {
  for (const [pipe, doc] of [
    [thread, "t"],
    [threads, ""],
  ] as const)
    for (const ready of READY) {
      const edit = open(pipe as typeof thread, doc),
        drawn = withRule(edit.toGraph(base), ready, edit.see, doc ? scope : undefined).graph;
      expect(fits(edit.board.kit, drawn), ready.title).toBe(true);
      edit.load(drawn);
      const saved = edit.reading.values;
      expect(edit.changes.length, ready.title).toBeGreaterThan(0);
      const again = open(pipe as typeof thread, doc, saved);
      expect(again.changes, ready.title).toEqual([]);
    }
});

it("offers nothing that an older computer would not run", () => {
  const edit = open(thread, "t", { ...base, [TURNS]: null, "memory:t": null }),
    offered = edit.board.kit.nodes.filter((def) => edit.offers(def)).map((def) => def.type);
  expect(edit.board.node("starts")).toBeUndefined();
  for (const type of ["session", "text", "memory"]) expect(offered).not.toContain(type);
  expect(edit.changes).toEqual([]);
});

it("shows what the Decision Engine is asked about the chat, and keeps its settings as they are", () => {
  const values: Values = {
      ...base,
      nudgeStalledThreads: true,
      "stallWatchdog.useJudge": false,
      "stallWatchdog.response": "owner",
      "beads.enabled": true,
    },
    edit = open(thread, "t", values),
    idle = (id: string) => thread.idle?.(edit.board.node(id)!, edit);
  expect(edit.changes).toEqual([]);
  expect(
    edit.board.graph.nodes.filter((n) => n.type === "ask" || n.type === "then").map((n) => n.id),
  ).toEqual([
    "ask:stall_watchdog",
    "then:stall_watchdog:nudge",
    "then:stall_watchdog:owner",
    "ask:beads_judge",
    "then:beads_judge:close",
  ]);
  expect(idle("ask:stall_watchdog")).toBe("כבוי");
  expect(idle("ask:beads_judge")).toBeUndefined();
  edit.base = { ...values, "stallWatchdog.useJudge": true };
  expect(idle("ask:stall_watchdog")).toBeUndefined();
  expect(idle("then:stall_watchdog:nudge")).toBe("כבוי");
  expect(idle("then:stall_watchdog:owner")).toBeUndefined();
});
