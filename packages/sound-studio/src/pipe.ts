import { applyChanges, changesBetween, mergeEdit } from "@t3tools/client-runtime/studio/changes";
import type {
  StudioChange,
  StudioToolAction,
  StudioTopic,
  StudioTopics,
  StudioValues,
} from "@t3tools/client-runtime/studio/protocol";
import type { Voice } from "./app.ts";
import { sameCanvas } from "./bind.ts";
import {
  COLUMN,
  fits,
  ROW,
  sameWire,
  wireKey,
  type BoardNode,
  type Field,
  type Graph,
  type Kit,
  type NodeDef,
  type Wire,
} from "./board.ts";
import type { Documents } from "./browse.ts";
import { builder } from "./builder.ts";
import type { CardFace, Face } from "./canvas.ts";
import { differences } from "./differences.ts";
import { OWN } from "./extras.ts";
import { button, complain, fill, h, toast } from "./dom.ts";
import { fieldView, type FieldEdit } from "./fields.ts";
import { modelField, modelsField, projectsField, threadField } from "./pickers.ts";
import { askOf, NOTHING, OFF, PipeEdit, type Source } from "./pipe-edit.ts";
import { line, PipePanel, type Tab } from "./pipe-panel.ts";
import type { See } from "./see.ts";
import { Refusal, type Server } from "./server.ts";
import { Shelf } from "./shelf.ts";
import type { Bar, Desk, Feature, Preset, Shell } from "./shell.ts";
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
/** A run that the canvas shows: the way it took, and what each card did. */
export interface Run {
  readonly title: string;
  readonly path: ReadonlySet<string>;
  readonly returned?: boolean;
  /** Reopen this run’s details from the canvas. */
  details?(): void;
  /** Whether it took a wire between two of its cards. Without it, all of them. */
  took?(wire: Wire): boolean;
  tone?(part: string | Wire): string | undefined;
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
  /** The computer that has it, where they do not all have the same. */
  readonly env?: string;
  /** The way to start a new one that opening this one is the same as. */
  readonly start?: string;
  /** There is nothing of it to delete now. */
  readonly bare?: boolean;
}
export interface Docs {
  /** Names the list, such as "המשימות". */
  readonly title: string;
  /** `undefined` until the app told what there is, and `null` where this device has none of them. */
  list(see: See, base: Values | undefined): readonly Doc[] | undefined | null;
  /** What to open until one is chosen, or when that one is gone. Without it, nothing. */
  first?(values: Values): string | undefined;
  /** What the empty canvas says while none is open. */
  readonly none?: string;
  newId(): string;
  /** Whether this one is saved. A new one is only a draft on this page until then. */
  has(values: Values, id: string): boolean;
  /** The settings after deleting it, or nothing when it cannot be deleted. Without it, none can. */
  without?(values: Values, id: string): Values | undefined;
  /** What deleting one loses for good, where saving it again would not bring everything back. */
  readonly final?: string;
  /** Said instead of deleting, where the canvas stays and only what it has for itself goes. */
  readonly clears?: {
    readonly label: string;
    ask(title: string): string;
    done(title: string): string;
  };
  /** The canvas that a link opens on a computer, also when the list does not show it. */
  opens?(at: string, env: string | null): string | undefined;
  /**
   * The computer that a canvas is tied to. Nothing else opens in place of one that is gone, because
   * an edit would then change something that nobody chose.
   */
  on?(id: string): string | undefined;
  /** What the empty canvas says when that one is gone. */
  readonly gone?: string;
  /** Ways to start a new one. */
  readonly starts: readonly {
    /** The same as the id of a ready-made canvas, when both are one template. */
    readonly id?: string;
    readonly title: string;
    readonly note: string;
    /** `extras` says whether there is a place for cards that the settings do not know. */
    graph(see: See, values: Values, extras: boolean): Graph;
  }[];
}

/** Live pictures on some of the cards, such as what the camera sees. */
export interface Pictures {
  readonly showing: boolean;
  /** After every change of the canvas, before its cards are drawn. */
  draw(edit: PipeEdit): void;
  /** The picture of a card that has one. */
  of(id: string): HTMLElement | undefined;
  /** Whether the canvas is on screen. What makes the pictures stops when it is not. */
  look(on: boolean): void;
  pause(paused: boolean): void;
}

