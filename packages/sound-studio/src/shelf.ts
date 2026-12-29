import type { StudioValues } from "@t3tools/client-runtime/studio/protocol";
import type { STUDIO_CANVAS_MAX_LENGTH } from "@t3tools/contracts/studioCanvases";
import type { Graph } from "./board.ts";
import { Refusal, type Server } from "./server.ts";
import type { SavedCanvas } from "./shell.ts";
import type { Store } from "./store.ts";

/** Only the type can come from the contracts, so a number that changes there is an error here. */
const MOST: typeof STUDIO_CANVAS_MAX_LENGTH = 64_000;
/** How long a person who saves waits to hear whether the computer took it too. */
const PATIENCE = 4000;
type Canvases = readonly SavedCanvas[];
type Kept = Pick<Store, "get" | "update"> & Partial<Pick<Store, "set" | "lasting">>;
type LocalUpdate = {
  readonly put?: Canvases;
  readonly remove?: readonly string[];
  readonly drop?: readonly string[];
  readonly undrop?: readonly string[];
};
/** How saving went. Saved here with a `note` is still saved: only the backup did not work. */
export type Saved =
  | { readonly ok: true; readonly note?: string }
  | { readonly ok: false; readonly reason: string };
const json = <T>(value: T) => JSON.parse(JSON.stringify(value)) as StudioValues[string],
  isSmall = (canvas: SavedCanvas) => JSON.stringify(canvas).length <= MOST,
  /** An id is the time when it was saved. The ids from before that were shorter, and by chance. */
  savedAt = ({ id }: SavedCanvas) => (id.length < 8 ? 0 : parseInt(id, 36)),
  isSavedCanvas = (value: unknown): value is SavedCanvas => {
    const c = value as SavedCanvas | null;
    return (
      typeof c?.id === "string" &&
      typeof c.name === "string" &&
      Array.isArray(c.graph?.nodes) &&
      Array.isArray(c.graph?.wires)
    );
  };

/**
 * What a person saved under a name in one feature. It is stored locally on this device first and
 * synced to connected computers only as backup / cross-device copy. Local saves create copies.
 * The server may update a saved graph.
 */
export class Shelf {
  canvases: Canvases = [];
  onChange: () => void = () => undefined;
  /** Deleted here, until a computer knows about it. */
  private dropped: readonly string[] = [];
  /** True when the local store could not be read; writes are blocked so nothing is overwritten. */
  private unreadable = false;
  /** What the computer has. An older T3 Code keeps none, and says nothing about them. */
  private theirs: Canvases | undefined;
  private deleted: readonly string[] = [];
  private readonly feature: string;
  private readonly store: Kept;
  private readonly server: Server | undefined;
  private readonly hostLocal: Server | undefined;

