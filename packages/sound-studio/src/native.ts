import type { Mic, MicHooks, MicOptions } from "./audio.ts";
import type { Pinned } from "./assets.ts";
import type { TinyasrAsk } from "../chain.d.ts";
import { FILES, MODELS, TINYASR_NPU, trialBlocked, trialFiles } from "./models.ts";
import type { NpuCheck, Probed } from "./npu.ts";
import type { Ran } from "./perf.ts";
import type { PowerReading } from "./power.ts";
import type { Gap } from "./store.ts";
import { SR, type Device, type RunOptions, type Tensor, type Tensors, type Tool } from "./types.ts";

/** What the phone's TinyASR answered: the events, and what is known of how it ran. */
export interface Heard {
  readonly events: string;
  /** Inside the recognizer. */
  readonly ms: number;
  readonly loadMs: number;
  /** 0 when the node was not opened through this page. */
  readonly threads: number;
  /** Set when the card asked for the NPU: what ran there since it opened, and why it no longer does. */
  readonly npu?:
    | {
        readonly runs: number;
        readonly ms: number;
        readonly why?: string;
        /** A better model on its way, while this one works. */
        readonly next?: string;
      }
    | undefined;
}
/** TinyASR as the phone's own code. A node has a session there from "open" to "finish" or `close`. */
export interface NativeTinyasr {
  run(
    node: string,
    ask: TinyasrAsk,
    onLoad?: (label: string, got: number, total: number) => void,
  ): Promise<Heard>;
  close(node: string): void;
}

/** The phone's own processors and microphone, when the page is open inside T3Code+. */
export interface Native {
  readonly devices: ReadonlySet<Device>;
  readonly tools: ReadonlySet<Tool>;
  /** The phone's chip, from an app that can open a model compiled for it. */
  readonly chip: string | undefined;
  /** Unset in an app that has no TinyASR of its own. */
  readonly tinyasr?: NativeTinyasr | undefined;
  /** Set by the engine: how much of a model file has arrived. */
  onLoad?: (label: string, got: number, total: number) => void;
  run(
    key: string,
    model: string,
    device: Device,
    feeds: Tensors,
    options: RunOptions,
  ): Promise<Tensors>;
  tool(
    key: string,
    name: Tool,
    device: Device,
    x: Float32Array,
    options: Readonly<Record<string, number | string>>,
  ): Promise<Tensors>;
  /** What this phone found when it compared a model with its CPU. Unset in an app that cannot. */
  readonly checks: ReadonlyMap<string, NpuCheck> | undefined;
  /** Runs one file of a model on one processor and nowhere else. "same" is the NPU's file on the CPU. */
  probe(
    key: string,
    model: string,
    on: "npu" | "same" | "cpu",
    feeds: Tensors,
    options: RunOptions,
  ): Promise<Probed>;
  /** Keeps what a comparison found. Without it the phone forgets the model and deletes its files. */
  judge(model: string, check?: NpuCheck): Promise<void>;
  /** How many bytes the phone keeps of a model for its NPU, whatever a comparison found. */
  stored(model: string): Promise<number>;
  /** Set by the page: `devices` changed after a comparison, here or in another page of the app. */
  onDevices?: () => void;
  power(): Promise<Omit<PowerReading, "at">>;
  /** The node is gone; whatever its models remember can be dropped. */
  close(key: string): void;
  /** Frees every model that is not in the list. */
  keep(models: readonly string[]): void;
  /** Set by the engine to show which processor ran a model. */
  onPlace?: (key: string, text: string, devices: readonly Device[]) => void;
  /** Recordings that the phone still keeps, because no page has said that it has a copy. */
  readonly takes: readonly { id: string; samples: number; running: boolean }[];
  /**
   * The phone records by itself, to a file, and the page follows. With `from` it goes on with a
   * recording that is already there, open or not, from that sample.
   */
  openMic(options: MicOptions, hooks: MicHooks, take: string, from?: number): Promise<Mic>;
  /** The rest of a recording that has ended. */
  fetchTake(
    id: string,
    from: number,
    onAudio: (x: Float32Array) => void,
  ): Promise<{ gaps: readonly Gap[]; reason: string }>;
  dropTake(id: string): void;
}

