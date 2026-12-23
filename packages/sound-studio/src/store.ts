import { SR } from "./types.ts";

export interface Gap {
  /** Sample position in the recording. */
  readonly at: number;
  readonly seconds: number;
  /** The time is there, but another app held the microphone and it is only silence. */
  readonly silent?: boolean;
}
export interface Recording {
  readonly id: string;
  readonly name: string;
  readonly created: number;
  readonly samples: number;
  /** Still set after a crash, which is how an interrupted recording is recognised. */
  readonly open?: boolean;
  readonly gaps?: readonly Gap[];
}
/** Samples per stored block: long enough to be cheap, short enough to lose little in a crash. */
export const STORED_BLOCK = 5 * SR;
const BLOCK = STORED_BLOCK;

interface Backend {
  get<T>(store: "recordings" | "blocks" | "kv", key: IDBValidKey): Promise<T | undefined>;
  put(store: "recordings" | "blocks" | "kv", key: IDBValidKey, value: unknown): Promise<void>;
  drop(store: "recordings" | "kv", key: string): Promise<void>;
  /** Removes the tracks whose names are in [from, to). */
  dropBlocks(from: string, to: string): Promise<void>;
  all<T>(store: "recordings"): Promise<T[]>;
  /** The number of a track's last stored block, or -1. */
  last(track: string): Promise<number>;
}
const keyOf = (key: IDBValidKey) => JSON.stringify(key);
/** A sandboxed page has no database: everything lives until the page closes. */
function memory(): Backend {
  const data = new Map<string, unknown>();
  return {
    get: async <T>(store: string, key: IDBValidKey) =>
      data.get(store + keyOf(key)) as T | undefined,
    put: async (store, key, value) => void data.set(store + keyOf(key), value),
    drop: async (store, key) => void data.delete(store + keyOf(key)),
    dropBlocks: async (from, to) => {
      for (const k of data.keys()) {
        if (!k.startsWith("blocks")) continue;
        const [track] = JSON.parse(k.slice(6)) as [string];
        if (track >= from && track < to) data.delete(k);
      }
    },
    all: async <T>(store: string) =>
      [...data].filter(([k]) => k.startsWith(store)).map(([, v]) => v as T),
    last: async () => -1,
  };
}
function database(db: IDBDatabase): Backend {
  const ask = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.addEventListener("success", () => resolve(r.result));
      r.addEventListener("error", () => reject(r.error ?? new Error("storage")));
    });
  const from = (store: string) => db.transaction(store, "readonly").objectStore(store);
  // Only a finished transaction is on disk; a request inside it can still be rolled back.
  const change = (store: string, work: (s: IDBObjectStore) => void) =>
    new Promise<void>((resolve, reject) => {
      // A description says that its sound is saved, so it has to survive a power failure too.
      const durability = store === "recordings" ? "strict" : "default",
        t = db.transaction(store, "readwrite", { durability }),
        no = () => reject(t.error ?? new Error("storage"));
      t.addEventListener("complete", () => resolve());
      t.addEventListener("abort", no);
      t.addEventListener("error", no);
      work(t.objectStore(store));
    });
  return {
    get: <T>(store: string, key: IDBValidKey) => ask<T | undefined>(from(store).get(key)),
    put: (store, key, value) => change(store, (s) => s.put(value, key)),
    drop: (store, key) => change(store, (s) => s.delete(key)),
    dropBlocks: (a, b) =>
      change("blocks", (s) => s.delete(IDBKeyRange.bound([a], [b], false, true))),
    all: <T>(store: string) => ask<T[]>(from(store).getAll()),
    last: async (track) => {
      const range = IDBKeyRange.bound([track, 0], [track, Infinity]),
        cursor = await ask(from("blocks").openKeyCursor(range, "prev"));
      return cursor ? Number((cursor.key as [string, number])[1]) : -1;
    },
  };
}
function openBackend(): Promise<{ db: Backend; lasting: boolean }> {
  return new Promise((resolve) => {
    const no = () => resolve({ db: memory(), lasting: false });
    try {
      const r = indexedDB.open("sound-studio", 1);
      r.addEventListener("upgradeneeded", () => {
        for (const s of ["recordings", "blocks", "kv"]) r.result.createObjectStore(s);
      });
      r.addEventListener("success", () => resolve({ db: database(r.result), lasting: true }));
      r.addEventListener("error", no);
      r.addEventListener("blocked", no);
    } catch {
      no();
    }
  });
}

const toInt = (x: Float32Array) => Int16Array.from(x, (v) => Math.max(-1, Math.min(1, v)) * 32767);
const toFloat = (x: Int16Array) => Float32Array.from(x, (v) => v / 32767);

