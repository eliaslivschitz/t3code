import { changesBetween } from "@t3tools/client-runtime/studio/changes";
import type { StudioChange } from "@t3tools/client-runtime/studio/protocol";
import {
  Board,
  clean,
  defaults,
  freshId,
  isExtra,
  known,
  mend,
  wireKey,
  type BoardNode,
  type Graph,
  type NodeDef,
} from "./board.ts";
import { apart, extrasOn, OWN, ownFace, together, toSave, withOwn, withSaved } from "./extras.ts";
import type { Pipe, Reading, Values } from "./pipe.ts";
import { See } from "./see.ts";
import { fillPerson } from "./features/person-voice.ts";
import { voicesOf } from "./features/dictation-voices.ts";
import type { Server } from "./server.ts";
import type { Preset } from "./shell.ts";

const SAVE = {
  settings: "settings.save",
  phone: "phone.save",
  tasks: "tasks.save",
  memory: "memory.save",
  tools: "tools.save",
  canvases: "canvases.save",
  actions: "actions.save",
  aloud: "aloud.save",
  voice: "voice.save",
  "voice.preferences": "voice.save",
  thread: "thread.save",
  "magic.rules": "magic.save",
} as const;
/** Kept on the device in hand, so no computer has to be there and nobody has to allow it. */
const OF_DEVICE: readonly (keyof typeof SAVE)[] = ["phone", "aloud", "voice", "voice.preferences"];
/** A place where settings are kept, and the paths that one canvas takes from it. */
export interface Source {
  readonly from: keyof typeof SAVE;
  readonly paths: readonly string[];
  /** The one project or chat that it is about, where a place keeps these for each of them. */
  readonly about?: string;
  /** The canvas opens without waiting for it, or when it never comes. */
  readonly late?: boolean;
}
/** What to follow of a source. */
export const askOf = ({ paths, about = "" }: Source) => ({ paths, about });
const isOfDevice = ({ from }: Source) => OF_DEVICE.includes(from);
/** What a card says while its switch is off. */
export const OFF = "כבוי";
/** The most that one text of a card may hold, when the canvas itself keeps it. */
const WORDS = 4000;

class PipeBoard extends Board {
  onEdit: () => void = () => undefined;
  settle: (graph: Graph, node: BoardNode, key: string) => void = () => undefined;
  arrange: (graph: Graph) => void = () => undefined;
  protected edited() {
    this.onEdit();
  }
  protected override order(graph: Graph) {
    apart(this.kit, graph, this.arrange);
  }
  protected build(def: NodeDef, at: { x: number; y: number }): BoardNode {
    return { id: def.single ? def.type : freshId(), type: def.type, ...at, params: defaults(def) };
  }
  protected override adjust(node: BoardNode, graph: Graph, key: string) {
    if (!isExtra(this.kit, graph, node.id))
      apart(this.kit, graph, (rest) => this.settle(rest, node, key));
  }
  /** Shows a canvas from somewhere else. What was undoable belonged to the last one. */
  open(graph: Graph) {
    this.pipelineName = "";
    this.pipelineId = undefined;
    this.graph = graph;
    this.forget();
    this.wire = undefined;
    if (!this.node(this.selected)) this.selected = undefined;
    this.tell("graph");
  }
}

export const NOTHING: Reading = { values: {}, problems: [], warnings: [] };

/**
 * One canvas of a pipeline while it is changed: what is saved, what its cards say now, and what
 * saving would change. Nothing here draws, so an agent edits a canvas with it too.
 */
export class PipeEdit {
  readonly pipe: Pipe;
  readonly server: Server;
  readonly see: See;
  readonly board: PipeBoard;
  /** The computer that has the open canvas, where they do not all have the same. */
  place: string | undefined;
  reading = NOTHING;
  changes: readonly StudioChange[] = [];

  constructor(pipe: Pipe, server: Server) {
    this.pipe = pipe;
    this.server = server;
    this.see = new See(server);
    const kit = pipe.kit(this.see);
    // A pipeline that knows such steps keeps them with its settings, so it takes no others.
    this.board = new PipeBoard(pipe.lacks || pipe.alone ? kit : withOwn(kit));
    this.board.onEdit = () => this.edited();
    this.board.settle = (graph, node, key) => pipe.settle?.(graph, node, key, this.base, this.see);
    this.board.arrange = (graph) => pipe.arrange?.(graph, this.base, this.doc);
  }