type Head = Record<string, unknown>;
interface Listed {
  name: string;
  type: Tensor["type"];
  dims: number[];
  at: number;
  size: number;
}
const aligned = (n: number) => (n + 7) & ~7;
/** The length of a JSON header, the header, then the numbers it lists, each on an 8-byte boundary. */
export function pack(head: Head, tensors: Tensors = {}): ArrayBuffer {
  let at = 0;
  const listed: Listed[] = Object.entries(tensors).map(([name, t]) => {
    const item = { name, type: t.type, dims: [...t.dims], at, size: t.data.byteLength };
    at += aligned(item.size);
    return item;
  });
  const text = new TextEncoder().encode(JSON.stringify({ ...head, tensors: listed })),
    start = aligned(4 + text.length),
    out = new Uint8Array(start + at);
  new DataView(out.buffer).setUint32(0, text.length, true);
  out.set(text, 4);
  Object.values(tensors).forEach(({ data }, i) =>
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), start + listed[i]!.at),
  );
  return out.buffer;
}
export function unpack(bytes: ArrayBuffer): { head: Head; tensors: Tensors } {
  const length = new DataView(bytes).getUint32(0, true),
    { tensors: listed = [], ...head } = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes, 4, length)),
    ) as Head & { tensors?: Listed[] },
    start = aligned(4 + length),
    tensors: Tensors = {};
  for (const { name, type, dims, at, size } of listed) {
    const from = start + at,
      data =
        type === "float32"
          ? new Float32Array(bytes, from, size / 4)
          : type === "int64"
            ? new BigInt64Array(bytes, from, size / 8)
            : type === "int32"
              ? new Int32Array(bytes, from, size / 4)
              : new Uint8Array(bytes, from, size);
    tensors[name] = { type, dims, data };
  }
  return { head, tensors };
}

/** Two minutes of sound: longer passages go to the phone's tools in parts. */
const PART = 120 * SR;
/** Why the phone stopped a recording that the page did not stop. */
const ENDS: Record<string, string> = {
  full: "אין מקום פנוי בטלפון. ההקלטה נעצרה, ומה שהוקלט עד עכשיו נשמר.",
  lost: "המיקרופון נותק או נתפס על ידי אפליקציה אחרת.",
};

