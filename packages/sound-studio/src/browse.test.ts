import { expect, it, vi } from "vite-plus/test";
import { Board, kitOf, type BoardNode, type Graph, type NodeDef } from "./board.ts";
import { belongs, choicesOf, HostCanvasBrowser } from "./browse.ts";
import type { StudioBrowserState } from "@t3tools/client-runtime/studio/protocol";
import type { Desk, Shell } from "./shell.ts";
import { placed, rowsOf, sizeOf } from "./picture.ts";
import { PipelineMenu } from "./pipeline-menu.ts";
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

it("keeps rapid menu changes in order and reports a rejected selection at its row", async () => {
  const saved = {
    key: "saved:a",
    kind: "saved",
    operation: "replace",
    title: "A",
    note: "",
    run: () => {},
  } as const;
  const preset = { ...saved, key: "template:voice", kind: "preset", title: "Voice" } as const;
  const seen: string[] = [];
  const menu = new PipelineMenu(
    {
      server: {
        ask: async (_name: string, command: { id: string; action: string }) => {
          seen.push(command.action);
          if (command.action === "default") throw new Error("missing voice");
          return [{ id: "saved:a", available: command.action === "enable", current: false }];
        },
      },
    } as unknown as PipelineMenu["desk"],
    "dictation",
  );
  await Promise.all([
    menu.update("list"),
    menu.update("enable", saved),
    menu.update("default", preset),
  ]);
  expect(seen).toEqual(["list", "enable", "default"]);
  expect(menu.option(saved)).toEqual({ id: "saved:a", available: true, current: false });
  expect(menu.option(preset)).toMatchObject({
    id: "made:Voice",
    available: false,
    current: false,
    issue: "missing voice",
  });
  await menu.update("disable", saved);
  expect(menu.option(saved)?.available).toBe(false);
});

it("matches saved calls and templates to the ids used in the call picker", async () => {
  const menu = new PipelineMenu(
    {
      server: { ask: async () => ["a", "template:Voice"] },
      see: { get: () => ({ id: "a" }) },
    } as unknown as PipelineMenu["desk"],
    "assistant",
  );
  await menu.update("list");
  const item = {
    key: "saved:a",
    kind: "saved",
    operation: "replace",
    title: "A",
    note: "",
    run: () => {},
  } as const;
  expect(menu.option(item)).toEqual({ id: "a", current: true, available: true });
  expect(menu.option({ ...item, key: "template:voice", kind: "preset", title: "Voice" })).toEqual({
    id: "template:Voice",
    current: false,
    available: true,
  });
});

it("takes a template, its places and its name back with one undo", () => {
  const board = new Page(kit),
    before = graph(card("old", 40, 90));
  board.replace(before, "mine", "saved:mine");
  const was = JSON.stringify(board.graph);
  board.replace(
    { nodes: [card("a"), card("b")], wires: [wire("a", "b")] },
    "template",
    "made:template",
  );
  board.tidy(() => 100, false);
  const laid = JSON.stringify(board.graph);
  board.undo();
  expect(board.pipelineId).toBe("saved:mine");
  expect([JSON.stringify(board.graph), board.pipelineName]).toEqual([was, "mine"]);
  board.redo();
  expect(board.pipelineId).toBe("made:template");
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

it("drops stale pending replacements after cancel or feature switch and recovers from failed loads", async () => {
  const loaded: string[] = [];
  let resolveSave!: (value: { ok: true }) => void;
  let deskA: Desk;
  const boardA = new Page(kit);
  boardA.replace(graph(card("a")), "open");
  deskA = {
    board: boardA,
    face: {} as Desk["face"],
    panel: {} as Desk["panel"],
    presets: [{ id: "tpl", title: "Template A", note: "", graph: () => graph(card("tpl")) }],
    saved: [],
    unsaved: true,
    saveAs: () =>
      new Promise<{ ok: true }>((resolve) => {
        resolveSave = resolve;
      }),
    drop: async () => undefined,
    load: (_g, _id, label) => void loaded.push(label ?? ""),
    offers: () => true,
    bar: () => ({ go: { label: "", icon: "" }, text: "", second: "" }),
    go: () => undefined,
    second: () => undefined,
    peek: () => ({ text: "", rest: "" }),
    moving: false,
  };
  const boardB = new Page(kit);
  boardB.replace(graph(card("b")), "other");
  const deskB: Desk = { ...deskA, board: boardB, unsaved: false, presets: [] };
  const states: StudioBrowserState[] = [];
  let failLoad = false;
  const shell = {
    feature: { id: "a", title: "A", note: "", icon: "boards" },
    desk: deskA,
    hostBrowser: undefined as HostCanvasBrowser | undefined,
    places: () => [
      { id: "a", title: "A", note: "", icon: "boards" },
      { id: "b", title: "B", note: "", icon: "boards" },
      { id: "c", title: "C", note: "", icon: "boards" },
    ],
    groups: () => [
      {
        title: "Group",
        features: [
          { id: "a", title: "A", note: "", icon: "boards", elsewhere: false, run: () => undefined },
          { id: "b", title: "B", note: "", icon: "boards", elsewhere: false, run: () => undefined },
          { id: "c", title: "C", note: "", icon: "boards", elsewhere: false, run: () => undefined },
        ],
      },
    ],
    navigationEntries: () => [],
    deskOf: async (id: string) => {
      if (id === "c" && failLoad) throw new Error("boom");
      return id === "b" ? deskB : deskA;
    },
    open: async (id: string) => {
      shell.feature = { id, title: id.toUpperCase(), note: "", icon: "boards" };
      shell.desk = id === "b" ? deskB : deskA;
    },
    load: (_g: Graph, _id?: string, label?: string) => void loaded.push(label ?? ""),
  };
  const browser = new HostCanvasBrowser(shell as unknown as Shell, "all", (s) => states.push(s));
  shell.hostBrowser = browser;
  browser.handle({ op: "commit", key: "template:tpl" });
  expect(states.at(-1)?.confirm?.key).toBe("template:tpl");

  // Filter clears stale confirmation.
  browser.handle({ op: "filter", filter: "saved" });
  expect(states.at(-1)?.confirm).toBeUndefined();

  // Delayed save after switching features must not apply the old pending replacement.
  browser.handle({ op: "filter", filter: "all" });
  browser.handle({ op: "commit", key: "template:tpl" });
  expect(states.at(-1)?.confirm?.key).toBe("template:tpl");
  browser.handle({ op: "save", name: "backup", key: "template:tpl" });
  browser.handle({ op: "feature", featureId: "b" });
  await vi.waitFor(() => expect(states.at(-1)?.featureId).toBe("b"));
  resolveSave({ ok: true });
  await vi.waitFor(() => expect(states.at(-1)?.saving).toBeUndefined());
  expect(loaded).toEqual([]);
  expect(browser.isOpen).toBe(true);

  // Failed feature load restores the previous desk instead of staying stuck in loading: true.
  failLoad = true;
  browser.handle({ op: "feature", featureId: "c" });
  await vi.waitFor(() => expect(states.at(-1)?.notice?.tone).toBe("bad"));
  expect(states.at(-1)?.loading).toBe(false);
  expect(states.at(-1)?.featureId).toBe("b");
  browser.handle({ op: "feature", featureId: "a" });
  await vi.waitFor(() => expect(states.at(-1)?.featureId).toBe("a"));
  browser.handle({ op: "commit", key: "template:tpl" });
  browser.handle({ op: "commit", key: "template:tpl", confirm: true });
  await vi.waitFor(() => expect(loaded).toEqual(["Template A"]));
  expect(browser.isOpen).toBe(true);
  browser.close();
});
