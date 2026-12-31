// oxlint-disable effecttsgo/node-builtin-import -- a worker thread without an Effect runtime; its messages have no target origin.
// Runs whole dictations through the user's steps: the models and the arithmetic around them would
// both hold up the server's event loop.
import * as NodeFSP from "node:fs/promises";
import * as NodeWorkerThreads from "node:worker_threads";

import type { ChainGraph } from "@t3tools/sound-studio/chain";

import { StepsDictation, type StepsReply } from "@t3tools/sound-studio/steps";
import { makeOrt } from "./ort.ts";

export type ToWorker =
  | {
      readonly op: "open";
      readonly key: string;
      readonly graph: ChainGraph;
      readonly left: ReadonlyArray<string>;
      /** Where the models and texts of these nodes are, by their names in the studio. */
      readonly paths: ReadonlyMap<string, string>;
      /** Nobody saved this way: its answers tell what every step did. */
      readonly tried: boolean;
      /** Its answers bring the words that were written, with their sound. */
      readonly rehear?: { readonly around: number } | undefined;
    }
  | {
      readonly op: "sound";
      readonly id: number;
      readonly key: string;
      readonly x: Float32Array;
      readonly last: boolean;
    }
  | {
      readonly op: "said";
      readonly id: number;
      readonly key: string;
      readonly add: string;
      readonly tentative: string;
      readonly last: boolean;
    }
  | {
      readonly op: "rewritten";
      readonly ask: number;
      readonly text?: string;
      readonly error?: string;
    }
  /** A command waits behind sound that is still worked on, so the dictation ends after it. */
  | { readonly op: "hurry"; readonly key: string }
  | { readonly op: "close"; readonly key: string };
export type FromWorker =
  | { readonly id: number; readonly reply: StepsReply }
  | { readonly id: number; readonly error: string }
  /** The model that rewrites runs in the server's own thread. */
  | {
      readonly ask: number;
      readonly key: string;
      readonly node: string;
      readonly text: string;
    };

const parent = NodeWorkerThreads.parentPort!;
const { baseUrl } = NodeWorkerThreads.workerData as { readonly baseUrl: string };

const paths = new Map<string, string>();
const pathOf = (name: string) => {
  const path = paths.get(name);
  if (path === undefined) throw new Error(`${name} is not on this computer`);
  return path;
};
const { session, run, drop } = makeOrt(baseUrl, pathOf);

const asks = new Map<number, PromiseWithResolvers<string>>();
let nextAsk = 0;

type Entry = {
  readonly dictation: StepsDictation;
  turn: Promise<unknown>;
  /** What it was asked and has not answered. */
  asked: number;
  hurried: boolean;
};
const dictations = new Map<string, Entry>();
function open(m: Extract<ToWorker, { op: "open" }>) {
  for (const [name, path] of m.paths) paths.set(name, path);
  const host = {
    hurried: () => entry.hurried || entry.asked > 1,
    run,
    bytes: (file: string) => NodeFSP.readFile(pathOf(file)),
    rewrite: (node: string, text: string) => {
      const ask = nextAsk++,
        answer = Promise.withResolvers<string>();
      asks.set(ask, answer);
      send({ ask, key: m.key, node, text });
      return answer.promise;
    },
    drop,
    rehear: m.rehear,
  };
  const entry: Entry = {
    dictation: new StepsDictation(m.graph, m.key, host, m.left, m.tried),
    turn: Promise.resolve(),
    asked: 0,
    hurried: false,
  };
  dictations.set(m.key, entry);
  // Loaded while the person begins to speak, not when the first sentence waits for them.
  for (const [name, path] of m.paths)
    if (path.endsWith(".onnx")) void session(name).catch(() => undefined);
}
function answer(m: Extract<ToWorker, { op: "sound" | "said" }>) {
  const entry = dictations.get(m.key);
  if (!entry) return Promise.reject(new Error("this dictation is closed"));
  const { dictation } = entry;
  entry.asked += 1;
  const reply = entry.turn
    .then(() =>
      m.op === "sound" ? dictation.sound(m.x, m.last) : dictation.said(m.add, m.tentative, m.last),
    )
    .finally(() => {
      entry.asked -= 1;
    });
  entry.turn = reply.catch(() => undefined);
  return reply;
}
const send = (message: FromWorker, transfer: ArrayBuffer[] = []) =>
  parent.postMessage(message, transfer);

parent.on("message", (m: ToWorker) => {
  if (m.op === "open") return open(m);
  if (m.op === "rewritten") {
    const answer = asks.get(m.ask);
    asks.delete(m.ask);
    if (m.text === undefined) answer?.reject(new Error(m.error));
    else answer?.resolve(m.text);
    return;
  }
  if (m.op === "hurry") {
    const entry = dictations.get(m.key);
    if (entry) entry.hurried = true;
    return;
  }
  if (m.op === "close") {
    void dictations.get(m.key)?.dictation.close();
    dictations.delete(m.key);
    return;
  }
  answer(m).then(
    (reply) =>
      send({ id: m.id, reply }, [
        reply.heard.buffer,
        ...(reply.rehear ?? []).map(({ sound }) => sound.buffer),
      ]),
    (error: unknown) =>
      send({ id: m.id, error: error instanceof Error ? error.message : String(error) }),
  );
});
