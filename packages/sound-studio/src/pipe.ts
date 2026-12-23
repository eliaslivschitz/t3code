import {
  applyChanges,
  changesBetween,
  equalJson,
  mergeEdit,
} from "@t3tools/client-runtime/studio/changes";
import type {
  Json,
  StudioChange,
  StudioTopic,
  StudioTopics,
  StudioValues,
} from "@t3tools/client-runtime/studio/protocol";
import {
  Board,
  clean,
  defaults,
  freshId,
  mend,
  sameWire,
  type BoardNode,
  type Field,
  type Graph,
  type Kit,
  type NodeDef,
  type Wire,
} from "./board.ts";
import type { CardFace, Face } from "./canvas.ts";
import { button, complain, h, icon, iconButton, toast } from "./dom.ts";
import type { FieldEdit } from "./fields.ts";
import { modelField, modelsField, threadField } from "./pickers.ts";
import { differences, line, PipePanel, type Tab } from "./pipe-panel.ts";
import { See } from "./see.ts";
import { Refusal, type Server } from "./server.ts";
import type { Bar, Desk, Feature, Preset, SavedCanvas, Shell } from "./shell.ts";
import type { Store } from "./store.ts";

/** Settings by their path, such as `magicComposer.pipeline`. `null` is one that is not saved. */
export type Values = StudioValues;
type Look = ReturnType<Face["foot"]>[1];
/** Topics that need nothing more than their name. */
type PlainTopic = {
  [K in StudioTopic]: StudioTopics[K]["input"] extends null ? K : never;
}[StudioTopic];

/** Something to know about the canvas, and the card that it is about. */
export interface Note {
  readonly text: string;
  readonly node?: string;
}
/** What a canvas says, in the terms of the settings behind it. */
export interface Reading {
  /** Every path of the canvas. What nobody touched stays exactly as it was saved. */
  readonly values: Values;
  /** These have to be fixed before saving. */
  readonly problems: readonly Note[];
  /** These can be saved, and are worth knowing. */
  readonly warnings: readonly Note[];
}
const SAVE = {
  settings: "settings.save",
  phone: "phone.save",
  tasks: "tasks.save",
  memory: "memory.save",
  tools: "tools.save",
} as const;
/** A place where settings are kept, and the paths that one canvas takes from it. */
export interface Source {
  readonly from: keyof typeof SAVE;
  readonly paths: readonly string[];
}
/** A run that the canvas shows: the way it took, and what each card did. */
export interface Run {
  readonly title: string;
  readonly path: ReadonlySet<string>;
  /** Whether it took a wire between two of its cards. Without it, all of them. */
  took?(wire: Wire): boolean;
  readonly says: ReadonlyMap<string, readonly [text: string, look: Look]>;
  /** The whole story of one card, above its settings. */
  above?(id: string): HTMLElement | undefined;
  /** Set while the canvas follows something live. Called when it no longer shows it. */
  stop?(): void;
}
/** One canvas of a feature that has many, such as one scheduled task. */
export interface Doc {
  readonly id: string;
  readonly title: string;
  readonly note: string;
}
export interface Docs {
  /** Names the list, such as "המשימות". */
  readonly title: string;
  /** `undefined` until the app told what there is, and `null` where this device has none of them. */
  list(see: See, base: Values | undefined): readonly Doc[] | undefined | null;
  /** What to open until one is chosen, or when that one is gone. Without it, nothing. */
  first?(values: Values): string | undefined;
  newId(): string;
  /** Whether this one is saved. A new one is only a draft on this page until then. */
  has(values: Values, id: string): boolean;
  /** The settings after deleting it, or nothing when it cannot be deleted. Without it, none can. */
  without?(values: Values, id: string): Values | undefined;
  /** What deleting one loses for good, where saving it again would not bring everything back. */
  readonly final?: string;
  /** Ways to start a new one. */
  readonly starts: readonly {
    readonly title: string;
    readonly note: string;
    graph(see: See, values: Values): Graph;
  }[];
}

/**
 * One pipeline of the system on the canvas. `toGraph` and `fromGraph` are the whole meaning of it:
 * the first draws saved settings, and the second reads them back from what a person changed.
 * Drafts, saving, conflicts and permissions are the same for all of them and live in `PipeDesk`.
 */