/**
 * One pipeline of the system on the canvas. `toGraph` and `fromGraph` are the whole meaning of it:
 * the first draws saved settings, and the second reads them back from what a person changed.
 * Saving and permissions are the same for all of them and live in `PipeEdit`, drafts and
 * conflicts in `PipeDesk`.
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
  /** Which cards carry the words of this person, and which only those of others. */
  speakers?(graph: Graph): ReadonlyMap<string, "mine" | "other">;
  readonly feedback?: { readonly from: string; readonly to: string; readonly label: string };
  /** The part of the list of steps that can be used here. Without it, all of it. */
  offers?(def: NodeDef, now: PipeEdit): boolean;
  /** Said next to a step in that list, such as the size of its download. */
  extra?(def: NodeDef): string | undefined;
  /** Kinds of card that take each other's place, where one of them is always there. */
  readonly trades?: readonly string[];
  /**
   * Where the settings of a canvas are. `doc` is empty in a feature with one canvas, and until one
   * is chosen in a feature with many. With no sources there is nothing to show yet.
   */
  sources(doc: string, server: Server): readonly Source[];
  /**
   * The computer that the canvas is about, where they are not alike, such as the one that has the
   * project of a new task. Without it, the one that has the canvas, or else any of them.
   */
  on?(edit: PipeEdit): string | undefined;
  /** What the canvas knows of its computer. */
  readonly topics?: readonly PlainTopic[];
  /** What it knows of every computer, because each has its own part, such as the runs. */
  readonly each?: readonly PlainTopic[];
  readonly docs?: Docs;
  toGraph(values: Values, see: See, doc: string): Graph;
  /** Bring a saved canvas from an older client into the device's current format. */
  restore?(graph: Graph, see: See): Graph;
  fromGraph(graph: Graph, base: Values, see: See, doc: string): Reading;
  /** Follows a change of one card with what goes along with it. `key` is empty for a new card. */
  settle?(graph: Graph, node: BoardNode, key: string, base: Values | undefined, see: See): void;
  /** Runs at the end of every edit. For wires that follow from which cards there are. */
  arrange?(graph: Graph, base: Values | undefined, doc?: string): void;
  /** The ids that cards have once they are saved, by the ids that they have now, where those differ. */
  savedIds?(graph: Graph): ReadonlyMap<string, string>;
  /** The settings alone decide which cards there are and where they stand, so an edit moves them. */
  readonly derived?: true;
  /** A card's own name, when its kind is not enough. */
  name?(node: BoardNode, see: See): string | undefined;
  /** What a card explains about itself, when that of its kind does not fit. */
  hint?(node: BoardNode): string | undefined;
  /** The middle of a card. Without it the card lists its settings. */
  says?(node: BoardNode, see: See, now: PipeEdit): string | undefined;
  cardAction?(id: string, desk: PipeDesk): { el: HTMLElement; update(): void } | undefined;
  /** Made once for each open page. */
  pictures?(server: Server): Pictures;
  /** Why a card does nothing now, when that is not its own switch, such as "כבוי". */
  idle?(node: BoardNode, now: PipeEdit): string | undefined;
  /** What does not happen yet, for a card that T3 Code cannot run. An agent can be sent to build it. */
  lacks?(node: BoardNode, see: See): string | undefined;
  /** Where the code behind this pipeline is, for that agent. */
  readonly code?: string;
  /** A word or two on how it stands, such as "פועל". */
  headline?(values: Values, see: See): string;
  saveLabel?(edit: PipeEdit): string | undefined;
  presets?(now: PipeEdit): readonly Preset[];
  readonly tabs: readonly Tab[];
  /** The main button while there is nothing to save. */
  readonly main?: {
    readonly label: string;
    readonly icon: string;
    readonly draft?: boolean;
    /** Keep Play in the thread header even while the draft has a separate Save button. */
    readonly playWhileEditing?: boolean;
    stopping?(desk: PipeDesk): boolean;
    /** Whether it can be done with this canvas, here. Without it, always. */
    offered?(desk: PipeDesk): boolean;
    run(desk: PipeDesk): void;
  };
  /** A choice that changes which settings the card offers. */
  above?(node: BoardNode, desk: PipeDesk): HTMLElement | undefined;
  /** What stands under the settings of a card, such as a button that leads elsewhere. */
  below?(node: BoardNode, desk: PipeDesk): HTMLElement | undefined;
  /** Whether saving these takes the permission to start work, such as agents, on top of settings. */
  starts?(values: Values, changes: readonly StudioChange[]): boolean;
  /** The page of the app's settings on the same subject. */
  readonly settings?: string;
  /** Some of its cards can use the voices that the sound canvas recorded. */
  readonly voices?: true;
  /**
   * About one chat, which the app names when it opens the canvas. The page then offers nothing
   * else: no other pipelines, no ready-made or saved canvases and no steps of one's own.
   */
  readonly alone?: true;
  /**
   * Follows what happens to one thing, such as a video, on a canvas that has no settings and so
   * nothing to save. Runs only while the canvas is on screen. `show` gets the whole canvas each
   * time, and `say` why there is nothing newer to show. Answers how to stop.
   */
  monitor?(
    desk: PipeDesk,
    show: (graph: Graph, run: Run) => void,
    say: (text: string) => void,
  ): () => void;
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

/** Puts new cards at the end of their row, which is on the left, and leaves the others alone. */
function beside(next: Graph, old: Graph) {
  const placed = next.nodes.filter((n) => old.nodes.some((o) => o.id === n.id)),
    fedBy = (id: string) => next.wires.find((w) => w.to === id)?.from;
  for (const n of next.nodes) {
    if (placed.includes(n)) continue;
    const from = fedBy(n.id),
      row = placed.filter((o) => fedBy(o.id) === from),
      above = placed.find((o) => o.id === from);
    n.x = row.length ? Math.min(...row.map((o) => o.x)) - COLUMN : (above?.x ?? 0);
    n.y = row.length ? Math.max(...row.map((o) => o.y)) : (above?.y ?? 0) + ROW;
    placed.push(n);
  }
  return next;
}

interface Kept {
  readonly graph: Graph;
  /** The settings that a draft started from. Without one, the graph only says where cards stand. */
  readonly base?: Values;
  /** The computer that has the canvas, where they do not all have the same. */
  readonly env?: string;
}
type Draft = Required<Pick<Kept, "graph" | "base">>;
type Start = (values: Values) => Graph;

/** The canvas of one pipeline, between what the server has saved and what a person changes. */
export class PipeDesk extends PipeEdit implements Desk {
  readonly shell: Shell;
  readonly face: PipeFace;
  readonly panel: PipePanel;
  readonly begins = true;
  capture?:
    | {
        readonly bar: Bar;
        readonly transcript: string;
        active(part: string | Wire): boolean;
        tone(part: string | Wire): string | undefined;
        history(id: string): HTMLElement | undefined;
        meter(id: string): string | undefined;
        finish(): void;
        cancel(): void;
      }
    | undefined;
  get moving() {
    return !!this.capture;
  }
  readonly pictures: Pictures | undefined;
  /** What is saved now, also where the draft could not take it in. */
  private latest: Values | undefined;
  run: Run | undefined;
  private readonly shelf: Shelf;
  readonly store: Store;
  private readonly stops: (() => void)[] = [];
  private trouble: { readonly message: string } | undefined;
  private onScreen = false;
  private unwatch: (() => void) | undefined;
  /** A person moved cards of a canvas that is only followed, so they stay where they are. */
  private byHand = false;
  /** Only metadata for the open canvas. Never retain settings, voice samples or chat text here. */
  readonly sourcesNow = new Map<Source, { at: number; error?: string }>();
  private openedByDefault: { id: string; env?: string | undefined } | undefined;
  private get defaultKey() {
    return `open-default:${this.pipe.id}`;
  }
  get startHere() {
    const start = this.openedByDefault;
    return (
      !!start &&
      start.id === this.doc &&
      (!start.env || start.env === (this.place ?? this.server.env))
    );
  }
  get canSetStart() {
    return (
      !!this.doc &&
      !!this.base &&
      this.store.lasting &&
      !!this.pipe.docs?.has(this.base, this.doc) &&
      !!this.docTitle
    );
  }
  async toggleStart() {
    const next = this.startHere ? undefined : { id: this.doc, env: this.selectedDoc?.env };
    await this.store.set(this.defaultKey, next ?? null);
    this.openedByDefault = next;
    this.refresh();
  }
  /** The open canvas is tied to a computer that does not have it, so there is nothing to edit. */
  private gone = false;
  private saving = false;
  /** Counts the times that this desk started over, so a late answer cannot mix two canvases. */
  private turn = 0;
  /** What the open canvas begins with. Unset until this device looked up what it keeps of it. */
  private begin: { kept: Kept | undefined; start: Start | undefined } | undefined;
  /** The canvas was not on screen yet: its cards may need places, and the view a start. */
  private unseen: "place" | "look" | undefined;
  private wanted: string | undefined;
  private loadingVoices = false;
  /** Nobody chose one of many canvases yet, so the first of the list is as good as any. */
  private any = true;
  /** New canvases that were not saved yet, by id. The list shows them too. */
  private drafts: readonly string[] = [];