export interface Pipe {
  postMessage(message: ArrayBuffer): void;
  onmessage: ((e: { data: unknown }) => void) | null;
}
/** This page's line to the phone. There is one, because the phone closes the last when a new one opens. */
export let phone: Native | undefined;
/** Where the phone really ran a model and for how long, by what came out of it. */
export const ranOf = new WeakMap<Tensors, Ran>();
/** Undefined in a browser, and in a version of the app that has no runner of its own. */
export async function connect(
  pipe: Pipe | undefined = (globalThis as unknown as { t3plusSound?: Pipe }).t3plusSound,
): Promise<Native | undefined> {
  if (!pipe) return undefined;
  let calls = 0;
  const waiting = new Map<
      number,
      { resolve: (v: { head: Head; tensors: Tensors }) => void; reject: (e: Error) => void }
    >(),
    placed = new Map<string, string>(),
    labels = new Map<
      string,
      { label: string; total: number; tell?: Native["onLoad"] | undefined }
    >();
  const ask = (head: Head, tensors?: Tensors) =>
    new Promise<{ head: Head; tensors: Tensors }>((resolve, reject) => {
      const id = ++calls;
      waiting.set(id, {
        resolve: (answer) => {
          const { ms, loadMs, partial } = answer.head;
          if (head.op === "run" && typeof ms === "number")
            ranOf.set(answer.tensors, {
              place: head.device as Ran["place"],
              ms,
              partial: partial === true,
              ...(typeof loadMs === "number" && { loadMs }),
            });
          resolve(answer);
        },
        reject,
      });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a WebMessageListener port takes no origin.
      pipe.postMessage(pack({ ...head, id }, tensors));
    });
  pipe.onmessage = ({ data }) => {
    if (!(data instanceof ArrayBuffer)) return;
    const { head, tensors } = unpack(data);
    if (head.event === "load") {
      const m = labels.get(String(head.of));
      if (m) (m.tell ?? native.onLoad)?.(m.label, Number(head.got), m.total);
    } else if (head.event === "npu-checks") learn(head.npuChecks);
    else {
      const w = waiting.get(Number(head.id));
      waiting.delete(Number(head.id));
      if (typeof head.error === "string") w?.reject(new Error(head.error));
      else w?.resolve({ head, tensors });
    }
  };
  const fileOf = (model: string, device: Device): Pinned => {
    const m = MODELS[model]!;
    return device === "gpu" ? (m.gpu ?? m.cpu) : m.cpu;
  };
  const place = (key: string, text: string, devices: readonly Device[]) => {
    if (placed.get(key) === text) return;
    placed.set(key, text);
    native.onPlace?.(key, text, devices);
  };
  /** Asks for whatever there is after `from`. The phone waits a moment when that is nothing. */
  const read = async (take: string, from: number) => {
    const { head, tensors } = await ask({ op: "mic-read", take, from });
    return {
      x: tensors.pcm!.data as Float32Array,
      gaps: head.gaps as Gap[],
      silenced: head.silenced === true,
      end: typeof head.end === "string" ? (ENDS[head.end] ?? "") : undefined,
    };
  };
  // A cold start loads the NPU driver first. Giving up early would mean recording without the phone.
  const hello = await Promise.race([
    ask({ op: "hello" }).catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 20_000)),
  ]);
  if (!hello) return undefined;
  const onCpu = new Map<string, Set<string>>(),
    devices = new Set(hello.head.devices as Device[]),
    chip = typeof hello.head.chip === "string" ? hello.head.chip : undefined;
  const folder =
    typeof hello.head.trialFolder === "string" && hello.head.trialFolder.startsWith("https://")
      ? hello.head.trialFolder
      : undefined;
  devices.delete("npu-trial");
  if (
    folder &&
    Object.values(MODELS).some(({ trial }) => trial && !trialBlocked(trial, devices, chip, true))
  )
    devices.add("npu-trial");
  const kept = ({ carry, reset, peek }: RunOptions) => ({
    ...(carry ? { carry } : {}),
    ...(reset ? { reset: true } : {}),
    ...(peek ? { peek: true } : {}),
  });
  /** Nothing takes over from a model on trial: a silent change of processor would hide the answer. */
  const runTrial = async (key: string, model: string, feeds: Tensors, options: RunOptions) => {
    const { label, trial } = MODELS[model]!;
    if (!trial || !folder || trialBlocked(trial, devices, chip))
      throw new Error("הניסיון על NPU אינו זמין במכשיר הזה.");
    const { open, data } = trialFiles(trial, folder);
    for (const { sha256, bytes } of [open, data]) labels.set(sha256, { label, total: bytes });
    const { head, tensors } = await ask(
      { op: "run", node: key, device: "npu", model: open, data, ...kept(options) },
      feeds,
    ).catch((e: Error) => {
      throw new Error(`הניסיון על NPU נעצר, בלי לעבור ל־CPU. ${e.message}`);
    });
    if (head.partial !== false)
      throw new Error("הניסיון על NPU נעצר: הטלפון לא אישר שהכול רץ על ה־NPU.");
    const seconds = (ms: unknown) => (Number(ms) / 1000).toFixed(1);
    place(
      key,
      `${label} רץ על NPU, בלי מעבר ל־CPU. פתיחה ${seconds(head.loadMs)} שניות, הרצה אחרונה ${seconds(head.ms)} שניות.`,
      ["npu-trial"],
    );
    return tensors;
  };
  const checks = new Map<string, NpuCheck>(),
    /** Streams that are open on a checked NPU. */
    live = new Set<string>();
  const settle = () => {
    const all = Object.entries(MODELS).filter(([, m]) => m.checked),
      ready = devices.has("npu") && all.every(([name]) => checks.get(name)?.passed === true);
    if (ready === devices.has("npu-checked")) return;
    if (ready) devices.add("npu-checked");
    else devices.delete("npu-checked");
    native.onDevices?.();
  };
  const learn = (found: unknown) => {
    checks.clear();
    for (const [name, { checked }] of Object.entries(MODELS)) {
      const check =
        checked && (found as Record<string, NpuCheck> | undefined)?.[checked.edits.sha256];
      if (check) checks.set(name, check);
    }
    settle();
  };
  const toCpu = (key: string, model: string) =>
    onCpu.set(key, (onCpu.get(key) ?? new Set<string>()).add(model));
  /**
   * When the NPU stops or its check is gone, the stream goes on from the same place on the CPU. It
   * stays there to its end, because what it remembers went along.
   */
  const runChecked = async (key: string, model: string, feeds: Tensors, options: RunOptions) => {
    const { label, cpu, checked } = MODELS[model]!;
    live.add(key);
    if (devices.has("npu-checked") && !onCpu.get(key)?.has(model)) {
      const ran = await native.probe(key, model, "npu", feeds, options).catch((e: Error) => e);
      if (!(ran instanceof Error) && !ran.partial) {
        place(key, `${label} רץ על NPU, בלי מעבר ל־CPU.`, ["npu-checked"]);
        return ran.tensors;
      }
      // A stream that was closed meanwhile says nothing about the NPU.
      if (ran instanceof Error && !live.has(key)) throw ran;
      toCpu(key, model);
      const why = ran instanceof Error ? ran.message : "חלק מהמודל רץ על ה־CPU.";
      void native
        .judge(model, { passed: false, at: Date.now(), why: `נעצר באמצע הכתבה. ${why}` })
        .catch(() => undefined);
      if (!(ran instanceof Error)) return ran.tensors;
    } else toCpu(key, model);
    place(key, "ה־NPU נעצר. ממשיך מאותו מקום על ה־CPU.", ["cpu"]);
    labels.set(cpu.sha256, { label, total: cpu.bytes });
    const { tensors } = await ask(
      {
        op: "run",
        node: key,
        device: "cpu",
        model: cpu,
        adopt: checked!.file.sha256,
        ...kept(options),
      },
      feeds,
    );
    return tensors;
  };
  /** Why TinyASR's heavy part cannot run on this phone's NPU. */
  const tinyasrBlocked = () =>
    hello.head.tinyasrNpu === true
      ? trialBlocked(TINYASR_NPU, devices, chip, !!folder)
      : "צריך גרסה חדשה יותר של T3Code+\u200e.";
  const tinyasrSets = () =>
    TINYASR_NPU.sets.map((sizes) => ({
      sizes: sizes.map((size) => ({ frames: size.frames, ...trialFiles(size, folder!) })),
    }));
  const npuRan = (said: unknown, before: Heard["npu"]): Heard["npu"] => {
    if (typeof said !== "object" || said === null) return before;
    const { runs, ms, why, next } = said as Record<string, unknown>;
    return {
      runs: (before?.runs ?? 0) + Number(runs),
      ms: (before?.ms ?? 0) + Number(ms),
      ...(typeof why === "string" && { why }),
      ...(typeof next === "string" && { next }),
    };
  };
  /** How each open TinyASR node was opened. */
  const opened = new Map<string, Pick<Heard, "loadMs" | "threads" | "npu">>();
  const forget = (node: string) => {
    opened.delete(node);
    void ask({ op: "forget", node }).catch(() => undefined);
  };
  const tinyasr: NativeTinyasr = {
    async run(node, request, onLoad) {
      let open: Head = {},
        refused: string | undefined;
      if (request.do === "open") {
        const model = FILES[`tinyasr-${request.lang}`]!,
          vad = FILES["tinyasr-vad"]!;
        for (const { sha256, bytes } of [model, vad])
          labels.set(sha256, { label: "TinyASR", total: bytes, tell: onLoad });
        open = { lang: request.lang, known: request.known, model, vad };
        if (request.npu) {
          refused = tinyasrBlocked();
          if (!refused) open.npu = tinyasrSets();
        }
      }
      const { head } = await ask(
        { op: "tinyasr", do: request.do, node, ...open },
        request.do === "push"
          ? { x: { type: "float32", dims: [request.x.length], data: request.x } }
          : {},
      );
      if (request.do === "open")
        opened.set(node, {
          loadMs: Number(head.loadMs),
          threads: Number(head.threads),
          npu: refused ? { runs: 0, ms: 0, why: refused } : undefined,
        });
      const was = opened.get(node) ?? { loadMs: 0, threads: 0 },
        about = { ...was, npu: npuRan(head.npu, was.npu) };
      if (request.do === "finish") opened.delete(node);
      else if (opened.has(node)) opened.set(node, about);
      return {
        events: typeof head.events === "string" ? head.events : "[]",
        ms: Number(head.ms ?? 0),
        ...about,
      };
    },
    close: forget,
  };
  const native: Native = {
    devices,
    chip,
    ...(hello.head.tinyasr === true && { tinyasr }),
    checks: hello.head.npuChecks ? checks : undefined,
    async probe(key, model, on, feeds, options) {
      const { label, cpu, checked } = MODELS[model]!,
        file = on === "cpu" ? cpu : checked!.file;
      labels.set(file.sha256, { label, total: file.bytes });
      const { head, tensors } = await ask(
        {
          op: "run",
          node: key,
          model: file,
          ...(on === "npu"
            ? { device: "npu", dims: checked!.dims, edits: checked!.edits }
            : { device: "cpu" }),
          ...kept(options),
        },
        feeds,
      );
      return {
        tensors,
        ms: Number(head.ms),
        loadMs: Number(head.loadMs),
        compileMs: Number(head.compileMs),
        partial: head.partial !== false,
      };
    },
    async judge(model, check) {
      if (check) checks.set(model, check);
      else checks.delete(model);
      settle();
      const { file, edits } = MODELS[model]!.checked!;
      await ask({ op: "npu-check", model: edits.sha256, of: file.sha256, check });
    },
    async stored(model) {
      const { file, edits } = MODELS[model]!.checked!;
      if (!hello.head.npuChecks) return 0;
      const { head } = await ask({ op: "npu-files", files: [edits.sha256, file.sha256] });
      return Number(head.bytes);
    },
    power: async () => (await ask({ op: "power" })).head,
    tools: new Set(hello.head.tools as Tool[]),
    takes: hello.head.takes as Native["takes"],
    async run(key, model, device, feeds, options) {
      if (device === "npu-trial") return runTrial(key, model, feeds, options);
      if (device === "npu-checked") return runChecked(key, model, feeds, options);
      if (device === "npu" && onCpu.get(key)?.has(model)) {
        device = "cpu";
        place(key, "ה־NPU לא הצליח להפעיל את המודל. רץ על CPU.", ["cpu"]);
      }
      const file = fileOf(model, device),
        dims = device === "npu" ? MODELS[model]!.npu : undefined;
      labels.set(file.sha256, { label: MODELS[model]!.label, total: file.bytes });
      const request = (target: Device) =>
        ask(
          {
            op: "run",
            node: key,
            device: target,
            model: { url: file.url, bytes: file.bytes, sha256: file.sha256 },
            ...(dims && target === "npu" ? { dims } : {}),
            ...kept(options),
          },
          feeds,
        );
      const { head, tensors } = await request(device).catch((error: unknown) => {
        // A recurrent model cannot change processors halfway through a stream.
        if (device !== "npu" || (options.carry && !options.reset)) throw error;
        toCpu(key, model);
        place(key, "ה־NPU לא הצליח להפעיל את המודל. רץ על CPU.", ["cpu"]);
        return request("cpu");
      });
      if (head.partial)
        place(key, `חלק מהמודל לא נכנס ל‑${device.toUpperCase()} ורץ על ה‑CPU.`, [device, "cpu"]);
      else if (
        device === "npu" &&
        head.partial === false &&
        !placed.has(key) &&
        !onCpu.get(key)?.has(model)
      ) {
        // Android disables CPU fallback for a strict session. Wait for its first successful result.
        place(key, `${MODELS[model]!.label} החזיר תוצאה על NPU ללא מעבר ל־CPU.`, [device]);
      }
      return tensors;
    },
    async tool(key, name, device, x, options) {
      labels.set(name, { label: `DesertAnt ${name}`, total: 1 });
      const send = (from: number, to: number) =>
        ask(
          { op: "tool", tool: name, node: key, device, options, total: x.length, at: from },
          { x: { type: "float32", dims: [to - from], data: x.subarray(from, to) } },
        );
      let at = 0;
      for (; x.length - at > PART; at += PART) await send(at, at + PART);
      const { head, tensors } = await send(at, x.length);
      native.onLoad?.(`DesertAnt ${name}`, 1, 1);
      if (typeof head.ranOn === "string") {
        const ran = head.ranOn.toLowerCase();
        place(
          key,
          `רץ על ${head.ranOn}.`,
          (["npu", "gpu", "cpu"] as const).filter((d) => ran.includes(d)),
        );
      }
      return tensors;
    },
    close(key) {
      live.delete(key);
      onCpu.delete(key);
      placed.delete(key);
      forget(key);
    },
    keep: (models) =>
      void ask({
        op: "keep",
        // A name of `MODELS`, or of `FILES` for what only the phone opens.
        models: models.flatMap((m) =>
          FILES[m]
            ? [FILES[m].sha256]
            : [
                MODELS[m]!.cpu.sha256,
                ...(MODELS[m]!.gpu ? [MODELS[m]!.gpu!.sha256] : []),
                ...(MODELS[m]!.trial ? [MODELS[m]!.trial!.open.sha256] : []),
                ...(MODELS[m]!.checked ? [MODELS[m]!.checked!.file.sha256] : []),
              ],
        ),
      }).catch(() => undefined),
    async openMic(options, hooks, take, from) {
      if (from === undefined)
        await ask({ op: "mic-start", take, ...options }).catch((e: Error) => {
          throw new Error(
            e.message === "permission"
              ? "אין הרשאה למיקרופון. מאשרים אותה ולוחצים שוב."
              : e.message === "busy"
                ? "הקלטה אחרת כבר רצה בטלפון. סוגרים ופותחים את האולפן כדי לחזור אליה."
                : `המיקרופון לא נפתח: ${e.message}`,
          );
        });
      let asked = false,
        silenced = false,
        known = 0;
      const follow = async () => {
        for (let at = from ?? 0; ;) {
          const r = await read(take, at);
          for (let i = 0; i < r.x.length; i += 1600) hooks.hear(r.x.subarray(i, i + 1600));
          at += r.x.length;
          if (r.gaps.length > known) {
            known = r.gaps.length;
            hooks.gaps(r.gaps);
          }
          if (r.silenced !== silenced) hooks.silenced((silenced = r.silenced));
          if (r.end !== undefined) return r.end;
        }
      };
      let broken: Error | undefined;
      const all = follow().then(
        (reason) => {
          if (!asked) hooks.lost(reason);
        },
        (e: Error) => {
          broken = e;
          if (!asked) hooks.lost(`הקשר עם ההקלטה בטלפון נותק: ${e.message}`);
        },
      );
      return {
        stop: async () => {
          asked = true;
          await ask({ op: "mic-stop", take });
          await all;
          if (broken) throw broken;
        },
      };
    },
    async fetchTake(id, from, onAudio) {
      for (let at = from; ;) {
        const { x, gaps, end } = await read(id, at);
        onAudio(x);
        at += x.length;
        if (end !== undefined) return { gaps, reason: end };
      }
    },
    dropTake: (id) => void ask({ op: "mic-drop", take: id }).catch(() => undefined),
  };
  learn(hello.head.npuChecks);
  phone = native;
  return native;
}