export interface Pipe {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly icon: string;
  /** What this pipeline does, in a sentence or two. */
  readonly about: string;
  /** Made once. Its lists of choices ask `see`, which fills up as the app answers. */
  kit(see: See): Kit;
  /** The part of the list of steps that can be used here. Without it, all of it. */
  offers?(def: NodeDef, desk: PipeDesk): boolean;
  /**
   * Where the settings of a canvas are. `doc` is empty in a feature with one canvas, and until one
   * is chosen in a feature with many. With no sources there is nothing to show yet.
   */
  sources(doc: string, server: Server): readonly Source[];
  readonly topics?: readonly PlainTopic[];
  readonly docs?: Docs;
  toGraph(values: Values, see: See, doc: string): Graph;
  fromGraph(graph: Graph, base: Values, see: See, doc: string): Reading;
  /** Follows a change of one card with what goes along with it. `key` is empty for a new card. */
  settle?(graph: Graph, node: BoardNode, key: string, base: Values | undefined): void;
  /** Runs at the end of every edit. For wires that follow from which cards there are. */
  arrange?(graph: Graph): void;
  /** The settings alone decide which cards there are and where they stand, so an edit moves them. */
  readonly derived?: true;
  /** A card's own name, when its kind is not enough. */
  name?(node: BoardNode, see: See): string | undefined;
  /** The middle of a card. Without it the card lists its settings. */
  says?(node: BoardNode, see: See, desk: PipeDesk): string | undefined;
  /** Why a card does nothing now, when that is not its own switch, such as "כבוי". */
  idle?(node: BoardNode, desk: PipeDesk): string | undefined;
  /** A word or two on how it stands, such as "פועל". */
  headline?(values: Values, see: See): string;
  presets?(desk: PipeDesk): readonly Preset[];
  readonly tabs: readonly Tab[];
  /** The main button while there is nothing to save. */
  readonly main?: {
    readonly label: string;
    readonly icon: string;
    /** Whether it can be done with this canvas, here. Without it, always. */
    offered?(desk: PipeDesk): boolean;
    run(desk: PipeDesk): void;
  };
  /** What stands under the settings of a card, such as a button that leads elsewhere. */
  below?(node: BoardNode, desk: PipeDesk): HTMLElement | undefined;
  /** Whether saving these takes the permission to start work, such as agents, on top of settings. */
  starts?(values: Values, changes: readonly StudioChange[]): boolean;
  /** The page of the app's settings on the same subject. */
  readonly settings?: string;
}

/**
 * Puts the cards of `next` where they were in `old`. Answers false when that is no place for them:
 * some are new, or they follow each other in another order.
 */
function place(next: Graph, old: Graph) {
  let all = next.wires.every((w) => old.wires.some((o) => sameWire(o, w)));
  for (const n of next.nodes) {
    const was = old.nodes.find((o) => o.id === n.id);
    if (was) {
      n.x = was.x;
      n.y = was.y;
    } else all = false;
  }
  return all;
}

class PipeBoard extends Board {
  onEdit: () => void = () => undefined;
  settle: (graph: Graph, node: BoardNode, key: string) => void = () => undefined;
  arrange: (graph: Graph) => void = () => undefined;
  protected edited() {
    this.onEdit();
  }
  override change(edit: (graph: Graph) => void, step = true) {
    super.change((graph) => {
      edit(graph);
      this.arrange(graph);
    }, step);
  }
  protected build(def: NodeDef, at: { x: number; y: number }): BoardNode {
    return { id: def.single ? def.type : freshId(), type: def.type, ...at, params: defaults(def) };
  }
  protected override adjust(node: BoardNode, graph: Graph, key: string) {
    this.settle(graph, node, key);
  }
  /** Shows a canvas from somewhere else. What was undoable belonged to the last one. */
  open(graph: Graph) {
    this.graph = graph;
    this.forget();
    this.wire = undefined;
    if (!this.node(this.selected)) this.selected = undefined;
    this.tell("graph");
  }
}

interface Kept {
  readonly graph: Graph;
  /** The settings that a draft started from. Without one, the graph only says where cards stand. */
  readonly base?: Values;
}
type Draft = Required<Kept>;
/** Everything that a canvas says, whatever the places of its cards. */
const meaning = ({ nodes, wires }: Graph) =>
  ({
    nodes: Object.fromEntries(nodes.map(({ id, type, params }) => [id, [type, params]])),
    wires: Object.fromEntries(wires.map((w) => [[w.from, w.out, w.to, w.in].join(" "), true])),
  }) as unknown as Json;
const NOTHING: Reading = { values: {}, problems: [], warnings: [] };

/** The canvas of one pipeline, between what the server has saved and what a person changes. */
export class PipeDesk implements Desk {
  readonly pipe: Pipe;
  readonly shell: Shell;
  readonly server: Server;
  readonly see = new See();
  readonly board: PipeBoard;
  readonly face: PipeFace;
  readonly panel: PipePanel;
  readonly begins = true;
  readonly moving = false;
  readonly top: readonly HTMLElement[];
  /** Which canvas is open, in a feature that has many. */
  doc = "";
  /** The saved settings that the canvas started from. */
  base: Values | undefined;
  /** What is saved now, also where the draft could not take it in. */
  private latest: Values | undefined;
  reading = NOTHING;
  changes: readonly StudioChange[] = [];
  run: Run | undefined;
  saved: readonly SavedCanvas[] = [];
  private readonly store: Store;
  private readonly stops: (() => void)[] = [];
  private trouble: Refusal | undefined;
  private saving = false;
  /** Counts the times that this desk started over, so a late answer cannot mix two canvases. */
  private turn = 0;
  /** The canvas was not on screen yet: its cards may need places, and the view a start. */
  private unseen: "place" | "look" | undefined;
  private wanted: string | undefined;
  /** Nobody chose one of many canvases yet, so the first of the list is as good as any. */
  private any = true;
  /** New canvases that were not saved yet, by id. The list shows them too. */
  private drafts: readonly string[] = [];
  private readonly computer = button("", "computer", () => this.computers(), {
    class: "b quiet where",
  });