  private constructor(pipe: Pipe, shell: Shell, server: Server, store: Store, shelf: Shelf) {
    super(pipe, server);
    this.shell = shell;
    this.store = store;
    this.shelf = shelf;
    this.face = new PipeFace(this);
    this.panel = new PipePanel(this);
    const pictures = (this.pictures = pipe.pictures?.(server));
    // The first to hear of a change, so the page finds the pictures when it draws the cards.
    if (pictures) this.board.onChange((part) => part === "graph" && pictures.draw(this));
    server.onEnv((moved) => {
      if (moved) this.capture?.cancel();
      if (moved || (this.trouble && server.here?.state === "on")) this.listen();
      this.heard();
    });
    for (const topic of pipe.each ?? [])
      server.watchEach(
        topic,
        null,
        (all) => {
          this.see.setEach(topic, all);
          this.heard();
        },
        (no) => {
          this.see.lost = no.message;
          this.refresh();
        },
      );
  }
  static async open(pipe: Pipe, shell: Shell, server: Server, store: Store) {
    const shelf = await Shelf.open(pipe.id, store, server),
      desk = new PipeDesk(pipe, shell, server, store, shelf);
    if (pipe.docs) {
      const saved = await store.get<string | { id: string; env?: string } | null>(desk.defaultKey);
      desk.openedByDefault = typeof saved === "string" ? { id: saved } : (saved ?? undefined);
      desk.place = desk.openedByDefault?.env;
      desk.doc = desk.openedByDefault?.id || (await store.get<string>(`doc:${pipe.id}`)) || "";
    }
    void desk.follow();
    return desk;
  }

  get dirty() {
    return this.changes.length > 0 || this.reading.problems.length > 0;
  }
  private get key() {
    return `draft:${this.pipe.id}:${this.doc}`;
  }

  /**
   * Reads the settings behind the canvas, and hears about every change of them from now on.
   * `start` is what a new canvas begins with, before anything of it is saved.
   */
  private async follow(start?: Start) {
    this.capture?.cancel();
    const turn = ++this.turn;
    for (const stop of this.stops.splice(0)) stop();
    this.unwatch?.();
    this.byHand = false;
    this.begin = undefined;
    this.sourcesNow.clear();
    this.base = undefined;
    this.latest = undefined;
    this.reading = NOTHING;
    this.changes = [];
    this.trouble = undefined;
    this.gone = false;
    this.run?.stop?.();
    this.run = undefined;
    this.board.open({ nodes: [], wires: [] });
    const kept = start ? undefined : this.usable(await this.store.get<Kept>(this.key));
    if (this.pipe.docs) this.drafts = (await this.store.get<string[]>(this.draftsKey)) ?? [];
    if (turn !== this.turn) return;
    this.begin = { kept, start };
    this.place ??= this.pipe.docs?.on?.(this.doc) ?? kept?.env;
    this.settleOn();
    this.listen();
  }
  /**
   * A draft that another version of this page left may have cards or ports that are gone, and the
   * rest of it says something else. Only a canvas that was never saved is worth keeping like that.
   */
  private usable(kept: Kept | undefined): Kept | undefined {
    if (!kept?.base || fits(this.board.kit, kept.graph)) return kept;
    const { docs } = this.pipe;
    return docs && !docs.has(kept.base, this.doc) ? kept : undefined;
  }
  get openSaved() {
    return this.board.pipelineId?.startsWith("saved:") ? this.board.pipelineId.slice(6) : undefined;
  }
  override load(graph: Graph, savedId?: string, label?: string) {
    super.load(graph, savedId, label);
    if (!fits(this.board.kit, graph))
      toast("הקנבס הזה נשמר בגרסה אחרת, ומה שכבר לא קיים הושמט ממנו");
  }
  /** Something arrived about what is around the canvas. */
  private heard() {
    this.read();
    if (this.wanted !== undefined) this.goTo(this.wanted);
    else if (this.any && !this.sources.length && this.docs?.[0]) void this.openDoc(this.docs[0]);
    else if (this.settleOn()) this.listen();
    this.refresh();
  }
  /**
   * Hears everything that the canvas shows, on the computer that it works on now. With a canvas
   * that is open already, what comes is only news about it, also when it comes from another one.
   */
  private listen() {
    if (!this.begin) return;
    const { kept, start } = this.begin;
    for (const stop of this.stops.splice(0)) stop();
    this.trouble = undefined;
    this.see.forget();
    this.sourcesNow.clear();
    this.monitor();
    for (const topic of this.pipe.topics ?? [])
      this.stops.push(
        this.server.watch(
          topic,
          null,
          (data) => {
            const before = this.see.get("voice.device")?.route;
            this.see.set(topic, data);
            if (
              topic === "voice.device" &&
              this.pipe.restore &&
              this.base &&
              before !== this.see.get("voice.device")?.route
            ) {
              // The local route may arrive after the shared computer canvas.
              const old = this.board.graph;
              const graph = this.dirty ? this.pipe.restore(old, this.see) : this.toGraph(this.base);
              if (graph !== old) this.put(graph, this.base, place(graph, old));
            }
            this.heard();
          },
          (no) => {
            this.see.lost = no.message;
            this.refresh();
          },
        ),
      );
    const { sources } = this,
      parts = new Map<(typeof sources)[number], Values>();
    for (const source of sources) {
      this.sourcesNow.set(source, { at: 0 });
      this.stops.push(
        this.server.watch(
          source.from,
          askOf(source),
          (data) => {
            parts.set(source, data);
            this.sourcesNow.set(source, { at: Date.now() });
            if (sources.some((s) => !s.late && !parts.has(s))) return this.panel.render();
            this.trouble = undefined;
            const got: Values = Object.assign({}, ...parts.values());
            this.latest = got;
            if (this.base) this.arrive(got, { base: this.base, graph: this.board.graph });
            else if (start) this.put(this.whole(start(got), got), got, false);
            else this.arrive(got, kept);
          },
          (no) => {
            this.sourcesNow.set(source, { at: Date.now(), error: no.message });
            if (source.late) return this.refresh();
            this.trouble = no;
            this.refresh();
          },
        ),
      );
    }
  }

