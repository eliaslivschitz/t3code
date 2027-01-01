/**
 * Telegram's TinyASR (Apache 2.0): the phone's own build of it when the app has one, and otherwise
 * through the C API that its WebAssembly build exports.
 */
import { audio } from "./kit.ts";
import { PLACE } from "./npu.ts";
import { SR, type CreateProcessor, type NodeContext, type Params, type Word } from "./types.ts";

/** One language per recognition, and one pack per language here. */
export const tinyasrLanguage = (params: Params) => (params.lang === "en" ? "en" : "he");
export const tinyasrFiles = (params: Params) => [
  "tinyasr-wasm",
  "tinyasr-wasm-relaxed",
  "tinyasr-vad",
  `tinyasr-${tinyasrLanguage(params)}`,
];

interface Exports {
  readonly memory: WebAssembly.Memory;
  tinyasr_alloc(bytes: number): number;
  tinyasr_dealloc(at: number, bytes: number): void;
  tinyasr_clock(): number;
  tinyasr_load(
    asr: number,
    asrBytes: number,
    vad: number,
    vadBytes: number,
    error: number,
    errorBytes: number,
  ): number;
  tinyasr_session_new(
    models: number,
    lang: number,
    clock: number,
    beam: number,
    lowCpu: number,
    error: number,
    errorBytes: number,
  ): number;
  tinyasr_session_set_context(
    session: number,
    title: number,
    description: number,
    caption: number,
    score: number,
  ): void;
  tinyasr_session_push(session: number, pcm: number, samples: number): number;
  tinyasr_session_finish(session: number): number;
}
interface Said {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly join?: boolean;
}
type Event =
  | { readonly type: "commit"; readonly words: readonly Said[] }
  | { readonly type: "partial"; readonly open: readonly Said[]; readonly tail: readonly Said[] }
  | { readonly type: "eou" };

const ERROR_BYTES = 512;
const gunzip = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer(),
  );

/** One recognition. Both give the same events, as a JSON list. */
interface Recognizer {
  push(part: Float32Array): string | Promise<string>;
  finish(): string | Promise<string>;
}

async function builtIn(
  ask: NonNullable<NodeContext["tinyasr"]>,
  lang: "he" | "en",
  known: string,
  npu: boolean,
): Promise<Recognizer> {
  await ask({ do: "open", lang, known, npu });
  return {
    // A copy, because only these samples are to travel and not all that they are a view of.
    push: (part) => ask({ do: "push", x: part.slice() }),
    finish: () => ask({ do: "finish" }),
  };
}

async function webAssembly(c: NodeContext, lang: string, known: string): Promise<Recognizer> {
  const [plain, relaxed, vad, asr] = tinyasrFiles(c.params);
  const quick = await c.bytes(relaxed!);
  const { instance } = await WebAssembly.instantiate(
    WebAssembly.validate(quick as BufferSource) ? quick : await c.bytes(plain!),
    { env: { now: () => performance.now() / 1000 } },
  );
  const x = instance.exports as unknown as Exports;
  // The memory grows inside calls, so a view of it is only good until the next one.
  const heap = () => new Uint8Array(x.memory.buffer);
  const put = (bytes: Uint8Array) => {
    const at = x.tinyasr_alloc(bytes.length);
    heap().set(bytes, at);
    return at;
  };
  const cstring = (text: string) => put(new TextEncoder().encode(`${text}\0`));
  const read = (at: number) => {
    const all = heap();
    return new TextDecoder().decode(all.slice(at, all.indexOf(0, at)));
  };
  const made = (make: (error: number) => number) => {
    const error = x.tinyasr_alloc(ERROR_BYTES);
    heap()[error] = 0;
    const handle = make(error);
    if (!handle) throw new Error(read(error) || "TinyASR לא נטען");
    x.tinyasr_dealloc(error, ERROR_BYTES);
    return handle;
  };

  const model = await gunzip((await c.bytes(asr!)) as Uint8Array<ArrayBuffer>),
    speech = await gunzip((await c.bytes(vad!)) as Uint8Array<ArrayBuffer>);
  const modelAt = put(model),
    speechAt = put(speech);
  const models = made((error) =>
    x.tinyasr_load(modelAt, model.length, speechAt, speech.length, error, ERROR_BYTES),
  );
  x.tinyasr_dealloc(modelAt, model.length);
  x.tinyasr_dealloc(speechAt, speech.length);
  // A beam of 0 is the library's own.
  const session = made((error) =>
    x.tinyasr_session_new(models, cstring(lang), x.tinyasr_clock(), 0, 0, error, ERROR_BYTES),
  );
  if (known) x.tinyasr_session_set_context(session, cstring(known), 0, 0, 0);
  const pcm = x.tinyasr_alloc(SR * 4);
  return {
    push(part) {
      new Float32Array(x.memory.buffer, pcm, part.length).set(part);
      return read(x.tinyasr_session_push(session, pcm, part.length));
    },
    finish: () => read(x.tinyasr_session_finish(session)),
  };
}

export const tinyasr: CreateProcessor = async (c) => {
  const lang = tinyasrLanguage(c.params),
    known = String(c.params.known ?? "").trim();
  const recognizer = c.tinyasr
    ? await builtIn(c.tinyasr, lang, known, lang === "he" && c.params[PLACE] === "npu")
    : await webAssembly(c, lang, known);

  let base = -1,
    line = 0,
    shown = false;
  const say = (said: readonly Said[], final: boolean) => {
    const words: Word[] = [];
    for (const { text, start, end, join } of said) {
      const last = join ? words.pop() : undefined;
      words.push({
        text: (last?.text ?? "") + text,
        t0: last?.t0 ?? base / SR + start,
        t1: base / SR + end,
      });
    }
    // Words that were shown and then taken back leave an empty line behind.
    if (!words.length && !shown) return;
    c.emit("out", "text", {
      id: `w${line}`,
      t0: words[0]?.t0 ?? base / SR,
      t1: words.at(-1)?.t1 ?? base / SR,
      text: words.map((w) => w.text).join(" "),
      final,
      words,
    });
    shown = !final && words.length > 0;
    if (final) line++;
  };
  /** A commit is a finished sentence; a partial is everything said after the last one. */
  const take = (events: string) => {
    for (const event of JSON.parse(events) as readonly Event[]) {
      if (event.type === "commit") say(event.words, true);
      else if (event.type === "partial") say([...event.open, ...event.tail], false);
    }
  };
  return {
    async push(_, item) {
      const { t, x: samples } = audio(item);
      if (base < 0) base = t;
      for (let from = 0; from < samples.length; from += SR) {
        take(await recognizer.push(samples.subarray(from, from + SR)));
      }
    },
    async flush() {
      if (base < 0) return;
      take(await recognizer.finish());
      if (shown) say([], true);
    },
  };
};