  private constructor(feature: string, store: Kept, server: Server | undefined) {
    this.feature = feature;
    this.store = store;
    if (server?.has("canvases.local.read") && server.has("canvases.local.update")) {
      this.hostLocal = server;
    }
    // Of its own, because the canvas next to it can work on another computer than the usual one.
    if (server?.has("canvases")) this.server = server.apart();
  }
  static async open(feature: string, store: Kept, server?: Server) {
    const shelf = new Shelf(feature, store, server);
    try {
      if (shelf.hostLocal) {
        await shelf.loadLocal();
      } else {
        shelf.dropped = (await store.get<string[]>(shelf.key("dropped"))) ?? [];
        const stored = (await store.get<Canvases>(shelf.key("canvases"))) ?? [];
        shelf.canvases = stored.filter(({ id }) => !shelf.dropped.includes(id));
      }
    } catch {
      shelf.unreadable = true;
      shelf.canvases = [];
      shelf.dropped = [];
    }
    if (shelf.server) shelf.follow(shelf.server);
    return shelf;
  }
  /** Sound was here before the others, so its keys do not name it. */
  private key(what: "canvases" | "dropped") {
    return this.feature === "sound" ? what : `${what}:${this.feature}`;
  }
  private applySaved(saved: {
    readonly canvases: readonly unknown[];
    readonly dropped: readonly string[];
  }) {
    this.dropped = Array.isArray(saved.dropped)
      ? saved.dropped.filter((id): id is string => typeof id === "string")
      : [];
    const gone = new Set(this.dropped);
    this.canvases = Array.isArray(saved.canvases)
      ? saved.canvases.filter(isSavedCanvas).filter(({ id }) => !gone.has(id))
      : [];
  }
  private async updateHost(patch: LocalUpdate) {
    const saved = await this.hostLocal!.ask("canvases.local.update", {
      feature: this.feature,
      ...(patch.put?.length ? { put: json(patch.put) as readonly StudioValues[string][] } : {}),
      ...(patch.remove?.length ? { remove: patch.remove } : {}),
      ...(patch.drop?.length ? { drop: patch.drop } : {}),
      ...(patch.undrop?.length ? { undrop: patch.undrop } : {}),
    });
    this.applySaved(saved);
  }
  /** Reads the device-local shelf and migrates any legacy IndexedDB copy once. */
  private async loadLocal() {
    const raw = await this.hostLocal!.ask("canvases.local.read", { feature: this.feature });
    this.applySaved(raw ?? { canvases: [], dropped: [] });
    const flag = `migrated:shelf:${this.feature}`;
    if (this.store.lasting && !(await this.store.get<boolean>(flag))) {
      const [idbCanvases, idbDropped] = await Promise.all([
        this.store.get<Canvases>(this.key("canvases")),
        this.store.get<readonly string[]>(this.key("dropped")),
      ]);
      const extraDropped = (idbDropped ?? []).filter((id) => !this.dropped.includes(id));
      const gone = new Set([...this.dropped, ...extraDropped]);
      const known = new Set(this.canvases.map((c) => c.id));
      const extraCanvases = (idbCanvases ?? []).filter(
        (c) => isSavedCanvas(c) && !known.has(c.id) && !gone.has(c.id),
      );
      if (extraDropped.length || extraCanvases.length) {
        await this.updateHost({ put: extraCanvases, drop: extraDropped });
      }
      await this.store.set?.(flag, true);
    }
  }

