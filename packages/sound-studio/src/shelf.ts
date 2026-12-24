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
const json = (canvases: Canvases) => JSON.parse(JSON.stringify(canvases)) as StudioValues[string],
  isSmall = (canvas: SavedCanvas) => JSON.stringify(canvas).length <= MOST,
  /** An id is the time when it was saved. The ids from before that were shorter, and by chance. */
  savedAt = ({ id }: SavedCanvas) => (id.length < 8 ? 0 : parseInt(id, 36));

/**
 * What a person saved under a name in one feature. It is on this device and on the computers, and
 * from there on the other devices. A canvas here never changes after it was saved, so only what came
 * and what went has to travel.
 */
export class Shelf {
  canvases: Canvases = [];
  /** Deleted here, until a computer knows about it. */
  private dropped: readonly string[] = [];
  /** What the computer has. An older T3 Code keeps none, and says nothing about them. */
  private theirs: Canvases | undefined;
  private deleted: readonly string[] = [];
  private readonly feature: string;
  private readonly store: Store;
  private readonly server: Server | undefined;

  private constructor(feature: string, store: Store, server: Server | undefined) {
    this.feature = feature;
    this.store = store;
    // Of its own, because the canvas next to it can work on another computer than the usual one.
    if (server?.has("canvases")) this.server = server.apart();
  }
  static async open(feature: string, store: Store, server?: Server) {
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

  /** Answers what a person has to know about it, if anything. */
  async add(name: string, graph: Graph) {
    const canvas = { id: Date.now().toString(36), name, graph: structuredClone(graph) };
    await this.keep((was) => [canvas, ...was]);
    if (this.server && !isSmall(canvas))
      return "הוא גדול מדי כדי לעבור למכשירים האחרים, אז הוא רק כאן";
    const late = new Promise<undefined>((resolve) => setTimeout(resolve, PATIENCE)),
      refused = await Promise.race([this.send(), late]);
    return refused && `הוא רק במכשיר הזה. ${refused}`;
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
      lost = false;
      stop = server.watch(
        "canvases",
        { paths: [named, gone] },
        (values) => {
          this.theirs = values[named] as unknown as Canvases | undefined;
          this.deleted = (values[gone] ?? []) as readonly string[];
          if (this.theirs) void this.join(this.theirs, this.deleted).then(() => this.send());
        },
        () => (lost = true),
      );
    };
    server.onEnv((moved) => {
      if (moved || (lost && server.here?.state === "on")) listen();
      else void this.send();
    });
    listen();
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
  /** Brings the computer what it does not have yet. Answers why it refused, if it did. */
  private async send() {
    const { server, theirs } = this,
      here = server?.here;
    if (!server || !theirs || here?.state !== "on" || !here.can.operate) return undefined;
    const known = new Set([...theirs.map((c) => c.id), ...this.deleted]),
      kept = theirs.filter((c) => !this.dropped.includes(c.id)),
      // A computer refuses all of them for one that is too large, so that one stays only here.
      added = this.canvases.filter((c) => !known.has(c.id) && isSmall(c));
    if (!added.length && kept.length === theirs.length) return undefined;
    const path = `named.${this.feature}`,
      change = { path, base: json(theirs), next: json([...added, ...kept]) };
    try {
      await server.ask("canvases.save", { changes: [change] });
      return undefined;
    } catch (no) {
      // Whatever fails stays saved here, and goes with the next change or connection.
      return no instanceof Refusal && no.code === "failed" ? no.message : undefined;
    }
  }
}
