import { expect, it } from "vite-plus/test";
import { sameCanvas } from "../bind.ts";
import { clean, type Graph } from "../board.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import { DEFS } from "../registry.ts";
import { See } from "../see.ts";
import type { Server } from "../server.ts";
import { filePlan, renderTranscript } from "./transcription-trial.ts";
import { pcmPrefix } from "./trial-audio.ts";
import { assistant, transcription } from "./voice-pipelines.ts";

const studio = () => {
  const see = new See({} as Server);
  see.recorded = [
    { id: "mine", name: "אני", x: new Float32Array(32000) },
    { id: "wake", name: "הקשב", word: true, x: new Float32Array(32000) },
  ];
  return see;
};
const docs = transcription.docs!;
const file = (graph: Graph) => graph.nodes.find((n) => n.type === "file-source")!;
const path = "named.transcription";

it("bounds direct WAV decoding to one minute and streams compressed or inconsistent headers", () => {
  const size = 44 + 120 * 48000 * 4;
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646);
  header.setUint32(4, size - 8, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, 48000, true);
  header.setUint32(28, 192000, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, size - 44, true);
  expect(pcmPrefix(header, size)).toBe(60 * 48000 * 4);
  expect(pcmPrefix(header, size + 1)).toBeUndefined();
  header.setUint16(20, 17, true);
  expect(pcmPrefix(header, size)).toBeUndefined();
  expect(pcmPrefix(new DataView(new ArrayBuffer(3)), 3)).toBeUndefined();
});

it("keeps every wire after saving and reopening every voice template", () => {
  const see = studio();
  for (const pipe of [assistant, transcription]) {
    const kit = pipe.kit(see);
    for (const start of pipe.docs!.starts) {
      const graph = start.graph(see, {}, false);
      expect(clean(kit, graph).wires, start.title).toEqual(graph.wires);
      const id = pipe.docs!.newId();
      const saved = pipe.fromGraph(graph, {}, see, id);
      expect(saved.problems).toEqual([]);
      const loaded = pipe.toGraph(saved.values, see, id);
      expect(sameCanvas(graph, loaded), start.title).toBe(true);
      expect(pipe.fromGraph(loaded, saved.values, see, id).values).toBe(saved.values);
      if (pipe === assistant) {
        const plan = filePlan(loaded, see);
        if ("text" in plan) throw new Error(plan.text);
        expect(
          plan.graph.nodes.some((n) =>
            ["mic", "assistant-session", "assistant-reply"].includes(n.type),
          ),
        ).toBe(false);
        expect(plan.graph.nodes.filter((n) => n.type === "clip")).toHaveLength(1);
        expect(plan.outputs.filter((o) => !o.other)).toHaveLength(1);
        expect(plan.outputs.find((o) => !o.other)?.audio).toBe(
          !graph.nodes.some((n) => n.type === "zipformer"),
        );
      } else {
        const plan = filePlan(loaded, see);
        if ("text" in plan) throw new Error(plan.text);
        expect(plan.bytes).toBeGreaterThan(0);
        expect(plan.graph.nodes.filter((n) => n.type === "clip")).toHaveLength(1);
        expect(plan.outputs.length).toBeGreaterThan(0);
      }
    }
  }
});

it("edits the opening canvas once, switches the default twice and falls back on deletion", () => {
  const see = studio();
  const initial = docs.first!({})!;
  const builtIn = transcription.toGraph({}, see, initial);
  expect(transcription.fromGraph(builtIn, {}, see, initial).values).toEqual({});
  const source = file(builtIn);
  source.params = { ...source.params, title: "Zoom" };
  const edited = transcription.fromGraph(builtIn, {}, see, initial).values;
  expect(transcription.fromGraph(builtIn, edited, see, initial).values).toBe(edited);
  expect(docs.list(see, edited)).toHaveLength(1);
  expect(docs.list(see, edited)?.[0]?.title).toBe("Zoom");
  const custom = docs.starts[1]!.graph(see, edited, false);
  const next = file(custom);
  next.params = { ...next.params, title: "Fast", isDefault: true };
  const id = docs.newId();
  const chosen = transcription.fromGraph(custom, edited, see, id).values;
  expect(docs.first!(chosen)).toBe(id);
  expect(file(transcription.toGraph(chosen, see, initial)).params.isDefault).toBe(false);
  expect(docs.list(see, chosen)?.filter((d) => d.note.includes("ברירת מחדל"))).toHaveLength(1);
  next.params = { ...next.params, isDefault: false };
  expect(docs.first!(transcription.fromGraph(custom, chosen, see, id).values)).toBe(initial);
  expect(docs.first!(docs.without!(chosen, id)!)).toBe(initial);
});

it("migrates the legacy Zoom speaker port and keeps the recording local before summary", () => {
  const see = studio();
  const graph = docs.starts[0]!.graph(see, {}, false);
  graph.wires = graph.wires.map((w) => (w.from === "diarize" ? { ...w, in: "who" } : w));
  const saved = transcription.fromGraph(graph, {}, see, "old").values;
  const loaded = transcription.toGraph(saved, see, "old");
  const plan = filePlan(loaded, see);
  if ("text" in plan) throw new Error(plan.text);
  expect(plan.summary).toBe(true);
  expect(plan.outputs[0]?.key).toBe("who-said.out");
  expect(plan.graph.wires).toContainEqual({
    from: "diarize",
    out: "out",
    to: "who-said",
    in: "speakers",
  });
  expect(plan.graph.nodes.some((n) => n.type === "transcript-summary")).toBe(false);
  loaded.wires = loaded.wires.filter((w) => w.from !== "diarize");
  expect(filePlan(loaded, see)).toMatchObject({ node: "who-said" });
  expect(JSON.stringify(saved[path])).not.toContain('"sound"');
});

it("does not guess a missing speaker and renders real subtitle timestamps", () => {
  const see = studio();
  const graph = docs.starts[2]!.graph(see, {}, false);
  see.recorded = [];
  expect(filePlan(graph, see)).toMatchObject({ node: "voiceprint" });
  expect(
    renderTranscript([{ id: "a", text: "שלום", t0: 1.55, t1: 4.1, final: true }], {
      format: "srt",
    }),
  ).toBe("1\n00:00:01,550 --> 00:00:04,100\nשלום\n");
});

it("offers said punctuation for transcription and not for a call, which refuses it", () => {
  const card = DEFS.get("punctuate")!,
    edit = {} as PipeEdit;
  expect([transcription, assistant].map((pipe) => pipe.offers?.(card, edit))).toEqual([
    true,
    false,
  ]);
});
