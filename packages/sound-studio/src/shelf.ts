import type { StudioValues } from "@t3tools/client-runtime/studio/protocol";
import type { STUDIO_CANVAS_MAX_LENGTH } from "@t3tools/contracts";
import type { Graph } from "./board.ts";
import { Refusal, type Server } from "./server.ts";
import type { SavedCanvas } from "./shell.ts";
import type { Store } from "./store.ts";

/** Only the type can come from the contracts, so a number that changes there is an error here. */
const MOST: typeof STUDIO_CANVAS_MAX_LENGTH = 64_000;
/** How long a person who saves waits to hear whether the computer took it too. */
const PATIENCE = 4000;
type Canvases = readonly SavedCanvas[];
type Kept = Pick<Store, "get" | "update">;
const json = (canvases: Canvases) => JSON.parse(JSON.stringify(canvases)) as StudioValues[string],
  isSmall = (canvas: SavedCanvas) => JSON.stringify(canvas).length <= MOST,
  /** An id is the time when it was saved. The ids from before that were shorter, and by chance. */
  savedAt = ({ id }: SavedCanvas) => (id.length < 8 ? 0 : parseInt(id, 36));

/**
 * What a person saved under a name in one feature. It is on this device and on the computers, and
 * from there on the other devices. Local saves create copies. The server may update a saved graph.
 */
export class Shelf {
  canvases: Canvases = [];
  onChange: () => void = () => undefined;
  /** Whether what the computers have is in, or will not come. */
  settled = true;
  /** Deleted here, until a computer knows about it. */
  private dropped: readonly string[] = [];
  /** What the computer has. An older T3 Code keeps none, and says nothing about them. */
  private theirs: Canvases | undefined;
  private deleted: readonly string[] = [];
  private readonly feature: string;
  private readonly store: Kept;
  private readonly server: Server | undefined;

  private constructor(feature: string, store: Kept, server: Server | undefined) {
    this.feature = feature;
    this.store = store;
    // Of its own, because the canvas next to it can work on another computer than the usual one.
    if (server?.has("canvases")) this.server = server.apart();
  }
  static async open(feature: string, store: Kept, server?: Server) {
    const shelf = new Shelf(feature, store, server);
    shelf.dropped = (await store.get<string[]>(shelf.key("dropped"))) ?? [];
    const stored = (await store.get<Canvases>(shelf.key("canvases"))) ?? [];
    shelf.canvases = stored.filter(({ id }) => !shelf.dropped.includes(id));
    if (shelf.server) shelf.follow(shelf.server);
    return shelf;
  }
  /** Sound was here before the others, so its keys do not name it. */
  private key(what: "canvases" | "dropped") {
    return this.feature === "sound" ? what : `${what}:${this.feature}`;
  }

  private async put(name: string, graph: Graph) {
    // The phone app runs this too, and its engine has no `structuredClone`.
    const copy = JSON.parse(JSON.stringify(graph)) as Graph,
      canvas = { id: Date.now().toString(36), name, graph: copy };
    // Named canvases travel between devices. Cleanup instructions and the spoken cue stay local.
    if (this.feature === "dictation")
      for (const node of copy.nodes)
        if (node.type === "cleanup") node.params = { model: node.params.model };
    await this.keep((was) => [canvas, ...was]);
    return canvas;
  }
  /** Saves it if a computer takes it, for someone who keeps nothing here. Answers whether it did. */
  async addThere(name: string, graph: Graph) {
    const canvas = await this.put(name, graph);
    if (isSmall(canvas) && (await this.send()) === true) return true;
    await this.drop(canvas.id);
    return false;
  }
  /** Answers what a person has to know about it, if anything. */
  async add(name: string, graph: Graph, saved?: (canvas: SavedCanvas) => void) {
    const canvas = await this.put(name, graph);
    saved?.(canvas);
    if (this.server && !isSmall(canvas))
      return "הוא גדול מדי כדי לעבור למכשירים האחרים, אז הוא רק כאן";
    const late = new Promise<undefined>((resolve) => setTimeout(resolve, PATIENCE)),
      refused = await Promise.race([this.send(), late]);
    return typeof refused === "string" ? `הוא רק במכשיר הזה. ${refused}` : undefined;
  }
  async drop(id: string) {
    await this.keepDropped((was) => [...was, id]);
    await this.keep((was) => was.filter((canvas) => canvas.id !== id));
    void this.send();
  }
  /** Another window of this device may have changed them too, so what is stored is what counts. */
  private async keep(change: (was: Canvases) => Canvases) {
    this.canvases = await this.store.update<Canvases>(this.key("canvases"), (was = []) =>
      change(was),
    );
  }
  private async keepDropped(change: (was: readonly string[]) => readonly string[]) {
    this.dropped = await this.store.update<readonly string[]>(this.key("dropped"), (was = []) =>
      change(was),
    );
  }

  private follow(server: Server) {
    const named = `named.${this.feature}`,
      gone = `gone.${this.feature}`;
    let lost = false,
      stop = () => {};
    const listen = () => {
      stop();
      this.theirs = undefined;
      this.settled = lost = false;
      stop = server.watch(
        "canvases",
        { paths: [named, gone] },
        (values) => {
          this.theirs = values[named] as unknown as Canvases | undefined;
          this.deleted = (values[gone] ?? []) as readonly string[];
          if (this.theirs)
            void this.join(this.theirs, this.deleted).then(() => {
              this.settle();
              return this.send();
            });
          else this.settle();
        },
        () => {
          lost = true;
          this.settle();
        },
      );
    };
    server.onEnv((moved) => {
      if (moved || (lost && server.here?.state === "on")) listen();
      else void this.send();
    });
    listen();
  }
  private settle() {
    this.settled = true;
    this.onChange();
  }
  /** Brings what a computer has together with what is only here. */
  private async join(theirs: Canvases, deleted: readonly string[]) {
    const usable = theirs.filter(
      ({ graph }) => Array.isArray(graph?.nodes) && Array.isArray(graph.wires),
    );
    await this.keepDropped((was) => was.filter((id) => !deleted.includes(id)));
    const gone = new Set([...this.dropped, ...deleted]);
    await this.keep((was) => {
      const all = new Map([...was, ...this.canvases, ...usable].map((c) => [c.id, c]));
      return [...all.values()]
        .filter(({ id }) => !gone.has(id))
        .toSorted((a, b) => savedAt(b) - savedAt(a));
    });
  }
  /**
   * Brings the computer what it does not have yet. Answers whether it has everything now, or why
   * it refused.
   */
  private async send(): Promise<boolean | string> {
    const { server, theirs } = this,
      here = server?.here;
    if (!server || !theirs || here?.state !== "on" || !here.can.operate) return false;
    const known = new Set([...theirs.map((c) => c.id), ...this.deleted]),
      kept = theirs.filter((c) => !this.dropped.includes(c.id)),
      // A computer refuses all of them for one that is too large, so that one stays only here.
      added = this.canvases.filter((c) => !known.has(c.id) && isSmall(c));
    if (!added.length && kept.length === theirs.length) return true;
    const path = `named.${this.feature}`,
      change = { path, base: json(theirs), next: json([...added, ...kept]) };
    try {
      const saved = await server.ask("canvases.save", { changes: [change] });
      // The next one can go before the computer tells about this one.
      this.theirs = (saved[path] as unknown as Canvases | null | undefined) ?? this.theirs;
      return true;
    } catch (no) {
      // Whatever fails stays saved here, and goes with the next change or connection.
      return no instanceof Refusal && no.code === "failed" ? no.message : false;
    }
  }
}