  /** Follows what a canvas without settings is about, from now on or no longer. */
  private monitor() {
    this.unwatch?.();
    this.unwatch = undefined;
    const { turn } = this;
    if (!this.onScreen || !this.begin || !this.doc) return;
    this.unwatch = this.pipe.monitor?.(
      this,
      (graph, run) => {
        if (turn === this.turn) this.follows(graph, run);
      },
      (text) => {
        if (turn !== this.turn) return;
        this.trouble = { message: text };
        this.refresh();
      },
    );
  }
  /** News of what is followed. Only other cards or wires change where things stand. */
  private follows(next: Graph, run: Run) {
    const { board, shell } = this,
      old = board.graph,
      fresh = structuredClone(next),
      same =
        place(next, old) &&
        next.nodes.length === old.nodes.length &&
        next.wires.length === old.wires.length;
    this.trouble = undefined;
    if (same) {
      for (const n of old.nodes) n.params = next.nodes.find((o) => o.id === n.id)!.params;
      return this.look(run);
    }
    this.run = run;
    this.byHand ||= board.canUndo;
    board.open(this.byHand ? beside(next, old) : fresh);
    if (!this.byHand) board.tidy(shell.canvas.height, false);
    if (!old.nodes.length) {
      const across = board.graph.nodes.map((n) => n.x);
      // A card alone in its row is wider, and only `fit` knows that. Two columns are readable whole.
      if (Math.max(...across) - Math.min(...across) <= COLUMN) shell.canvas.fit();
      else shell.canvas.begin();
    }
    this.refresh();
  }

  /** Empties the canvas. A draft of it stays on this device, and is back when the place is. */
  private lose() {
    if (this.gone) return;
    this.gone = true;
    this.turn++;
    this.base = undefined;
    this.latest = undefined;
    this.reading = NOTHING;
    this.changes = [];
    this.run?.stop?.();
    this.run = undefined;
    this.board.open({ nodes: [], wires: [] });
    this.refresh();
  }
  /** Brings what is saved now together with what the canvas has, so neither is lost. */
  private arrive(now: Values, { graph: old, base }: Partial<Kept> = {}) {
    const open = this.base !== undefined,
      kept: Draft | undefined = old && base && { graph: old, base },
      { docs } = this.pipe,
      there = docs?.has(now, this.doc) !== false;
    if (docs?.on?.(this.doc) !== undefined) {
      if (!there) return this.lose();
      if (this.gone) return void this.follow();
    }
    const first = there ? undefined : docs?.first?.(now);
    if (first !== undefined && (!kept || !this.edits(kept)))
      return void this.openDoc({ id: first });
    if (
      docs &&
      !docs.first &&
      !docs.has(now, this.doc) &&
      (!kept || docs.has(kept.base, this.doc))
    ) {
      if (!kept || !this.edits(kept)) {
        toast("מה שהיה פתוח כאן כבר לא קיים");
        return void this.openDoc();
      }
      toast("זה נמחק בינתיים. השינויים שלך נשארו כאן, ושמירה תיצור אותו מחדש");
      return this.put(open ? kept.graph : this.whole(kept.graph, now), now);
    }
    if (!kept) {
      const next = this.toGraph(now);
      return this.put(next, now, old !== undefined && place(next, old));
    }
    const graph = open ? kept.graph : this.whole(kept.graph, now);
    // A new one that shares nothing with others has nothing to bring together.
    if (docs && !docs.first && !docs.has(now, this.doc)) return this.put(graph, now);
    if (!changesBetween(kept.base, now).length) {
      if (!open) return this.put(graph, now);
      // Nothing changed, but this may be the first time that a late part of it is there.
      this.base = now;
      this.read();
      return this.refresh();
    }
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
    const diff = open ? diffGraphChanges(graph, next) : undefined;
    this.put(next, now, place(next, graph));
    if (diff && this.shell.desk === this) {
      this.shell.canvas.highlightChanges(diff);
      toast(formatGraphDiffToast(diff));
    }
    return;
  }
  private edits({ base, graph }: Draft) {
    const { values, problems } = this.fromGraph(this.whole(graph, base), base);
    return problems.length > 0 || changesBetween(base, values).length > 0;
  }
  /** Shows a canvas that started from `base`. `placed` says that all of its cards have a place. */
  private put(graph: Graph, base: Values, placed = true) {
    this.run?.stop?.();
    this.run = undefined;
    if (!this.base) this.unseen = "look";
    if (!placed) this.unseen = "place";
    this.base = base;
    this.board.graph = graph;
    this.read();
    this.keep();
    this.board.open(graph);
    this.settleView();
    if (this.settleOn()) this.listen();
    this.refresh();
  }
  /** Gives the cards their places and the view its start, once they are on screen to be measured. */
  private settleView() {
    if (!this.unseen || !this.base || this.shell.desk !== this) return;
    if (this.unseen === "place" || this.shell.canvas.overlaps())
      this.board.tidy(this.shell.canvas.height, false);
    this.unseen = undefined;
    this.shell.canvas.begin();
    if (this.wanted !== undefined) this.goTo(this.wanted);
  }
  shown() {
    if (this.pipe.voices && !this.loadingVoices) void this.hearVoices();
    this.settleView();
    this.onScreen = true;
    this.monitor();
    this.pictures?.look(true);
  }
  left() {
    this.capture?.cancel();
    if (this.run?.stop) this.look(undefined);
    this.onScreen = false;
    this.monitor();
    this.pictures?.look(false);
  }
  /** Looked up each time, because the sound canvas may have recorded another one meanwhile. */
  private async hearVoices() {
    this.loadingVoices = true;
    try {
      this.see.recorded = (await this.store.get<readonly Voice[]>("voices")) ?? [];
    } finally {
      this.loadingVoices = false;
    }
    this.check();
    if (this.wanted !== undefined && this.shell.desk === this) this.goTo(this.wanted);
  }
  extra(def: NodeDef) {
    const text = this.pipe.extra?.(def);
    return text === undefined ? undefined : [" ", h("bdi", {}, text)];
  }

