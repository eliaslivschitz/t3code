import { dot, Fbank } from "./dsp.ts";
import { MODELS, placeOf } from "./models.ts";
import type { Native } from "./native.ts";
import { readPower, type PowerReading } from "./power.ts";
import { modelsOf, type GraphNode } from "./registry.ts";
import { f32, i64, type Device, type Params, type Tensors } from "./types.ts";

/** The setting of a dictation card that asks for the NPU. The sound canvas has a device on every card. */
export const PLACE = "place";
/**
 * The models of a dictation that the phone runs for the page, and on what. The NPU is used wherever
 * a model needs no comparison first. One that does goes there only when every card that uses it asks
 * for that and this phone's comparison passed.
 */
export function dictationPlaces(
  nodes: readonly { readonly type: string; readonly params: Readonly<Record<string, unknown>> }[],
  native: readonly Device[],
  strict: boolean,
) {
  const places = new Map<string, Device>(),
    users = new Map<string, boolean>();
  for (const { type, params } of nodes)
    for (const name of modelsOf({ type, params: params as Params } satisfies Pick<
      GraphNode,
      "type" | "params"
    >))
      users.set(name, params[PLACE] === "npu" && users.get(name) !== false);
  for (const [name, asked] of users) {
    const model = MODELS[name];
    if (!model) continue;
    const checked = asked ? placeOf(model, "npu-checked", native) : "cpu",
      on = checked === "cpu" ? placeOf(model, "npu", native) : checked;
    if (on !== "cpu" || (strict && native.includes("cpu") && !model.small)) places.set(name, on);
  }
  return places;
}

/** One call of a model on one processor. The times are the phone's own, in ms. */
export interface Probed {
  readonly tensors: Tensors;
  readonly ms: number;
  readonly loadMs: number;
  /** The part of the first opening that made the NPU's own version. 0 when it was there already. */
  readonly compileMs: number;
  readonly partial: boolean;
}
export interface Timing {
  readonly chunks: number;
  readonly p50: number;
  readonly p95: number;
  readonly loadMs: number;
  readonly compileMs: number;
}
export interface Sustained {
  readonly chunks: number;
  readonly seconds: number;
  /** The first is from before the run and the last from after it. Empty where the phone does not tell. */
  readonly power: readonly PowerReading[];
}
export interface NpuReport {
  /** Between the two processors with the same model. The lowest over the pieces, and the largest. */
  readonly cosine: number;
  readonly maxAbs: number;
  readonly tokens: number;
  /** The words of the file that dictation uses on the CPU, which is another export of the model. */
  readonly sameAsToday: boolean;
  readonly npu?: Timing;
  readonly cpu?: Timing;
  readonly long?: { readonly npu: Sustained; readonly cpu: Sustained };
}
export interface NpuCheck {
  readonly passed: boolean;
  readonly at: number;
  /** Where it stopped, and what the phone said. */
  readonly why?: string;
  readonly report?: NpuReport;
}

const ENCODER = "asr-enc",
  /** As in the transcription itself: 1.28 seconds, and a little of what follows. */
  ROWS = 141,
  SHIFT = 128,
  WIDTH = 80,
  /** An emulated NPU stayed above 0.99999. Without the edits it was below 0.996, and words changed. */
  CLOSE = 0.999,
  TIMED = 40;
/** Speech for one piece of the encoder. */
export const PIECE_SECONDS = SHIFT / 100;

const piecesOf = (sound: Float32Array) => {
  const rows = Fbank.all(sound, false, WIDTH);
  return Array.from({ length: Math.floor((rows.length / WIDTH - ROWS) / SHIFT) + 1 }, (_, i) =>
    f32(rows.slice(i * SHIFT * WIDTH, (i * SHIFT + ROWS) * WIDTH), [1, ROWS, WIDTH]),
  );
};
const cosine = (a: Float32Array, b: Float32Array) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
const share = (times: readonly number[], part: number) =>
  times.toSorted((a, b) => a - b)[Math.ceil(times.length * part) - 1]!;

type Phone = Pick<Native, "probe" | "judge" | "power" | "close" | "keep">;
type On = Parameters<Native["probe"]>[2];

/** The words that a stream of the encoder gives when the likeliest token is taken each time. */
async function tokensOf(phone: Phone, node: string, encoded: readonly Tensors[string][]) {
  const small = async (model: string, feeds: Tensors, name: string) =>
      (await phone.probe(node, model, "cpu", feeds, {})).tensors[name]!.data as Float32Array,
    decode = (last: readonly number[]) => small("asr-dec", { y: i64(last, [1, 2]) }, "decoder_out");
  const said: number[] = [];
  let last = [-1, 0],
    decoded = await decode(last);
  for (const { data, dims } of encoded) {
    const [, frames, size] = dims as [number, number, number];
    for (let k = 0; k < frames; k++) {
      const logit = await small(
        "asr-join",
        {
          encoder_out: f32((data as Float32Array).slice(k * size, (k + 1) * size), [1, size]),
          decoder_out: f32(decoded, [1, size]),
        },
        "logit",
      );
      const best = logit.indexOf(logit.reduce((a, b) => Math.max(a, b)));
      if (best === 0 || best === 2) continue;
      said.push(best);
      last = [last[1]!, best];
      decoded = await decode(last);
    }
  }
  return said;
}

/**
 * Runs the same speech through the NPU and the CPU, each remembering its own past, then times both
 * and lets each work without a break. Only a phone that got through all of it may use the NPU.
 */