  private async put(name: string, graph: Graph, dictationApproved = false) {
    // The phone app runs this too, and its engine has no `structuredClone`.
    const copy = JSON.parse(JSON.stringify(graph)) as Graph,
      canvas = {
        id: Date.now().toString(36),
        name,
        graph: copy,
        ...(dictationApproved ? { dictationApproved: true as const } : {}),
      };
    // Named canvases travel between devices. Cleanup instructions and the spoken cue stay local.
    if (this.feature === "dictation")
      for (const node of copy.nodes)
        if (node.type === "cleanup") node.params = { model: node.params.model };
    if (this.hostLocal) {
      await this.updateHost({ put: [canvas] });
    } else {
      await this.keep((was) => [canvas, ...was]);
    }
    return canvas;
  }
  /** Saves locally right away without blocking on backup when local storage is durable. */
  async addLocal(
    name: string,
    graph: Graph,
    dictationApproved = false,
  ): Promise<{ readonly durable: boolean }> {
    if (this.unreadable) return { durable: false };
    await this.put(name, graph, dictationApproved);
    const backed = this.send();
    if (this.hostLocal || this.store.lasting) {
      void backed;
      return { durable: true };
    }
    const late = new Promise<false>((resolve) => setTimeout(() => resolve(false), PATIENCE));
    return { durable: (await Promise.race([backed, late])) === true };
  }
  /** Saves locally first and answers what a person has to know about backup, if anything. */
  async add(name: string, graph: Graph, saved?: (canvas: SavedCanvas) => void): Promise<Saved> {
    if (this.unreadable)
      return { ok: false, reason: "לא הצלחתי לקרוא את הקנבסים השמורים במכשיר הזה" };
    let canvas: SavedCanvas;
    try {
      canvas = await this.put(name, graph);
    } catch {
      return { ok: false, reason: "השמירה במכשיר הזה לא הצליחה" };
    }
    saved?.(canvas);
    if (this.server && !isSmall(canvas))
      return { ok: true, note: "הוא גדול מדי כדי לעבור למכשירים האחרים, אז הוא רק כאן" };
    const late = new Promise<undefined>((resolve) => setTimeout(resolve, PATIENCE)),
      refused = await Promise.race([this.send(), late]);
    return typeof refused === "string"
      ? { ok: true, note: `הוא רק במכשיר הזה. ${refused}` }
      : { ok: true };
  }
  async drop(id: string) {
    if (this.unreadable) return;
    if (this.hostLocal) {
      await this.updateHost({ drop: [id] });
    } else {
      await this.keepDropped((was) => (was.includes(id) ? was : [...was, id]));
      await this.keep((was) => was.filter((canvas) => canvas.id !== id));
    }
    void this.send();
  }
  /** Another window of this device may have changed them too, so what is stored counts. */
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
          // A read-only computer belongs to someone else; match canvasSync.ts and do not mix it in.
          if (server.here && !server.here.can.operate) {
            this.onChange();
            return;
          }
          this.theirs = values[named] as unknown as Canvases | undefined;
          this.deleted = (values[gone] ?? []) as readonly string[];
          if (this.theirs && !this.unreadable)
            void this.join(this.theirs, this.deleted)
              .catch(() => undefined)
              .then(() => {
                this.onChange();
                return this.send();
              });
          else this.onChange();
        },
        () => {
          lost = true;
          this.onChange();
        },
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
    const undrop = deleted.filter((id) => this.dropped.includes(id));
    if (this.hostLocal) {
      const gone = new Set([...this.dropped.filter((id) => !deleted.includes(id)), ...deleted]);
      const known = new Map(this.canvases.map((c) => [c.id, c]));
      const put = usable.filter((c) => {
        if (gone.has(c.id)) return false;
        const was = known.get(c.id);
        return !was || JSON.stringify(was) !== JSON.stringify(c);
      });
      const remove = deleted.filter((id) => known.has(id));
      if (!undrop.length && !put.length && !remove.length) return;
      await this.updateHost({ put, remove, undrop });
      return;
    }
    if (undrop.length) await this.keepDropped((was) => was.filter((id) => !deleted.includes(id)));
    const gone = new Set([...this.dropped, ...deleted]);
    await this.keep((was) => {
      const all = new Map([...was, ...this.canvases, ...usable].map((c) => [c.id, c]));
      // The phone app runs this too, and Hermes has no `toSorted`.
      return [...all.values()]
        .filter(({ id }) => !gone.has(id))
        .sort((a, b) => savedAt(b) - savedAt(a));
    });
  }
  /**
   * Brings the computer what it does not have yet. Answers whether it has everything now, or why
   * it refused.
   */
  private async send(): Promise<boolean | string> {
    const { server, theirs } = this,
      here = server?.here;
    if (this.unreadable || !server || !theirs || here?.state !== "on" || !here.can.operate)
      return false;
    const known = new Set([...theirs.map((c) => c.id), ...this.deleted]),
      kept = theirs.filter((c) => !this.dropped.includes(c.id)),
      // A computer refuses all of them for one that is too large, so that one stays only here.
      added = this.canvases.filter((c) => !known.has(c.id) && isSmall(c));
    if (!added.length && kept.length === theirs.length) return true;
    const env = server.env,
      path = `named.${this.feature}`,
      change = { path, base: json(theirs), next: json([...added, ...kept]) };
    try {
      const saved = await server.ask("canvases.save", { changes: [change] }, { env });
      // Ignore a late answer from another computer after switching.
      if (server.env === env) {
        this.theirs = (saved[path] as unknown as Canvases | null | undefined) ?? this.theirs;
      }
      return true;
    } catch (no) {
      // Whatever fails stays saved here, and goes with the next change or connection.
      return no instanceof Refusal && no.code === "failed" ? no.message : false;
    }
  }
}