  private constructor(pipe: Pipe, shell: Shell, server: Server, store: Store) {
    this.pipe = pipe;
    this.shell = shell;
    this.server = server;
    this.store = store;
    this.board = new PipeBoard(pipe.kit(this.see));
    this.board.onEdit = () => this.edited();
    this.board.settle = (graph, node, key) => pipe.settle?.(graph, node, key, this.base);
    this.board.arrange = (graph) => pipe.arrange?.(graph);
    this.face = new PipeFace(this);
    this.panel = new PipePanel(this);
    this.top = [this.computer];
    this.nameComputer();
    server.onEnv((moved) => {
      if (moved || (this.trouble && server.here?.state === "on")) {
        if (moved) {
          this.see.forget();
          this.any = true;
          if (pipe.docs && !pipe.docs.first) this.doc = "";
        }
        void this.follow();
      }
      this.nameComputer();
      this.refresh();
    });
  }
  static async open(pipe: Pipe, shell: Shell, server: Server, store: Store) {
    const desk = new PipeDesk(pipe, shell, server, store);
    desk.saved = (await store.get<SavedCanvas[]>(`canvases:${pipe.id}`)) ?? [];
    if (pipe.docs) desk.doc = (await store.get<string>(`doc:${pipe.id}`)) ?? "";
    void desk.follow();
    return desk;
  }

  get presets(): readonly Preset[] {
    return this.pipe.presets?.(this) ?? [];
  }
  get dirty() {
    return this.changes.length > 0 || this.reading.problems.length > 0;
  }
  private get key() {
    return `draft:${this.pipe.id}:${this.server.env ?? ""}:${this.doc}`;
  }

  private toGraph(values: Values) {
    return this.pipe.toGraph(values, this.see, this.doc);
  }
  private fromGraph(graph: Graph, base: Values) {
    return this.pipe.fromGraph(graph, base, this.see, this.doc);
  }

  /**
   * Reads the settings behind the canvas, and hears about every change of them from now on.
   * `start` is what a new canvas begins with, before anything of it is saved.
   */
  private async follow(start?: (values: Values) => Graph) {
    const turn = ++this.turn;
    this.see.env = this.server.env;
    for (const stop of this.stops.splice(0)) stop();
    this.base = undefined;
    this.latest = undefined;
    this.reading = NOTHING;
    this.changes = [];
    this.trouble = undefined;
    this.run?.stop?.();
    this.run = undefined;
    this.board.open({ nodes: [], wires: [] });
    const kept = start ? undefined : await this.store.get<Kept>(this.key);
    if (this.pipe.docs) this.drafts = (await this.store.get<string[]>(this.draftsKey)) ?? [];
    if (turn !== this.turn) return;
    for (const topic of this.pipe.topics ?? [])
      this.stops.push(
        this.server.watch(
          topic,
          null,
          (data) => {
            this.see.set(topic, data);
            this.read();
            if (this.wanted !== undefined) this.goTo(this.wanted);
            else if (this.any && !this.sources.length && this.docs?.[0])
              void this.openDoc(this.docs[0].id);
            this.refresh();
          },
          (no) => {
            this.see.lost = no.message;
            this.refresh();
          },
        ),
      );
    const { sources } = this,
      parts = new Map<(typeof sources)[number], Values>();
    for (const source of sources)
      this.stops.push(
        this.server.watch(
          source.from,
          { paths: source.paths },
          (data) => {
            parts.set(source, data);
            if (parts.size < sources.length) return;
            const got: Values = Object.assign({}, ...parts.values());
            this.latest = got;
            if (this.base) this.arrive(got, { base: this.base, graph: this.board.graph });
            else if (start) this.put(this.whole(start(got), got), got, false);
            else this.arrive(got, kept);
          },
          (no) => {
            this.trouble = no;
            this.refresh();
          },
        ),
      );
  }