export async function checkNpu(
  phone: Phone,
  sound: Float32Array,
  o: {
    readonly signal: AbortSignal;
    readonly tell: (step: string) => void;
    /** How long each processor works without a break. */
    readonly seconds: number;
  },
): Promise<NpuCheck> {
  const pieces = piecesOf(sound),
    at = Date.now(),
    opened = new Set<string>();
  const encode = async (on: On, i: number) => {
    o.signal.throwIfAborted();
    const node = `npu-check-${on}`;
    opened.add(node);
    return phone.probe(
      node,
      ENCODER,
      on,
      { x: pieces[i % pieces.length]! },
      { carry: {}, reset: i === 0 },
    );
  };
  const stream = async (on: On) => {
    const out: Probed[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const ran = await encode(on, i);
      if (on === "npu" && ran.partial) throw new Error("חלק מהמודל רץ על ה־CPU.");
      out.push(ran);
    }
    return out;
  };
  const time = async (on: On, { loadMs, compileMs }: Probed): Promise<Timing> => {
    const times: number[] = [];
    for (let i = 0; i < TIMED; i++) times.push((await encode(on, i)).ms);
    return { chunks: TIMED, p50: share(times, 0.5), p95: share(times, 0.95), loadMs, compileMs };
  };
  const work = async (on: On): Promise<Sustained> => {
    const power: PowerReading[] = [],
      read = async () => {
        const now = await readPower(phone);
        if (now) power.push(now);
      };
    await read();
    const began = performance.now();
    let chunks = 0,
      asked = began;
    do {
      await encode(on, chunks++);
      if (performance.now() - asked >= 5000) {
        asked = performance.now();
        await read();
      }
    } while (performance.now() - began < o.seconds * 1000);
    const seconds = (performance.now() - began) / 1000;
    await read();
    return { chunks, seconds, power };
  };
  const judge = async (check: Omit<NpuCheck, "at">) => {
    const whole = { ...check, at };
    await phone.judge(ENCODER, whole);
    return whole;
  };
  /** What the NPU itself does wrong is an answer. A phone that cannot run the CPU's part is not. */
  const onNpu = async <T>(work: Promise<T>) => {
    try {
      return await work;
    } catch (e) {
      o.signal.throwIfAborted();
      return e instanceof Error ? e : new Error(String(e));
    }
  };
  let report: NpuReport | undefined;
  const failed = (why: string) => judge({ passed: false, why, ...(report && { report }) });
  try {
    // First, so that a download that fails is not taken for an answer about the NPU.
    o.tell("מריץ דיבור לדוגמה על ה־CPU");
    const same = await stream("same");
    // Making the NPU's version takes much memory, and an app that runs out of it is closed.
    phone.keep([]);
    o.tell("פותח את המודל על ה־NPU. בפעם הראשונה הטלפון מהדר אותו, וזה יכול לקחת דקות");
    const npu = await onNpu(stream("npu"));
    if (npu instanceof Error) return await failed(npu.message);
    o.tell("מריץ את המודל של היום על ה־CPU");
    const today = await stream("cpu");
    o.tell("משווה את המספרים ואת המילים");
    const encoded = (ran: readonly Probed[]) => ran.map((r) => r.tensors.encoder_out!),
      words = (ran: readonly Probed[]) => {
        opened.add("npu-check-words");
        return tokensOf(phone, "npu-check-words", encoded(ran));
      },
      pairs = encoded(npu).map(
        (t, i) => [t.data as Float32Array, encoded(same)[i]!.data as Float32Array] as const,
      ),
      [mine, theirs, now] = [await words(npu), await words(same), await words(today)];
    report = {
      cosine: pairs.reduce((least, [a, b]) => Math.min(least, cosine(a, b)), 1),
      maxAbs: pairs.reduce(
        (most, [a, b]) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), most),
        0,
      ),
      tokens: theirs.length,
      sameAsToday: mine.join() === now.join(),
    };
    if (!(report.cosine >= CLOSE))
      return await failed(`ההשוואה נכשלה: המספרים מה־NPU שונים מדי מאלה של ה־CPU.`);
    if (!theirs.length || mine.join() !== theirs.join())
      return await failed(`ההשוואה נכשלה: המילים מה־NPU שונות מאלה של ה־CPU.`);

    o.tell("מודד זמן לכל קטע");
    const quick = await onNpu(time("npu", npu[0]!));
    if (quick instanceof Error) return await failed(quick.message);
    report = { ...report, npu: quick, cpu: await time("cpu", today[0]!) };

    o.tell(`עומס רצוף על ה־CPU, ${o.seconds} שניות`);
    const cpu = await work("cpu");
    o.tell(`עומס רצוף על ה־NPU, ${o.seconds} שניות`);
    const long = await onNpu(work("npu"));
    if (long instanceof Error) return await failed(long.message);
    report = { ...report, long: { npu: long, cpu } };
    return await judge({ passed: true, report });
  } finally {
    for (const node of opened) phone.close(node);
    phone.keep([]);
  }
}

/** Faster at the middle and at the slow end. Anything else is no reason to choose the NPU. */
export const isFaster = ({ npu, cpu }: NpuReport) =>
  npu !== undefined && cpu !== undefined && npu.p50 < cpu.p50 && npu.p95 <= cpu.p95;

/** Why no comparison can run here, or nothing when it can. */
export function checkBlocked(phone: Pick<Native, "devices" | "checks"> | undefined) {
  if (!phone?.devices.has("npu"))
    return "NPU עובד רק מתוך T3Code+\u200e בטלפון Android עם שבב Snapdragon. באייפון, במחשב ובדפדפן אין מי שיריץ עליו, והתמלול נשאר על ה־CPU.";
  if (!phone.checks) return "צריך גרסה חדשה יותר של T3Code+\u200e כדי לבדוק את המודל הזה על ה־NPU.";
  return undefined;
}
