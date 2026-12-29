// oxlint-disable effecttsgo/node-builtin-import -- used by a worker thread without an Effect runtime.
// onnxruntime for the thread that runs dictations: the models it opened, and what `carry` keeps.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";

import type { RunOptions, Tensor, Tensors } from "@t3tools/sound-studio/chain";
import type * as Ort from "onnxruntime-node";

type State = Record<string, Ort.Tensor>;

const threads = Math.max(1, Math.min(4, Math.floor(NodeOS.availableParallelism() / 2)));
/** Models below this many bytes answer sooner on one thread than on several. */
const SMALL = 20_000_000;

/** `baseUrl` is where onnxruntime is looked for, and `pathOf` where a model is on this computer. */
export function makeOrt(baseUrl: string, pathOf: (model: string) => string) {
  let loaded: typeof Ort | undefined;
  function ort() {
    if (!loaded) {
      loaded = NodeModule.createRequire(baseUrl)("onnxruntime-node") as typeof Ort;
      loaded.env.logLevel = "error";
    }
    return loaded;
  }

  const sessions = new Map<string, Promise<Ort.InferenceSession>>();
  function session(model: string) {
    let made = sessions.get(model);
    if (!made) {
      made = (async () => {
        const path = pathOf(model);
        return ort().InferenceSession.create(path, {
          executionProviders: ["cpu"],
          graphOptimizationLevel: "all",
          intraOpNumThreads: (await NodeFSP.stat(path)).size < SMALL ? 1 : threads,
          interOpNumThreads: 1,
          // x64 CPUs without VNNI overflow on int8 weights, and every score comes back near zero.
          // Threads that wait for the next frame sleep instead of keeping a core busy.
          extra: { session: { x64quantprecision: "1", intra_op: { allow_spinning: "0" } } },
        });
      })();
      made.catch(() => sessions.delete(model));
      sessions.set(model, made);
    }
    return made;
  }

  /** What `carry` keeps, per node and model: input name to tensor. */
  const carried = new Map<string, State>();
  /** The free sizes of a state that no call has filled yet count as one. */
  function emptyState(meta: Ort.InferenceSession.ValueMetadata | undefined) {
    if (!meta?.isTensor) throw new Error("this model keeps a state it does not describe");
    const dims = meta.shape.map((d) => (typeof d === "number" && d > 0 && d < 2 ** 31 ? d : 1)),
      size = dims.reduce((a, b) => a * b, 1),
      { Tensor } = ort();
    return meta.type === "int64"
      ? new Tensor("int64", new BigInt64Array(size), dims)
      : new Tensor("float32", new Float32Array(size), dims);
  }
  /** The same rules for `carry`, `reset` and `peek` as the page's own worker. */
  async function run(node: string, model: string, feeds: Tensors, options: RunOptions) {
    const s = await session(model),
      { Tensor } = ort(),
      key = `${node}:${model}`,
      input: State = {};
    for (const [name, t] of Object.entries(feeds)) input[name] = new Tensor(t.type, t.data, t.dims);
    // An empty map means "every input I did not give, from the output called new_<input>".
    const links = options.carry
      ? Object.keys(options.carry).length
        ? options.carry
        : Object.fromEntries(s.inputNames.filter((n) => !(n in feeds)).map((n) => [`new_${n}`, n]))
      : undefined;
    if (options.reset && !options.peek) carried.delete(key);
    const before = options.reset ? undefined : carried.get(key);
    if (links) {
      for (const name of Object.values(links))
        if (!before && !(name in feeds))
          input[name] = emptyState(s.inputMetadata.find((i) => i.name === name));
      Object.assign(input, before);
    }
    const out = await s.run(input);
    if (links && !options.peek) {
      const next: State = { ...before };
      for (const [from, to] of Object.entries(links)) next[to] = out[from]!;
      carried.set(key, next);
    }
    return out as unknown as Record<string, Tensor>;
  }

  return {
    session,
    run,
    /** Forgets what `carry` kept for every node and model whose key starts with this. */
    drop(prefix: string) {
      for (const key of carried.keys()) if (key.startsWith(prefix)) carried.delete(key);
    },
  };
}