  /** A canvas from somewhere else, with every step that is always there. */
  private whole(graph: Graph, values: Values) {
    const { kit } = this.board,
      now = this.toGraph(values),
      // Another version of this page may not know all fields, and those say what is saved.
      nodes = graph.nodes.map((n) => {
        const like = now.nodes.find((o) => o.id === n.id && o.type === n.type);
        return { ...n, params: { ...like?.params, ...n.params } };
      }),
      all = mend(kit, clean(kit, { ...graph, nodes }), now);
    this.pipe.arrange?.(all);
    return all;
  }
  /** Brings what is saved now together with what the canvas has, so neither is lost. */
  private arrive(now: Values, { graph: old, base }: Partial<Kept> = {}) {
    const open = this.base !== undefined,
      kept: Draft | undefined = old && base && { graph: old, base },
      { docs } = this.pipe,
      first = docs?.has(now, this.doc) === false ? docs.first?.(now) : undefined;
    if (first !== undefined && (!kept || !this.edits(kept))) return void this.openDoc(first);
    if (
      docs &&
      !docs.first &&
      !docs.has(now, this.doc) &&
      (!kept || docs.has(kept.base, this.doc))
    ) {
      if (!kept || !this.edits(kept)) {
        toast("מה שהיה פתוח כאן כבר לא קיים");
        return void this.openDoc("");
      }
      toast("זה נמחק בינתיים. השינויים שלך נשארו כאן, ושמירה תיצור אותו מחדש");
      return this.put(open ? kept.graph : this.whole(kept.graph, now), now);
    }
    if (!kept) {
      const next = this.toGraph(now);
      return this.put(next, now, old !== undefined && place(next, old));
    }
    const graph = open ? kept.graph : this.whole(kept.graph, now);
    if (!changesBetween(kept.base, now).length) return open ? this.refresh() : this.put(graph, now);
    const same = this.fromGraph(graph, now);
    if (!same.problems.length && !changesBetween(now, same.values).length) {
      if (!open) return this.put(graph, now);
      // This canvas was just saved, here or by someone who meant the same.
      this.base = now;
      this.read();
      this.keep();
      return this.refresh();
    }
    const mine = this.fromGraph(graph, kept.base),
      merged = applyChanges(now, changesBetween(kept.base, mine.values));
    // What cannot be brought together stays as it is, and saving it asks what to do.
    if (mine.problems.length || merged.conflicts)
      return open ? this.refresh() : this.put(graph, kept.base);
    const next = this.toGraph(merged.values);
    return this.put(next, now, place(next, graph));
  }
  private edits({ base, graph }: Draft) {
    const { values, problems } = this.fromGraph(this.whole(graph, base), base);
    return problems.length > 0 || changesBetween(base, values).length > 0;
  }
  /** Shows a canvas that started from `base`. `placed` says that all of its cards have a place. */
  private put(graph: Graph, base: Values, placed = true) {
    if (!this.base) this.unseen = "look";
    if (!placed) this.unseen = "place";
    this.base = base;
    this.board.graph = graph;
    this.read();
    this.keep();
    this.board.open(graph);
    this.settleView();
    this.refresh();
  }
  /** Gives the cards their places and the view its start, once they are on screen to be measured. */
  private settleView() {
    if (!this.unseen || !this.base || this.shell.desk !== this) return;
    if (this.unseen === "place") this.board.tidy(this.shell.canvas.height, false);
    this.unseen = undefined;
    this.shell.canvas.begin();
    if (this.wanted !== undefined) this.goTo(this.wanted);
  }
  shown() {
    this.settleView();
  }

  private edited() {
    if (!this.base) return;
    const before = JSON.stringify(this.reading);
    this.read();
    this.keep();
    // The run went another way than the one that is drawn now. Moving a card changes nothing.
    if (JSON.stringify(this.reading) === before) return;
    this.run?.stop?.();
    this.run = undefined;
    if (this.pipe.derived) {
      // From where a new canvas starts, so that edits do not push the cards further each time.
      const { nodes } = this.toGraph(this.reading.values);
      for (const n of this.board.graph.nodes) n.x = nodes.find((o) => o.id === n.id)?.x ?? n.x;
      this.board.tidy(this.shell.canvas.height, false);
      if (this.board.selected) this.shell.canvas.reveal(this.board.selected);
    }
    // On a wide screen it stands next to the canvas, and says what saving would change.
    this.panel.render();
  }
  private read() {
    if (!this.base) return;
    this.reading = this.fromGraph(this.board.graph, this.base);
    this.changes = changesBetween(this.base, this.reading.values);
  }
  private keep() {
    const base = this.base!,
      { nodes, wires } = this.board.graph,
      draft = !equalJson(meaning(this.board.graph), meaning(this.toGraph(base))),
      kept: Kept = draft
        ? { base, graph: structuredClone(this.board.graph) }
        : { graph: { nodes: nodes.map((n) => ({ ...n, params: {} })), wires } };
    void this.store.set(this.key, kept);
    if (this.pipe.docs && this.doc) this.keepDraft(!this.pipe.docs.has(this.base!, this.doc));
  }
  private get draftsKey() {
    return `drafts:${this.pipe.id}:${this.server.env ?? ""}`;
  }
  private keepDraft(on: boolean) {
    if (this.drafts.includes(this.doc) === on) return;
    this.drafts = on ? [this.doc, ...this.drafts] : this.drafts.filter((id) => id !== this.doc);
    void this.store.set(this.draftsKey, this.drafts);
  }
  /** Something a feature looked up by itself arrived, and what the canvas says may depend on it. */
  check() {
    this.read();
    this.refresh();
  }
  /** Draws again what depends on more than the canvas itself. */
  refresh() {
    if (this.shell.desk !== this) return;
    // What the cards say sets their height, and the wires follow that.
    this.shell.tick();
    this.shell.canvas.select();
    this.shell.redraw();
    this.panel.render();
  }

