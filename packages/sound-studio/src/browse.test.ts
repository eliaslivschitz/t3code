import { expect, it } from "vite-plus/test";
import { Board, kitOf, type BoardNode, type Graph, type NodeDef } from "./board.ts";
import { belongs, choicesOf } from "./browse.ts";
import { placed, rowsOf, sizeOf } from "./picture.ts";
import { Shelf } from "./shelf.ts";

const port = { id: "x", kind: "text", label: "" },
  def: NodeDef = {
    type: "step",
    group: "g",
    title: "Step",
    hint: "",
    icon: "text",
    inputs: [port],
    outputs: [port],
    fields: [],
  },
  kit = kitOf({
    groups: [["g", "G"]],
    nodes: [def],
    kinds: { text: { name: "", color: "--text" } },
  });
class Page extends Board {
  protected edited() {}
  protected build(d: NodeDef, at: { x: number; y: number }): BoardNode {
    return { id: "n", type: d.type, ...at, params: {} };
  }
}
const card = (id: string, x = 0, y = 0): BoardNode => ({ id, type: "step", x, y, params: {} }),
  wire = (from: string, to: string) => ({ from, out: "x", to, in: "x" }),
  graph = (...nodes: BoardNode[]): Graph => ({ nodes, wires: [] });

it("takes a template, its places and its name back with one undo", () => {
  const board = new Page(kit),
    before = graph(card("old", 40, 90));
  board.replace(before, "mine");
  const was = JSON.stringify(board.graph);
  board.replace({ nodes: [card("a"), card("b")], wires: [wire("a", "b")] }, "template");
  board.tidy(() => 100, false);
  const laid = JSON.stringify(board.graph);
  board.undo();
  expect([JSON.stringify(board.graph), board.pipelineName]).toEqual([was, "mine"]);
  board.redo();
  expect([JSON.stringify(board.graph), board.pipelineName]).toEqual([laid, "template"]);
});

it("draws a canvas from a copy, with the places that a person chose", () => {
  const chosen = { nodes: [card("a", 7, 7), card("b", 7, 500)], wires: [] },
    fresh = {
      nodes: [card("a"), card("b"), card("c")],
      wires: [wire("a", "b"), wire("a", "c")],
    },
    was = JSON.stringify(fresh);
  expect(placed(chosen)).toEqual(chosen);
  const { nodes } = placed(fresh);
  expect(new Set(nodes.map((n) => `${n.x} ${n.y}`)).size).toBe(3);
  expect(JSON.stringify(fresh)).toBe(was);
  expect(sizeOf(fresh)).toEqual({ nodes: 3, branches: 2 });
  expect(rowsOf(fresh).map((row) => row.map((n) => n.id).toSorted())).toEqual([["a"], ["b", "c"]]);
});

it("lists a template once, and never joins two by their title", () => {
  const loaded: unknown[] = [],
    made: string[] = [],
    choices = choicesOf(
      {
        board: new Page(kit),
        saved: [],
        openSaved: undefined,
        waits: undefined,
        drop: async () => undefined,
        presets: [
          { id: "one", title: "Same", note: "", graph: () => graph(card("a")) },
          { title: "Same", note: "", operation: "append", graph: () => graph(card("b")) },
          { id: "blank", title: "Blank", note: "", graph: () => graph() },
        ],
        documents: () => ({
          title: "Mine",
          scope: false,
          rows: [
            {
              key: "document:pc:blank",
              title: "Blank",
              note: "",
              active: true,
              start: "blank",
              open: () => undefined,
            },
          ],
          starts: ["one", "blank", "other"].map((id) => ({
            id,
            title: id,
            note: "",
            create: () => void made.push(id),
          })),
        }),
      },
      { title: "Feature", note: "" },
      true,
      (g) => loaded.push(g),
    );
  expect(choices.map((c) => [c.kind, c.operation, c.title])).toEqual([
    ["document", "open", "Blank"],
    ["preset", "create", "Same"],
    ["preset", "append", "Same"],
    ["new", "create", "other"],
  ]);
  void choices[1]!.run();
  expect([made, loaded.length]).toEqual([["one"], 0]);
  void choices[1]!.here!();
  expect(loaded).toEqual([graph(card("a"))]);
  expect(choices.filter((c) => belongs(c, "saved", false)).map((c) => c.title)).toEqual(["Blank"]);
  expect(choices.filter((c) => belongs(c, "scope", false))).toEqual([]);
});

it("never says that a copy was saved when this device could not keep it", async () => {
  const shelf = await Shelf.open("test", {
    get: async () => undefined,
    update: async () => {
      throw new Error("full");
    },
  });
  let told = false;
  expect(await shelf.add("name", graph(card("a")), () => (told = true))).toMatchObject({
    ok: false,
  });
  expect([told, shelf.canvases]).toEqual([false, []]);
});