  /** Which canvas is open, in a feature that has many. */
  get doc() {
    return this.see.doc;
  }
  set doc(id: string) {
    this.see.doc = id;
  }
  /** The saved settings that the canvas started from. */
  get base() {
    return this.see.base;
  }
  set base(values: Values | undefined) {
    this.see.base = values;
  }
  protected edited() {
    this.read();
  }
  /** Something a feature looked up by itself arrived, and what the canvas says may depend on it. */
  check() {
    this.read();
  }
  protected read() {
    if (!this.base) return;
    const reading = this.fromGraph(this.board.graph, this.base),
      lacking = this.board.graph.nodes.flatMap((node) => {
        const text = this.lacks(node);
        return text === undefined || this.still(node.id) !== undefined
          ? []
          : [{ node: node.id, text }];
      });
    this.reading = { ...reading, warnings: [...lacking, ...reading.warnings] };
    this.changes = changesBetween(this.base, this.reading.values);
  }
  toGraph(values: Values) {
    const graph = this.pipe.toGraph(values, this.see, this.doc),
      path = this.extras();
    return path === undefined ? graph : withSaved(this.board.kit, graph, values[path] ?? null);
  }
  /** Reopen the proposed settings with this feature's own reader, without writing to any host. */
  testSave() {
    const values = this.reading.values;
    const reopened = this.toGraph(values);
    const graph = clean(this.board.kit, reopened);
    const again = this.fromGraph(graph, values);
    // Named pipelines persist the drawing itself. Their reader may already have removed
    // unsupported cards or wires before the second pass. Derived layouts can renumber cards.
    const expected = ["assistant", "transcription", "general"].includes(this.pipe.id)
      ? this.board.graph
      : reopened;
    const ids = new Set(graph.nodes.map((n) => n.id));
    const edges = new Set(graph.wires.map(wireKey));
    return {
      missing:
        expected.nodes.filter((n) => !ids.has(n.id)).length +
        expected.wires.filter((w) => !edges.has(wireKey(w))).length,
      problems: again.problems,
      changed: changesBetween(values, again.values).map((change) => change.path),
    };
  }
  protected fromGraph(graph: Graph, base: Values): Reading {
    const { kit } = this.board,
      path = this.extras(),
      rest = known(kit, graph),
      reading = this.pipe.fromGraph(rest, base, this.see, this.doc);
    if (path === undefined || !(path in base))
      return {
        ...reading,
        problems: [
          ...reading.problems,
          ...extrasOn(kit, graph).nodes.map((n) => ({
            node: n.id,
            text: "אין עכשיו מחשב שיודע לשמור את הכרטיס הזה",
          })),
        ],
      };
    const saved = base[path] ?? null,
      ids = this.pipe.savedIds?.(rest),
      long = extrasOn(kit, graph).nodes.filter((n) =>
        Object.values(n.params).some((v) => typeof v === "string" && v.length > WORDS),
      );
    return {
      values: { ...reading.values, [path]: toSave(kit, graph, ids, saved, this.toGraph(base)) },
      problems: [
        ...reading.problems,
        ...long.map((n) => ({ node: n.id, text: `הטקסט ארוך מדי. יש מקום ל־${WORDS} תווים` })),
      ],
      warnings: reading.warnings,
    };
  }
  /** A canvas from somewhere else, with every step that is always there. */
  whole(graph: Graph, values: Values) {
    graph = this.pipe.restore?.(graph, this.see) ?? graph;
    const { kit } = this.board,
      now = this.toGraph(values),
      // Another version of this page may not know all fields, and those say what is saved.
      nodes = graph.nodes.map((n) => {
        const like = now.nodes.find((o) => o.id === n.id && o.type === n.type);
        return { ...n, params: { ...like?.params, ...n.params } };
      }),
      all = mend(kit, clean(kit, { ...graph, nodes }), now);
    if (this.pipe.voices) fillPerson(all, voicesOf(this.see, "person"));
    apart(kit, all, this.board.arrange);
    return all;
  }
  /** Puts a ready-made or saved canvas in place of the current one. */
  load(graph: Graph, savedId?: string, label?: string) {
    if (!this.base) return;
    const all = this.whole(graph, this.base);
    this.board.replace(
      this.pipe.derived ? this.toGraph(this.fromGraph(all, this.base).values) : all,
      label ?? "",
      savedId ? "saved:" + savedId : label ? "made:" + label : "",
    );
  }

  get presets(): readonly Preset[] {
    const { board } = this;
    // A ready-made one is about the settings, so the cards that those do not know stay.
    return (this.pipe.presets?.(this) ?? []).map((p) => ({
      ...p,
      graph: () => together(board.kit, p.graph(), extrasOn(board.kit, board.graph)),
    }));
  }
  /** Whether a step can be added here and now. */
  offers = (def: NodeDef) =>
    this.sources.length > 0 &&
    (def.extra ? this.takesExtras : (this.pipe.offers?.(def, this) ?? true));
  trades = (def: NodeDef) => this.pipe.trades?.includes(def.type) === true;