  private get sources() {
    return this.pipe.sources(this.doc, this.server);
  }
  /** Whether this device may save here. Settings of the phone in hand are always its own. */
  private get allowed() {
    const { can } = this.server.here ?? {},
      starts = this.pipe.starts?.(this.reading.values, this.changes) === true;
    return this.sources.every(
      (s) =>
        s.from === "phone" ||
        !this.changes.some((c) => s.paths.includes(c.path)) ||
        // A task starts work, and is no setting of that computer.
        (s.from === "tasks"
          ? can?.operate === true
          : s.from === "memory"
            ? can?.providers === true
            : s.from === "tools"
              ? !this.see.get("tools.about")?.locked.includes(this.doc) &&
                this.changes.every((c) =>
                  c.path === "servers" ? can?.providers === true : can?.settings === true,
                )
              : can?.settings === true && (!starts || can.operate)),
    );
  }
  async save() {
    const { problems } = this.reading;
    if (problems.length) {
      toast(problems[0]!.text);
      if (problems[0]!.node !== undefined) this.goTo(problems[0]!.node);
      return;
    }
    if (this.saving || !this.base || !this.changes.length) return;
    this.saving = true;
    this.refresh();
    const { turn } = this,
      drawn = JSON.stringify(this.board.graph);
    try {
      const kept = await this.send(this.changes, this.server.env);
      if (turn !== this.turn) return;
      this.latest = { ...this.latest, ...kept };
      this.base = { ...this.base, ...kept };
      this.read();
      // An older computer drops what it does not know, and then the canvas shows what it kept.
      const other = this.changes.length > 0 && JSON.stringify(this.board.graph) === drawn;
      if (other) this.start(this.base);
      this.keep();
      toast(other ? "המחשב לא שמר הכול כמו שביקשת. כאן מופיע מה ששמור" : "נשמר");
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      if (e.code === "conflict" && turn === this.turn) this.conflict(e.data as Values);
      else if (e.code === "unknown") toast("לא ברור אם זה נשמר. מה ששמור יופיע כאן כשהמחשב יענה");
      else toast(e.message);
    } finally {
      this.saving = false;
      this.refresh();
    }
  }
  /** Saves changes on that computer, where each of them belongs, and answers what is there now. */
  private async send(changes: readonly StudioChange[], env: string | null, sources = this.sources) {
    const saved: Values[] = [];
    for (const { from, paths } of sources) {
      const own = changes.filter((c) => paths.includes(c.path));
      if (own.length)
        saved.push(await this.server.ask(SAVE[from], { changes: own }, undefined, env));
    }
    return Object.assign({}, ...saved) as Values;
  }
  /** Draws saved settings, with the cards where they are. */
  private start(values: Values) {
    const next = this.toGraph(values);
    this.put(next, values, place(next, this.board.graph));
  }
  /** The changes of settings that someone else changed too. */
  private get clashes() {
    return this.changes.filter(
      ({ path, base, next }) => mergeEdit(this.latest?.[path] ?? null, base, next) === undefined,
    );
  }
  private conflict(now: Values) {
    const { turn } = this,
      { env } = this.server,
      saved = { ...this.latest, ...now },
      done = (f: () => unknown) => () => {
        void this.shell.close();
        // Another canvas may be open by now.
        if (turn === this.turn) void f();
      };
    this.latest = saved;
    const { clashes } = this,
      mine = { ...saved, ...Object.fromEntries(clashes.map((c) => [c.path, c.next])) };
    this.shell.sheet("ההגדרה השתנתה בינתיים", [
      h("p", {}, "מישהו שמר כאן משהו אחר אחרי שהתחלת, במכשיר אחר או דרך סוכן."),
      h("h3", {}, "מה ישתנה אם תישמר הגרסה שלך"),
      differences(this, saved, mine).map((d) =>
        line(this, { text: d.text }, { title: d.title, look: "warn" }),
      ),
      h(
        "div",
        { class: "actions" },
        button(
          "לשמור את שלי",
          "check",
          done(async () => {
            const changes = this.changes.map(({ path, base, next }) => {
              const current = this.latest![path] ?? null;
              return { path, base: current, next: mergeEdit(current, base, next) ?? next };
            });
            try {
              const kept = await this.send(changes, env);
              if (turn !== this.turn) return;
              this.latest = { ...this.latest, ...kept };
              this.start(this.latest);
              toast("נשמר");
            } catch (e) {
              complain(e);
            }
          }),
          { class: "b main" },
        ),
        button(
          "להשאיר את מה ששמור",
          undefined,
          done(() => {
            const both = this.clashes.map((c) => c.path),
              rest = this.changes.filter((c) => !both.includes(c.path)),
              merged = applyChanges(this.latest!, rest);
            this.back(
              rest.length ? "שאר השינויים שלך עוד כאן, ועוד לא נשמרו" : "כאן מופיע מה ששמור",
              merged.conflicts ? undefined : merged.values,
            );
          }),
          { class: "b" },
        ),
      ),
    ]);
  }
  /** Shows what is saved now, with changes on top of it, in a way that can be taken back. */
  private back(said: string, values: Values = this.latest!) {
    const { base, turn } = this,
      { graph } = this.board,
      next = this.toGraph(values);
    this.put(next, this.latest!, place(next, graph));
    toast(said, {
      label: "להחזיר",
      run: () => {
        if (turn === this.turn) this.put(graph, base!);
      },
    });
  }
  /** Goes back to what is saved. The undo button brings the draft back. */
  private discard() {
    const { docs } = this.pipe;
    if (docs && !docs.has(this.base!, this.doc)) {
      const { doc } = this,
        { graph } = this.board;
      void this.store.set(this.key, undefined);
      this.keepDraft(false);
      void this.openDoc("");
      toast("הטיוטה נמחקה", { label: "להחזיר", run: () => void this.openDoc(doc, () => graph) });
      return;
    }
    // Undo cannot go back to a draft from before something else was saved.
    if (changesBetween(this.base!, this.latest!).length) return this.back("השינויים בוטלו");
    const next = this.toGraph(this.base!),
      placed = place(next, this.board.graph);
    this.board.replace(next);
    if (!placed) this.board.tidy(this.shell.canvas.height, false);
    toast("השינויים בוטלו", { label: "להחזיר", run: () => this.board.undo() });
  }

