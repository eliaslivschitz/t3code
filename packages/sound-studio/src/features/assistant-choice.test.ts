import { expect, it } from "vite-plus/test";
import { clean, wiresOf } from "../board.ts";
import { See } from "../see.ts";
import type { Server } from "../server.ts";
import { assistantChoice } from "./assistant-choice.ts";
import { assistant } from "./voice-pipelines.ts";

function studio() {
  const see = new See({} as Server);
  see.recorded = [
    { id: "mine", name: "אני", x: new Float32Array(32000) },
    { id: "wake", name: "עוזר", word: true, x: new Float32Array(32000) },
  ];
  return see;
}

it("keeps the wake gate through a canvas reload and selects only its local recording", () => {
  const see = studio();
  const docs = assistant.docs!;
  const start = docs.starts[1]!;
  const canvas = start.graph(see, {}, false);
  const id = docs.newId();
  const saved = assistant.fromGraph(canvas, {}, see, id).values;
  expect(JSON.stringify(saved)).not.toContain('"sound"');
  const graph = assistant.toGraph(saved, see, id);
  const selected = assistantChoice(graph, saved, see, id, start.title);
  if ("text" in selected) throw new Error(selected.text);
  expect(selected.mode).toBe("text");
  expect(Object.keys(selected.steps.voices!)).toEqual(["wake"]);
  expect(selected.steps.wires).toContainEqual({
    from: "keyword",
    out: "on",
    to: "gate-audio",
    in: "gate",
  });
  graph.nodes = graph.nodes.filter((node) => node.type !== "keyword");
  graph.wires = [...wiresOf(["mic > gtcrn > zipformer > assistant-session > assistant-reply"])];
  expect(assistantChoice(graph, saved, see, id, start.title)).toMatchObject({
    node: "assistant-session",
  });
});

it("routes audio through the drawn speaker gate and never activates with a missing speaker", () => {
  const see = studio();
  const first = assistant.docs!.starts[0]!;
  const graph = first.graph(see, {}, false);
  graph.nodes = graph.nodes.filter((node) => node.type !== "zipformer");
  graph.wires = [
    ...graph.wires.filter((w) => w.from !== "zipformer" && w.to !== "zipformer"),
    ...wiresOf(["gate-audio > assistant-session"]),
  ];
  const drawn = clean(assistant.kit(see), graph);
  const choose = () => assistantChoice(drawn, {}, see, "filtered", first.title);
  const selected = choose();
  if ("text" in selected) throw new Error(selected.text);
  expect(selected.mode).toBe("audio");
  expect(selected.steps.wires.filter((w) => w.to === "engine")).toEqual(
    wiresOf(["gate-audio > engine"]),
  );
  see.recorded = [];
  expect(choose()).toMatchObject({ node: "voiceprint" });
});