/** Appends audio of any length and keeps at most one block of it in memory. */
export class Track {
  readonly id: string;
  samples = 0;
  private readonly db: Backend;
  private open = new Int16Array(BLOCK);
  private saving: Promise<void> = Promise.resolve();
  /** Written by this object, so its last block is newer here than on disk. */
  private mine = false;
  failed = false;
  /** The phone has this sound too, and brings whatever comes after the last block that is here. */
  private readonly backed: boolean;
  constructor(db: Backend, id: string, samples = 0, backed = false) {
    this.db = db;
    this.id = id;
    this.samples = samples;
    this.backed = backed;
  }
  /** Moves the end forward. The silence in between takes no space and reads back as zeros. */
  skipTo(sample: number) {
    if (sample <= this.samples) return;
    this.mine = true;
    const used = this.samples % BLOCK,
      block = Math.floor(this.samples / BLOCK);
    if (Math.floor(sample / BLOCK) === block) this.open.fill(0, used, sample % BLOCK);
    else {
      if (used) this.write(block, this.open.slice(0, used));
      this.open.fill(0);
    }
    this.samples = sample;
  }
  append(x: Float32Array) {
    const data = toInt(x);
    this.mine = true;
    for (let at = 0; at < data.length;) {
      const used = this.samples % BLOCK,
        n = Math.min(data.length - at, BLOCK - used);
      this.open.set(data.subarray(at, at + n), used);
      this.samples += n;
      at += n;
      if (this.samples % BLOCK === 0) this.write(this.samples / BLOCK - 1, this.open.slice());
    }
  }
  private write(index: number, block: Int16Array) {
    this.saving = this.saving
      // A block after a missing one would hide the hole from stored().
      .then(() =>
        this.failed && this.backed ? undefined : this.db.put("blocks", [this.id, index], block),
      )
      .catch(() => {
        this.failed = true;
      });
  }
  /** Puts everything up to now on disk. The last block is written again when more comes. */
  async flush() {
    const used = this.samples % BLOCK;
    if (used && this.mine) this.write(Math.floor(this.samples / BLOCK), this.open.slice(0, used));
    await this.saving;
  }
  async read(from: number, to: number) {
    const a = Math.max(0, from),
      b = Math.min(this.samples, to),
      out = new Float32Array(Math.max(0, b - a)),
      last = Math.floor(this.samples / BLOCK),
      // Taken now: while the disk answers, this block may fill up and make room for the next.
      tail = this.mine && b > last * BLOCK ? this.open.slice(0, this.samples % BLOCK) : undefined;
    await this.saving;
    for (let i = Math.floor(a / BLOCK); i * BLOCK < b; i++) {
      const block =
        i === last && tail ? tail : await this.db.get<Int16Array>("blocks", [this.id, i]);
      if (!block) continue;
      const start = Math.max(a, i * BLOCK),
        end = Math.min(b, i * BLOCK + block.length);
      if (end > start)
        out.set(toFloat(block.subarray(start - i * BLOCK, end - i * BLOCK)), start - a);
    }
    return out;
  }
}

export class Store {
  private readonly db: Backend;
  readonly lasting: boolean;
  private constructor(db: Backend, lasting: boolean) {
    this.db = db;
    this.lasting = lasting;
  }
  static async open() {
    const { db, lasting } = await openBackend();
    return new Store(db, lasting);
  }
  get = <T>(key: string) => this.db.get<T>("kv", key);
  set = (key: string, value: unknown) => this.db.put("kv", key, value);

  async recordings() {
    const all = await this.db.all<Recording>("recordings");
    return all.toSorted((a, b) => b.created - a.created);
  }
  track = (id: string, samples = 0, backed = false) => new Track(this.db, id, samples, backed);
  /** How many samples of a track are really on disk, whatever its description says. */
  async stored(id: string) {
    const last = await this.db.last(id);
    if (last < 0) return 0;
    return last * BLOCK + ((await this.db.get<Int16Array>("blocks", [id, last]))?.length ?? 0);
  }
  save = (r: Recording) => this.db.put("recordings", r.id, r);
  async remove(id: string) {
    await this.db.drop("recordings", id);
    await this.db.drop("kv", `results:${id}`);
    await this.db.dropBlocks(id, `${id}0`);
  }
  /** What the nodes made of a recording. "0" is the character right after "/". */
  clearOutputs = (id: string) => this.db.dropBlocks(`${id}/`, `${id}0`);
}

export function wavHeader(samples: number) {
  const b = new DataView(new ArrayBuffer(44)),
    text = (at: number, s: string) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  b.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, SR, true);
  b.setUint32(28, SR * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  text(36, "data");
  b.setUint32(40, samples * 2, true);
  return new Uint8Array(b.buffer);
}
export const pcm16 = (x: Float32Array) => new Uint8Array(toInt(x).buffer);