  /** Brings a card into view and opens it. In a feature with many canvases, a canvas. */
  goTo(at: string) {
    const list = this.docs;
    this.wanted = undefined;
    if (list?.some((d) => d.id === at)) {
      if (at !== this.doc) void this.openDoc(at);
    } else if (!this.base || list === undefined) this.wanted = at;
    else if (this.board.node(at)) this.shell.show(at);
  }
  /** Shows a run on the canvas, or nothing. */
  look(run: Run | undefined) {
    const shown = this.run;
    this.run = run;
    if (shown?.stop !== run?.stop) shown?.stop?.();
    this.refresh();
    if (run && !shown) this.shell.canvas.uncover();
  }
  /** Opens one of the tabs next to the canvas, on a narrow screen in a sheet. */
  openTab(id: string) {
    this.panel.show(id);
    if (this.shell.narrow.matches) this.shell.read();
  }

  /** The canvases of this feature. `null` when there is no list here. */
  private get docs() {
    const { docs } = this.pipe;
    return docs ? docs.list(this.see, this.base) : null;
  }
  async openDoc(id: string, start?: (values: Values) => Graph) {
    this.doc = id;
    this.any = false;
    void this.store.set(`doc:${this.pipe.id}`, id);
    await this.follow(start);
  }
  /** What is saved at some paths right now. */
  private once({ from, paths }: Source) {
    return new Promise<Values>((resolve, reject) => {
      const stop = this.server.watch(from, { paths }, resolve, reject);
      setTimeout(() => {
        stop();
        reject(new Refusal("not_connected", ""));
      }, 20_000);
    });
  }
  /** Asks first where there is no way back. */
  private askDelete(doc: Doc) {
    const { final } = this.pipe.docs!;
    if (final === undefined) return void this.deleteDoc(doc);
    this.shell.sheet(`למחוק את "${doc.title}"?`, [
      h("p", {}, final),
      h(
        "div",
        { class: "actions" },
        button(
          "למחוק",
          "trash",
          () => {
            void this.shell.close();
            void this.deleteDoc(doc);
          },
          { class: "b bad" },
        ),
        button("להשאיר", undefined, () => void this.shell.close(), { class: "b" }),
      ),
    ]);
  }
  /** Deletes one canvas from the settings themselves. */
  private async deleteDoc({ id, title }: Doc) {
    const sources = this.pipe.sources(id, this.server),
      { doc } = this,
      { env } = this.server,
      { final, first } = this.pipe.docs!;
    try {
      const was: Values = Object.assign(
          {},
          ...(await Promise.all(sources.map((s) => this.once(s)))),
        ),
        without = this.pipe.docs!.without?.(was, id);
      if (!without) return;
      // Closed first, so that its end does not look like someone else's doing.
      if (id === doc && !first) await this.openDoc("");
      await this.send(changesBetween(was, without), env, sources);
      if (id === this.doc) await this.openDoc("");
      toast(
        `"${title}" נמחק`,
        final === undefined
          ? {
              label: "להחזיר",
              run: () => void this.send(changesBetween(without, was), env, sources).catch(complain),
            }
          : undefined,
      );
    } catch (e) {
      complain(e);
      if (id === doc && !this.doc) void this.openDoc(doc);
    }
  }