  protected override edited() {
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
    if (this.settleOn()) this.listen();
    // On a wide screen it stands next to the canvas, and says what saving would change.
    this.panel.render();
  }
  private keep() {
    const base = this.base!,
      { nodes, wires } = this.board.graph,
      draft = !sameCanvas(this.board.graph, this.toGraph(base)),
      kept: Kept | undefined = draft
        ? { base, graph: structuredClone(this.board.graph) }
        : this.pipe.alone
          ? undefined // Where the cards stand is not worth keeping for every chat.
          : { graph: { nodes: nodes.map((n) => ({ ...n, params: {} })), wires } },
      env = this.pipe.on?.(this) ?? this.place;
    void this.store.set(this.key, kept && env !== undefined ? { ...kept, env } : kept);
    if (this.pipe.docs && this.doc) this.keepDraft(!this.pipe.docs.has(this.base!, this.doc));
  }
  private get draftsKey() {
    return `drafts:${this.pipe.id}`;
  }
  private keepDraft(on: boolean) {
    if (this.drafts.includes(this.doc) === on) return;
    this.drafts = on ? [this.doc, ...this.drafts] : this.drafts.filter((id) => id !== this.doc);
    void this.store.set(this.draftsKey, this.drafts);
  }
  override check() {
    super.check();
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

  async save(confirmed?: typeof this.reading) {
    const { problems } = this.reading;
    if (problems.length) {
      toast(problems[0]!.text);
      if (problems[0]!.node !== undefined) this.goTo(problems[0]!.node);
      return;
    }
    if (this.saving || !this.base || !this.changes.length) return;
    if (confirmed !== this.reading) {
      let checked;
      try {
        checked = this.testSave();
      } catch (error) {
        complain(error);
        return;
      }
      const { missing, problems: reopened, changed } = checked;
      if (missing || reopened.length) {
        this.shell.sheet("הטיוטה לא נשמרה", [
          missing > 0 && h("p", {}, "בפתיחה מחדש יאבדו כרטיסים או חיבורים · " + missing),
          reopened.map((n) => line(this, n, { look: "bad" })),
          button("חזרה לעריכה", "edit", () => void this.shell.close()),
        ]);
        return;
      }
      // Some editors normalize settings on read. Compare only paths we will actually write.
      const affected = changed.filter((path) =>
        this.changes.some((change) => change.path === path),
      );
      if (affected.length) {
        const { reading, turn } = this;
        this.shell.sheet("יש ערכים שמשתנים בפתיחה מחדש", [
          affected.map((path) => h("p", { dir: "auto" }, path)),
          h(
            "div",
            { class: "actions" },
            button("חזרה לעריכה", "edit", () => void this.shell.close()),
            button("לשמור בכל זאת", "check", () => {
              void this.shell.close();
              if (turn === this.turn && reading === this.reading)
                void this.save(reading).catch(complain);
              else toast("הטיוטה השתנתה. צריך לשמור שוב");
            }),
          ),
        ]);
        return;
      }
    }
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
      // An older T3 Code drops what it does not know, and then the canvas shows what it kept.
      const other = this.changes.length > 0 && JSON.stringify(this.board.graph) === drawn;
      if (other) this.start(this.base);
      this.keep();
      toast(other ? "לא הכול נשמר כמו שביקשת. כאן מופיע מה ששמור" : "נשמר");
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      if (e.code === "conflict" && turn === this.turn) this.conflict(e.data as Values);
      else if (e.code === "unknown") toast("לא ברור אם זה נשמר. מה ששמור יופיע כאן כשהחיבור יחזור");
      else toast(e.message);
    } finally {
      this.saving = false;
      this.refresh();
    }
  }
  /**
   * Saves only the cards that the settings do not know, by which nothing works differently. Answers
   * whether they are saved now, for an agent that has to find one of them.
   */
  async saveExtras() {
    const { base, turn } = this,
      { docs } = this.pipe,
      path = this.extras();
    if (!base || path === undefined || !(path in base) || docs?.has(base, this.doc) === false)
      return false;
    const changes = this.changes.filter((c) => c.path === path);
    if (!changes.length) return true;
    const kept = await this.send(changes, this.server.env);
    if (turn !== this.turn) return true;
    this.latest = { ...this.latest, ...kept };
    this.base = { ...this.base, ...kept };
    this.read();
    this.keep();
    this.refresh();
    return true;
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
  discard() {
    const { docs } = this.pipe;
    if (docs && !docs.has(this.base!, this.doc)) {
      const { doc: id, place: env } = this,
        { graph } = this.board;
      void this.store.set(this.key, undefined);
      this.keepDraft(false);
      void this.openDoc();
      toast("הטיוטה נמחקה", {
        label: "להחזיר",
        run: () => void this.openDoc({ id, env }, () => graph),
      });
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
  goTo(at: string, env?: string) {
    if (this.pipe.alone && !this.board.node(at)) {
      if (at !== this.doc || env !== this.place) void this.openDoc({ id: at, env });
      return;
    }
    if (this.pipe.monitor) return this.shell.show(at);
    const link = this.pipe.docs?.opens?.(at, env ?? this.server.env);
    if (link !== undefined) {
      this.wanted = undefined;
      if (link !== this.doc) void this.openDoc({ id: link });
      return;
    }
    if (this.pipe.id === "assistant" && at === "select") {
      this.openTab("assistant");
      return;
    }
    const list = this.docs,
      doc = list?.find((d) => d.id === at && (!env || !d.env || env === d.env));
    this.wanted = undefined;
    if (doc) {
      if (at !== this.doc || (doc.env && doc.env !== this.place)) void this.openDoc(doc);
    } else if (!this.base || list === undefined) this.wanted = at;
    else if (this.pipe.id === "dictation" && (at.startsWith("made:") || at.startsWith("saved:"))) {
      if (this.loadingVoices || this.shell.desk !== this) {
        this.wanted = at;
        return;
      }
      // Opening a configuration error must never replace unfinished work or apply settings.
      if (!this.dirty) {
        const graph = at.startsWith("made:")
          ? this.presets.find((p) => p.title === at.slice(5))?.graph()
          : this.saved.find((c) => c.id === at.slice(6))?.graph;
        if (graph)
          this.shell.load(
            graph,
            at.startsWith("saved:") ? at.slice(6) : undefined,
            at.startsWith("made:")
              ? at.slice(5)
              : this.saved.find((c) => c.id === at.slice(6))?.name,
          );
      }
      // A recording local to this canvas can already have resolved the menu's missing voice.
      const node =
        this.reading.problems.find((problem) => problem.node)?.node ??
        this.board.graph.nodes.find((n) => "who" in n.params)?.id;
      if (node && this.board.node(node)) this.shell.show(node);
    } else if (this.board.node(at)) this.shell.show(at);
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
    this.shell.toggleResults(true);
  }
  private watchingLibrary = false;
  /** Use the same microphone, storage and player without navigating away from this canvas. */
  private async voiceLibrary() {
    if (this.capture) return toast("יש לעצור את הניסיון לפני הקלטת דגימה");
    const sound = await this.shell.deskOf("sound");
    if (this.shell.desk !== this || this.capture) return;
    if (!this.watchingLibrary) {
      this.watchingLibrary = true;
      sound.board.onChange((part) => {
        if (part !== "voices" || this.shell.desk !== this) return;
        void this.hearVoices()
          .then(() => {
            if (this.shell.desk === this) this.shell.again();
          })
          .catch(complain);
      });
    }
    sound.openTool?.("voices");
  }
  tools(): readonly StudioToolAction[] {
    const tabs = this.panel.tabsMeta();
    return this.pipe.voices
      ? [
          {
            id: "voices",
            title: "קולות ומילים שמורים",
            note: "הקלטה, האזנה וניהול דגימות במכשיר",
            icon: "mic",
          },
          ...tabs,
        ]
      : tabs;
  }
  openTool(id: string) {
    if (this.pipe.voices && id === "voices") return void this.voiceLibrary().catch(complain);
    if (id === "about") return this.panel.about();
    this.openTab(id);
  }

  /** The canvases of this feature. `null` when there is no list here. */
  private get docs() {
    const { docs } = this.pipe;
    return docs ? docs.list(this.see, this.base) : null;
  }
  private get selectedDoc() {
    const choices = this.docs?.filter((d) => d.id === this.doc);
    const env = this.place ?? this.server.env;
    return (
      choices?.find((d) => d.env === env) ??
      choices?.find((d) => !d.env) ??
      (!this.place && choices?.length === 1 ? choices[0] : undefined)
    );
  }
  /** The name of the open canvas, in a feature that has many. */
  get docTitle() {
    return this.selectedDoc?.title;
  }
  get where() {
    const { docs } = this.pipe;
    if (!docs?.clears) return undefined;
    if (this.gone) return "לא נמצא";
    return this.docTitle;
  }
  async openDoc({ id, env }: { id: string; env?: string | undefined } = { id: "" }, start?: Start) {
    this.doc = id;
    this.place = env;
    this.any = false;
    void this.store.set(`doc:${this.pipe.id}`, id);
    await this.follow(start);
  }
  /** What is saved at some paths right now. */
  private once(source: Source, env: string | null) {
    return new Promise<Values>((resolve, reject) => {
      const stop = this.server.watch(source.from, askOf(source), resolve, reject, env);
      setTimeout(() => {
        stop();
        reject(new Refusal("not_connected", ""));
      }, 20_000);
    });
  }
  /** Asks first where there is no way back. */
  private askDelete(doc: Doc) {
    const { final, clears } = this.pipe.docs!;
    if (final === undefined) return void this.deleteDoc(doc);
    this.shell.sheet(clears?.ask(doc.title) ?? `למחוק את "${doc.title}"?`, [
      h("p", {}, final),
      h(
        "div",
        { class: "actions" },
        button(
          clears?.label ?? "למחוק",
          clears ? "undo" : "trash",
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
  private async deleteDoc({ id, title, env: has }: Doc) {
    const sources = this.sourcesOf(id),
      { doc, place } = this,
      env = has ?? this.server.env,
      { final, first, clears } = this.pipe.docs!;
    try {
      const was: Values = Object.assign(
          {},
          ...(await Promise.all(sources.map((s) => this.once(s, env)))),
        ),
        without = this.without(was, id);
      if (!without) return;
      // Closed first, so that its end does not look like someone else's doing.
      if (id === doc && !first) await this.openDoc();
      await this.send(changesBetween(was, without), env, sources);
      if (
        !clears &&
        this.openedByDefault?.id === id &&
        (!this.openedByDefault.env || this.openedByDefault.env === env)
      ) {
        this.openedByDefault = undefined;
        await this.store.set(this.defaultKey, null).catch(complain);
      }
      if (id === this.doc) await this.openDoc(clears ? { id, env: place } : undefined);
      toast(
        clears?.done(title) ?? `"${title}" נמחק`,
        final === undefined
          ? {
              label: "להחזיר",
              run: () => void this.send(changesBetween(without, was), env, sources).catch(complain),
            }
          : undefined,
      );
    } catch (e) {
      complain(e);
      if (id === doc && !this.doc) void this.openDoc({ id, env: place });
    }
  }

  get saved() {
    return this.shelf.canvases;
  }
  saveAs = (name: string) => this.shelf.add(name, this.board.graph);
  saveTestedDictation(name: string, graph: Graph) {
    return this.shelf.addLocal(name, graph, true);
  }
  drop = (id: string) => this.shelf.drop(id);
  /** Whether another canvas of the list is kept in the settings that are here already. */
  private knows({ id, env }: Doc) {
    const { base, pipe, server } = this,
      from = (doc: string) => JSON.stringify(pipe.sources(doc, server));
    return (
      base !== undefined &&
      pipe.docs!.has(base, id) &&
      (!env || env === (this.place ?? server.env)) &&
      from(id) === from(this.doc)
    );
  }
  /** The canvases of this feature, and the ways to start a new one. */
  documents(): Documents | undefined {
    const { docs } = this.pipe,
      list = this.docs,
      selected = this.selectedDoc,
      { base } = this;
    if (!docs || list === null) return undefined;
    const now = () => this.board.graph,
      // Asked before the new canvas opens, because that place may be the last to answer.
      extras = this.offers(OWN);
    return {
      title: docs.title,
      scope: docs.clears !== undefined,
      waits: list ? undefined : (this.see.lost ?? "טוען"),
      rows: [
        ...this.drafts.map((id) => ({
          key: `draft:${id}`,
          title: "טיוטה",
          note: "עוד לא נשמרה",
          draft: true,
          active: id === this.doc,
          preview: id === this.doc ? now : undefined,
          open: () => this.openDoc({ id }),
        })),
        ...(list ?? []).map((d) => {
          const active = d.id === selected?.id && d.env === selected.env,
            byDefault =
              d.id === this.openedByDefault?.id &&
              (!this.openedByDefault.env || d.env === this.openedByDefault.env);
          return {
            key: `document:${d.env ?? ""}:${d.id}`,
            title: d.title,
            note: byDefault ? "נפתח כברירת מחדל · " + d.note : d.note,
            active,
            start: d.start,
            preview: active
              ? now
              : this.knows(d)
                ? () => this.pipe.toGraph(base!, this.see, d.id)
                : undefined,
            open: () => this.openDoc(d),
            remove:
              !docs.without || d.bare || (base && !docs.without(base, d.id))
                ? undefined
                : {
                    label: docs.clears?.label ?? "מחיקה",
                    icon: docs.clears ? "undo" : "trash",
                    run: () => {
                      void this.shell.close();
                      this.askDelete(d);
                    },
                  },
          };
        }),
      ],
      starts: docs.starts.map((s) => ({
        id: s.id,
        title: s.title,
        note: s.note,
        preview: base && (() => s.graph(this.see, base, extras)),
        create: () =>
          this.openDoc({ id: docs.newId() }, (values) => s.graph(this.see, values, extras)),
      })),
    };
  }
  get unsaved() {
    const { base } = this;
    if (!base) return false;
    return this.reading.problems.length > 0
      ? !sameCanvas(this.board.graph, this.toGraph(base))
      : this.changes.length > 0;
  }
  get waits() {
    if (this.base) return undefined;
    if (this.gone || !this.sources.length) return "קודם פותחים קנבס";
    return this.trouble?.message ?? this.away ?? "הקנבס עוד נטען";
  }
  holding() {
    if (this.capture) return "יש ניסיון פעיל. מסיימים אותו, ואז אפשר להחליף קנבס";
    return this.saving ? "השמירה עוד לא הסתיימה" : undefined;
  }

  field(id: string, f: Field, edit: FieldEdit) {
    if (this.pipe.voices && f.id === "who" && f.type === "select") {
      const field = fieldView(f, edit);
      field.append(
        button(
          this.board.node(id)?.type === "keyword"
            ? "הוספת מילה וניהול דגימות"
            : "הוספת קול וניהול קולות",
          "mic",
          () => this.openTool("voices"),
          { class: "b small" },
        ),
      );
      return field;
    }
    if (f.type === "model") return modelField(f, edit, this.see);
    if (f.type === "models") return modelsField(f, edit, this.see);
    if (f.type === "projects") return projectsField(f, edit, this.see);
    if (f.type === "thread") return threadField(f, edit, this.see, this.server);
    return undefined;
  }
  above(id: string) {
    const node = this.board.node(id)!,
      { problems, warnings } = this.reading,
      still = this.still(id),
      say = (tone: string, texts: readonly (string | undefined)[]) =>
        texts.map((text) => text && h("p", { class: `said ${tone}` }, text)),
      of = (notes: readonly Note[]) => notes.filter((n) => n.node === id).map((n) => n.text);
    return [
      this.capture?.history(id),
      this.run?.above?.(id),
      this.about(node).above?.(node, this),
      ...say("bad", of(problems)),
      ...say("warn", of(warnings)),
      // The canvas has no warnings about a card that takes no part, so the open card says all of it.
      ...(still === undefined
        ? []
        : say("warn", [still === OFF ? undefined : still, this.lacks(this.board.node(id)!)])),
    ];
  }
  private trace(id: string) {
    const { graph } = this.board;
    const path = new Set([id]);
    const says = new Map<string, readonly [string, Look]>();
    for (const key of path) {
      const issue = this.reading.problems.find((note) => note.node === key);
      const off = this.still(key) ?? this.lacks(this.board.node(key)!);
      if (issue || off) {
        says.set(key, [issue?.text ?? off!, issue ? "failed" : "off"]);
        continue;
      }
      const wires = graph.wires.filter((w) => w.from === key);
      for (const wire of wires) path.add(wire.to);
      says.set(key, [wires.length ? `חיבורים יוצאים · ${wires.length}` : "סוף המסלול", ""]);
    }
    void this.shell.close();
    this.look({
      title: `חיבורים מ־${this.title(id)} · ללא הפעלה`,
      path,
      says,
      took: (wire) => says.get(wire.from)?.[1] === "" && path.has(wire.to),
    });
  }
  below(id: string) {
    const node = this.board.node(id)!;
    return [
      this.lacks(node) === undefined ? undefined : builder(this, id),
      this.about(node).below?.(node, this),
      !this.pipe.monitor &&
        this.board.graph.wires.some((w) => w.from === id) &&
        button("בדיקת חיבורים מכאן", "tidy", () => this.trace(id), { class: "b quiet" }),
    ];
  }
  hint(id: string) {
    const node = this.board.node(id)!;
    return this.about(node).hint?.(node);
  }
  /** Said on the empty canvas of a feature with many, once it is known what there is to open. */
  get none() {
    if (this.gone) return this.pipe.docs?.gone;
    if (this.pipe.monitor && !this.board.graph.nodes.length) return this.standing()[0];
    return this.docs && !this.sources.length ? this.pipe.docs?.none : undefined;
  }
  /** A link of a chain can trade places, and a loose card can join it, without pulling wires. */
  actions(id: string) {
    const { board, shell } = this,
      put = board.canLead(id)
        ? button(
            "לחבר לדרך",
            "merge",
            () => {
              board.lead(id);
              board.tidy(shell.canvas.height, false);
              shell.canvas.reveal(id);
              shell.again();
            },
            { class: "b main" },
          )
        : undefined;
    return [
      put,
      ([-1, 1] as const).map((by) =>
        board.beside(id, by) === undefined
          ? undefined
          : button(
              by < 0 ? "מוקדם יותר" : "מאוחר יותר",
              by < 0 ? "up" : "down",
              () => {
                board.shift(id, by);
                shell.again();
              },
              { class: "b" },
            ),
      ),
    ];
  }

  private get main() {
    const { main } = this.pipe;
    return main?.offered?.(this) === false ? undefined : main;
  }
  /** Said while the computer that this canvas needs is not there. */
  private get away() {
    const { here, envs } = this.server;
    if (this.ofDevice || !here || here.state === "on") return undefined;
    if (envs.length < 2) return "המחשב לא מחובר";
    // As long as another one is there, a canvas works with that one, unless only this one has it.
    return envs.some((e) => e.state === "on")
      ? `${here.label} לא מחובר`
      : "אין עכשיו חיבור לאף מחשב";
  }
  /** How a canvas that is only followed stands, in a few words. */
  private standing(): readonly [text: string, tone: "" | "warn"] {
    const amiss = this.trouble?.message ?? this.away;
    return amiss === undefined ? [this.run?.title ?? "טוען", ""] : [amiss, "warn"];
  }
  get sourceFailed() {
    for (const status of this.sourcesNow.values()) if (status.error) return true;
    return false;
  }
  get saveAction() {
    const away = this.away;
    const blocked = away
      ? `${away}. הטיוטה שמורה כאן`
      : !this.allowed
        ? "לחיבור הזה אין הרשאה לשנות את זה"
        : undefined;
    return {
      label: this.pipe.saveLabel?.(this) ?? "לשמור",
      saving: this.saving,
      blocked,
      ready: !this.saving && (this.reading.problems.length > 0 || !blocked),
    };
  }
  bar(): Bar {
    if (this.capture) return this.capture.bar;
    if (this.pipe.monitor) {
      const { label, icon } = this.main ?? { label: this.pipe.tabs[0]!.title, icon: "words" },
        [text, tone] = this.standing();
      return { inspect: undefined, go: { label, icon }, time: "", text, tone, second: "" };
    }
    const { main, away, saveAction } = this,
      { problems, warnings } = this.reading,
      headline = this.base ? (this.pipe.headline?.(this.reading.values, this.see) ?? "") : "",
      idle = !this.sources.length;
    const state = (): readonly [string, Bar["tone"]] => {
      if (this.saving) return ["שומר", ""];
      if (idle) return ["", ""];
      if (this.gone) return ["צריך לבחור איפה לשנות", "warn"];
      if (!this.base && !this.sourceFailed)
        return [this.trouble?.message ?? away ?? "טוען", away || this.trouble ? "warn" : ""];
      if (problems.length)
        return [
          problems.length > 1 ? `${problems.length} דברים לתקן לפני השמירה` : problems[0]!.text,
          "bad",
        ];
      if (this.sourceFailed)
        return [this.dirty ? "בעיה במקור הנתונים · שינויים בטיוטה" : "בעיה במקור הנתונים", "bad"];
      if (this.changes.length) {
        if (saveAction.blocked) return [saveAction.blocked, "warn"];
        if (this.clashes.length) return ["יש גרסה חדשה · בחירת שינויים לפני שמירה", "warn"];
        return ["טיוטה", ""];
      }
      if (warnings.length) return [warnings[0]!.text, "warn"];
      return [`הכול שמור${this.ofDevice ? " במכשיר הזה" : ""}`, ""];
    };
    const [text, tone] = state(),
      stopping = main?.stopping?.(this),
      { label: saveLabel, ready } = saveAction;
    return {
      inspect:
        !idle && !this.saving && !this.gone && (this.sourceFailed || (this.base && tone))
          ? () => this.panel.inspect()
          : undefined,
      go: stopping
        ? { label: "עצירת התצוגה", icon: "stop", look: "stop" }
        : idle || this.gone
          ? { label: this.gone ? "לבחור מקום" : "לבחור או להתחיל", icon: "boards" }
          : this.dirty && !main?.playWhileEditing
            ? {
                label: saveLabel,
                icon: "check",
                ...(ready ? {} : { look: "off" as const }),
              }
            : main && this.base
              ? { label: main.label, icon: main.icon }
              : { label: "לשמור", icon: "check", look: "off" },
      time: headline,
      text,
      tone: tone ?? "",
      second: stopping
        ? this.dirty && ready
          ? saveLabel
          : ""
        : this.dirty && !this.saving
          ? main?.playWhileEditing
            ? ready
              ? saveLabel
              : ""
            : main?.draft
              ? main.label
              : "לבטל שינויים"
          : "",
    };
  }
  go() {
    if (this.capture) return this.capture.finish();
    if (this.pipe.monitor)
      return this.main ? this.main.run(this) : this.openTab(this.pipe.tabs[0]!.id);
    if (
      this.main &&
      (this.main.stopping?.(this) ||
        (this.sources.length && this.base && this.main.playWhileEditing))
    )
      return this.main.run(this);
    if (this.gone) this.shell.browse("scope");
    else if (!this.sources.length) this.shell.choose();
    else if (this.dirty) void this.save().catch(complain);
    else this.main?.run(this);
  }
  second() {
    if (this.capture) return this.capture.cancel();
    if (this.main?.stopping?.(this) || this.main?.playWhileEditing)
      return void this.save().catch(complain);
    if (this.dirty && this.main?.draft) this.main.run(this);
    else if (this.dirty) this.discard();
  }
  peek() {
    if (this.capture?.transcript)
      return { text: this.capture.transcript, rest: this.panel.titles, live: true };
    const open = this.docTitle;
    return { text: "", rest: open ? `${open} · ${this.panel.titles}` : this.panel.titles };
  }
}

/** What the cards of a pipeline say: their settings, and what went wrong or happened there. */
class PipeFace implements Face {
  private readonly desk: PipeDesk;
  constructor(desk: PipeDesk) {
    this.desk = desk;
  }
  title(id: string) {
    return this.desk.title(id);
  }
  card(id: string, live: HTMLElement): CardFace {
    const { board } = this.desk,
      def = board.def(id),
      action = this.desk.pipe.cardAction?.(id, this.desk),
      power = this.desk.power(id),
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
    fill(live, words, this.desk.pictures?.of(id), action?.el);
    return {
      ...(flip ? { button: flip } : {}),
      update: () => {
        action?.update();
        const text = this.desk.says(id);
        if (words.textContent !== text) words.textContent = text;
        flip?.setAttribute("aria-checked", String(on()));
      },
    };
  }
  foot(id: string): ReturnType<Face["foot"]> {
    const meter = this.desk.capture?.meter(id);
    if (meter !== undefined) return [meter, ""];
    const { reading, run } = this.desk,
      done = run?.says.get(id);
    if (done) return done;
    const bad = reading.problems.find((p) => p.node === id);
    if (bad) return [bad.text, "failed"];
    const still = this.desk.still(id);
    if (still !== undefined) return [still, "off"];
    const warning = reading.warnings.find((w) => w.node === id);
    return warning ? [warning.text, "slow"] : ["", ""];
  }
  get path() {
    return this.desk.run?.path;
  }
  tone(part: string | Wire) {
    return this.desk.capture?.tone(part) ?? this.desk.run?.tone?.(part);
  }
  active(part: string | Wire) {
    return this.desk.capture?.active(part) ?? false;
  }
  feedback() {
    const link = this.desk.pipe.feedback;
    return link && { ...link, applied: this.desk.run?.returned === true };
  }
  speakers(graph: Graph) {
    return this.desk.pipe.speakers?.(graph) ?? new Map<string, never>();
  }
  took(wire: Wire) {
    return this.desk.run?.took?.(wire) ?? true;
  }
  idle(id: string) {
    return this.desk.still(id) !== undefined;
  }
  get banner() {
    const { run, pipe } = this.desk;
    // A canvas that is only followed has nothing else to show.
    if (!run || pipe.monitor) return undefined;
    return {
      text: run.title,
      close: () => this.desk.look(undefined),
      ...(run.details ? { details: run.details } : {}),
    };
  }
  get none() {
    return this.desk.none;
  }
}

export function diffGraphChanges(prev: Graph, next: Graph) {
  const prevNodes = new Map(prev.nodes.map((n) => [n.id, JSON.stringify(n.params)]));
  const prevWires = new Set(prev.wires.map(wireKey));
  const addedNodes = next.nodes.filter((n) => !prevNodes.has(n.id)).map((n) => n.id);
  const changedNodes = next.nodes
    .filter((n) => prevNodes.has(n.id) && prevNodes.get(n.id) !== JSON.stringify(n.params))
    .map((n) => n.id);
  const addedWires = next.wires.map(wireKey).filter((key) => !prevWires.has(key));
  if (!addedNodes.length && !changedNodes.length && !addedWires.length) return undefined;
  return { addedNodes, changedNodes, addedWires };
}

export function formatGraphDiffToast(diff: {
  readonly addedNodes: readonly string[];
  readonly changedNodes: readonly string[];
  readonly addedWires: readonly string[];
}) {
  const parts: string[] = [];
  if (diff.addedNodes.length)
    parts.push(
      diff.addedNodes.length === 1 ? "נוסף צומת" : `נוספו ${diff.addedNodes.length} צמתים`,
    );
  if (diff.changedNodes.length)
    parts.push(
      diff.changedNodes.length === 1 ? "צומת עודכן" : `${diff.changedNodes.length} צמתים עודכנו`,
    );
  if (diff.addedWires.length)
    parts.push(
      diff.addedWires.length === 1 ? "חיבור חדש" : `${diff.addedWires.length} חיבורים חדשים`,
    );
  return `הקנבס עודכן: ${parts.join(" · ")}`;
}

export const pipeFeature = (pipe: Pipe, server: Server, store: Store): Feature => ({
  id: pipe.id,
  title: pipe.title,
  note: pipe.note,
  icon: pipe.icon,
  ...(pipe.alone ? { alone: pipe.alone } : {}),
  open: (shell) => PipeDesk.open(pipe, shell, server.apart(), store),
});