  /** What speaks for a card: its pipeline, or the step in the owner's words. */
  about = (node: BoardNode) => (this.board.kit.defs.get(node.type) === OWN ? ownFace : this.pipe);
  nameOf = (node: BoardNode) =>
    this.about(node).name?.(node, this.see) ?? this.board.kit.defs.get(node.type)!.title;
  title = (id: string) => this.nameOf(this.board.node(id)!);
  lacks = (node: BoardNode) => this.about(node).lacks?.(node, this.see);
  /** The middle of a card. */
  says(id: string) {
    const node = this.board.node(id)!,
      def = this.board.def(id);
    return (
      this.about(node).says?.(node, this.see, this) ??
      def.fields
        .filter((f) => f.id !== def.power && (!f.when || f.when(node.params)))
        .map((f) => this.see.say(f, node.params))
        .filter(Boolean)
        .join(" · ")
    );
  }
  /** The switch of a card. One that is hidden is no switch now. */
  power(id: string) {
    const { power, fields } = this.board.def(id);
    return fields.find((f) => f.id === power)?.when?.(this.board.node(id)!.params) === false
      ? undefined
      : power;
  }
  /** Why a card does nothing now, or nothing when it works. */
  still(id: string) {
    const node = this.board.node(id)!,
      power = this.power(id);
    return power !== undefined && node.params[power] !== true
      ? OFF
      : this.about(node).idle?.(node, this);
  }

  /** Where a canvas keeps the cards that its settings do not know. */
  protected extras(doc = this.doc) {
    return this.server.has("canvases") && this.board.kit.nodes.some((d) => d.extra)
      ? `extras.${this.pipe.id}${doc && `/${doc}`}`
      : undefined;
  }
  /** Whether there is a place for such cards. A computer with an older T3 Code has none. */
  private get takesExtras() {
    const path = this.extras();
    return path !== undefined && this.base !== undefined && path in this.base;
  }
  sourcesOf(doc: string): readonly Source[] {
    const own = this.pipe.sources(doc, this.server),
      path = this.extras(doc);
    return !own.length || path === undefined
      ? own
      : [...own, { from: "canvases", paths: [path], late: own.every(isOfDevice) }];
  }
  get sources() {
    return this.sourcesOf(this.doc);
  }
  /** The settings after deleting one canvas of many, or nothing when it cannot be deleted. */
  without(values: Values, doc: string): Values | undefined {
    const next = this.pipe.docs?.without?.(values, doc),
      path = this.extras(doc);
    return next && path !== undefined && path in values ? { ...next, [path]: [] } : next;
  }
  /** Works on the computer that this canvas is about. Answers whether that is another one now. */
  protected settleOn() {
    return this.server.stay(this.pipe.on?.(this) ?? this.place);
  }
  /** Whether nothing on this canvas is kept on a computer. */
  get ofDevice() {
    const own = this.pipe.sources(this.doc, this.server);
    return own.length > 0 && own.every(isOfDevice);
  }
  /** Whether this device may save here. Settings of the phone in hand are always its own. */
  get allowed() {
    const { can } = this.server.here ?? {},
      starts = this.pipe.starts?.(this.reading.values, this.changes) === true;
    return this.sources.every(
      (s) =>
        isOfDevice(s) ||
        !this.changes.some((c) => s.paths.includes(c.path)) ||
        // A task starts work, and is no setting. Canvases and what a chat has are none either.
        (s.from === "tasks" ||
        s.from === "canvases" ||
        s.from === "thread" ||
        s.about?.startsWith("thread:")
          ? can?.operate === true
          : s.from === "memory"
            ? can?.providers === true
            : s.from === "tools"
              ? !this.see.get("tools.about")?.locked.includes(this.doc) &&
                this.changes.every(
                  (c) =>
                    !s.paths.includes(c.path) ||
                    (c.path === "servers" ? can?.providers === true : can?.settings === true),
                )
              : can?.settings === true && (!starts || can.operate)),
    );
  }
  /**
   * Saves changes, each where it belongs, and answers what is there now. `saved` has the parts that
   * are saved already, also when a later one fails.
   */
  async send(
    changes: readonly StudioChange[],
    env: string | null,
    sources = this.sources,
    saved: Values[] = [],
  ) {
    for (const { from, paths, about = "" } of sources) {
      const own = changes.filter((c) => paths.includes(c.path));
      if (own.length)
        saved.push(await this.server.ask(SAVE[from], { changes: own, about }, { env }));
    }
    return Object.assign({}, ...saved) as Values;
  }
}