  title = (id: string) => this.face.title(id);
  offers = (def: NodeDef) => this.sources.length > 0 && (this.pipe.offers?.(def, this) ?? true);
  saveAs = (name: string) =>
    this.keepSaved([
      { id: freshId(), name, graph: structuredClone(this.board.graph) },
      ...this.saved,
    ]);
  drop = (id: string) => this.keepSaved(this.saved.filter((c) => c.id !== id));
  private async keepSaved(saved: readonly SavedCanvas[]) {
    this.saved = saved;
    await this.store.set(`canvases:${this.pipe.id}`, saved);
  }
  load(graph: Graph) {
    if (!this.base) return;
    const all = this.whole(graph, this.base);
    this.board.replace(
      this.pipe.derived ? this.toGraph(this.fromGraph(all, this.base).values) : all,
    );
  }
  /** The canvases of this feature, above the ready-made ones in the same sheet. */
  more() {
    const { docs } = this.pipe,
      list = this.docs;
    if (!docs || list === null) return undefined;
    return [
      h("h3", {}, docs.title),
      this.drafts.map((id) =>
        h(
          "button",
          {
            type: "button",
            class: `item${id === this.doc ? " on" : ""}`,
            onclick: () => {
              void this.shell.close();
              void this.openDoc(id);
            },
          },
          h("span", { class: "grow" }, h("strong", {}, "טיוטה"), h("small", {}, "עוד לא נשמרה")),
          id === this.doc ? icon("check") : undefined,
        ),
      ),
      list?.length
        ? list.map((d) =>
            h(
              "div",
              { class: "row" },
              h(
                "button",
                {
                  type: "button",
                  class: `item grow${d.id === this.doc ? " on" : ""}`,
                  onclick: () => {
                    void this.shell.close();
                    void this.openDoc(d.id);
                  },
                },
                h("span", { class: "grow" }, h("strong", {}, d.title), h("small", {}, d.note)),
                d.id === this.doc ? icon("check") : undefined,
              ),
              !docs.without || (this.base && !docs.without(this.base, d.id))
                ? undefined
                : iconButton("מחיקה", "trash", () => {
                    void this.shell.close();
                    this.askDelete(d);
                  }),
            ),
          )
        : h("p", { class: "empty" }, list ? "עוד אין כאן כלום" : (this.see.lost ?? "טוען")),
      docs.starts.length ? h("h3", {}, "להתחיל חדש") : undefined,
      docs.starts.map((s) =>
        h(
          "button",
          {
            type: "button",
            class: "item",
            onclick: () => {
              void this.shell.close();
              void this.openDoc(docs.newId(), (values) => s.graph(this.see, values));
            },
          },
          icon("plus"),
          h("span", { class: "grow" }, h("strong", {}, s.title), h("small", {}, s.note)),
        ),
      ),
    ];
  }

  field(_id: string, f: Field, edit: FieldEdit) {
    if (f.type === "model") return modelField(f, edit, this.see);
    if (f.type === "models") return modelsField(f, edit, this.see);
    if (f.type === "thread") return threadField(f, edit, this.see, this.server);
    return undefined;
  }
  above(id: string) {
    const { problems, warnings } = this.reading;
    return [
      this.run?.above?.(id),
      ...problems.filter((p) => p.node === id).map((p) => h("p", { class: "said bad" }, p.text)),
      ...warnings.filter((w) => w.node === id).map((w) => h("p", { class: "said warn" }, w.text)),
    ];
  }
  below(id: string) {
    return this.pipe.below?.(this.board.node(id)!, this);
  }
  /** A link of a chain can trade places without pulling three wires by hand. */
  actions(id: string) {
    const { board } = this;
    return ([-1, 1] as const).map((by) =>
      board.beside(id, by) === undefined
        ? undefined
        : button(
            by < 0 ? "מוקדם יותר" : "מאוחר יותר",
            by < 0 ? "up" : "down",
            () => {
              board.shift(id, by);
              this.shell.again();
            },
            { class: "b" },
          ),
    );
  }

  private get main() {
    const { main } = this.pipe;
    return main?.offered?.(this) === false ? undefined : main;
  }
  bar(): Bar {
    const { here, envs } = this.server,
      { main } = this,
      { problems, warnings } = this.reading,
      away = here !== undefined && here.state !== "on",
      where = envs.length > 1 && here ? ` ב־${here.label}` : "",
      headline = this.base ? (this.pipe.headline?.(this.reading.values, this.see) ?? "") : "",
      idle = !this.sources.length;
    const state = (): readonly [string, Bar["tone"]] => {
      if (this.saving) return ["שומר", ""];
      if (idle) return ["", ""];
      if (!this.base)
        return [this.trouble?.message ?? (away ? "המחשב לא מחובר" : "טוען"), away ? "warn" : ""];
      if (problems.length)
        return [
          problems.length > 1 ? `${problems.length} דברים לתקן לפני השמירה` : problems[0]!.text,
          "bad",
        ];
      if (this.changes.length) {
        if (away) return ["המחשב לא מחובר. הטיוטה שמורה כאן", "warn"];
        if (!this.allowed) return ["לחיבור הזה אין הרשאה לשנות את זה", "warn"];
        if (this.clashes.length) return ["חלק מזה השתנה בינתיים גם במקום אחר", "warn"];
        return ["יש שינויים שעוד לא נשמרו", "warn"];
      }
      if (warnings.length) return [warnings[0]!.text, "warn"];
      return [`הכול שמור${where}`, ""];
    };
    const [text, tone] = state(),
      ready = !this.saving && (problems.length > 0 || (this.allowed && !away));
    return {
      go: idle
        ? { label: "לבחור או להתחיל", icon: "boards" }
        : this.dirty
          ? { label: "לשמור", icon: "check", ...(ready ? {} : { look: "off" as const }) }
          : main && this.base
            ? { label: main.label, icon: main.icon }
            : { label: "לשמור", icon: "check", look: "off" },
      time: headline,
      text,
      tone: tone ?? "",
      second: this.dirty && !this.saving ? "לבטל שינויים" : "",
    };
  }
  go() {
    if (!this.sources.length) this.shell.boards();
    else if (this.dirty) void this.save();
    else this.main?.run(this);
  }
  second() {
    if (this.dirty) this.discard();
  }
  peek() {
    const open = this.docs?.find((d) => d.id === this.doc);
    return { text: "", rest: open ? `${open.title} · ${this.panel.titles}` : this.panel.titles };
  }

  private nameComputer() {
    const { here, envs } = this.server,
      label = here?.label ?? "מחשב";
    this.computer.hidden = envs.length < 2;
    this.computer.querySelector("span")?.remove();
    this.computer.append(h("span", {}, label));
    this.computer.setAttribute("aria-label", `המחשב: ${label}`);
  }
  private computers() {
    const STATES = { on: "מחובר", connecting: "מתחבר", off: "לא מחובר" };
    this.shell.sheet(
      "באיזה מחשב?",
      this.server.envs.map((e) =>
        h(
          "button",
          {
            type: "button",
            class: `item${e.id === this.server.env ? " on" : ""}`,
            onclick: () => {
              void this.shell.close();
              this.server.choose(e.id);
            },
          },
          icon("computer"),
          h("span", { class: "grow" }, h("strong", {}, e.label), h("small", {}, STATES[e.state])),
          e.id === this.server.env ? icon("check") : undefined,
        ),
      ),
    );
  }
}

/** What the cards of a pipeline say: their settings, and what went wrong or happened there. */
class PipeFace implements Face {
  private readonly desk: PipeDesk;
  constructor(desk: PipeDesk) {
    this.desk = desk;
  }
  title(id: string) {
    const { board, pipe, see } = this.desk;
    return pipe.name?.(board.node(id)!, see) ?? board.def(id).title;
  }
  card(id: string, live: HTMLElement): CardFace {
    const { board, pipe, see } = this.desk,
      def = board.def(id),
      { power } = def,
      words = h("div", { class: "words" }),
      on = () => board.node(id)!.params[power!] === true,
      flip = power
        ? h("button", {
            type: "button",
            class: "flip",
            role: "switch",
            "data-act": "",
            "aria-label": def.fields.find((f) => f.id === power)?.label,
            onclick: () => board.setParam(id, power, !on()),
          })
        : undefined;
    live.append(words);
    return {
      ...(flip ? { button: flip } : {}),
      update: () => {
        const node = board.node(id)!,
          text = pipe.says?.(node, see, this.desk) ?? settingsOf(def, node, see);
        if (words.textContent !== text) words.textContent = text;
        flip?.setAttribute("aria-checked", String(on()));
      },
    };
  }
  foot(id: string): ReturnType<Face["foot"]> {
    const { reading, run } = this.desk,
      done = run?.says.get(id);
    if (done) return done;
    const bad = reading.problems.find((p) => p.node === id);
    if (bad) return [bad.text, "failed"];
    const still = this.still(id);
    if (still !== undefined) return [still, "off"];
    const warning = reading.warnings.find((w) => w.node === id);
    return warning ? [warning.text, "slow"] : ["", ""];
  }
  get path() {
    return this.desk.run?.path;
  }
  took(wire: Wire) {
    return this.desk.run?.took?.(wire) ?? true;
  }
  idle(id: string) {
    return this.still(id) !== undefined;
  }
  private still(id: string) {
    const { board, pipe } = this.desk,
      node = board.node(id)!,
      { power } = board.def(id);
    return power !== undefined && node.params[power] !== true
      ? "כבוי"
      : pipe.idle?.(node, this.desk);
  }
  get banner() {
    const { run } = this.desk;
    return run && { text: run.title, close: () => this.desk.look(undefined) };
  }
}
/** The settings of a card in one line. */
const settingsOf = (def: NodeDef, node: BoardNode, see: See) =>
  def.fields
    .filter((f) => f.id !== def.power && (!f.when || f.when(node.params)))
    .map((f) => see.say(f, node.params))
    .filter(Boolean)
    .join(" · ");

export const pipeFeature = (pipe: Pipe, server: Server, store: Store): Feature => ({
  id: pipe.id,
  title: pipe.title,
  note: pipe.note,
  icon: pipe.icon,
  open: (shell) => PipeDesk.open(pipe, shell, server, store),
});
