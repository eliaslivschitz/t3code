// oxlint-disable effecttsgo/global-timers -- the worker thread and its idle release live outside the Effect runtime, like cleanup/runtime.ts.
import * as NodeWorkerThreads from "node:worker_threads";

import type { ChainGraph } from "@t3tools/sound-studio/chain";

import {
  concat,
  hasTextSteps,
  MAX_KEPT,
  requiresVoice,
  shapeWithout,
  usesEngine,
  type StepsReply,
} from "@t3tools/sound-studio/steps";
import type { FromWorker, ToWorker } from "./worker.ts";
import { workerSource } from "./workerSource.ts";

type Request<T> = T extends { readonly id: number } ? Omit<T, "id" | "key"> : never;
/** Asks a model for the words of one rewriting step. */
export type Rewriter = (node: string, text: string) => Promise<string>;
type Text = Pick<StepsReply, "add" | "tentative">;

/**
 * One thread for the steps of every dictation, so a model loads once. It is started by the first
 * dictation and stopped once none has used it for `idleMs`.
 */
export function makeStepsRuntime(baseUrl: string) {
  let worker: NodeWorkerThreads.Worker | undefined;
  let users = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 0;
  const pending = new Map<number, PromiseWithResolvers<StepsReply>>();
  const rewriters = new Map<string, Rewriter>();
  const stop = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    const old = worker;
    worker = undefined;
    void old?.terminate();
  };
  const start = () => {
    const made = new NodeWorkerThreads.Worker(workerSource, {
      eval: typeof workerSource === "string",
      workerData: { baseUrl },
    });
    const rewrite = async ({ ask, key, node, text }: Extract<FromWorker, { ask: number }>) => {
      let answer: { readonly text: string } | { readonly error: string };
      try {
        answer = { text: await rewriters.get(key)!(node, text) };
      } catch (error) {
        answer = { error: error instanceof Error ? error.message : String(error) };
      }
      if (worker === made) post({ op: "rewritten", ask, ...answer });
    };
    made.on("message", (message: FromWorker) => {
      if ("ask" in message) return void rewrite(message);
      const request = pending.get(message.id);
      pending.delete(message.id);
      if ("reply" in message) request?.resolve(message.reply);
      else request?.reject(new Error(message.error));
    });
    made.on("error", (error) => worker === made && stop(error));
    made.on("exit", (code) => worker === made && stop(new Error(`steps worker exited (${code})`)));
    // After the listeners: subscribing to messages refs the worker again.
    made.unref();
    return made;
  };
  const post = (message: ToWorker) => {
    worker ??= start();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker thread has no origin.
    worker.postMessage(message);
  };

  /**
   * One dictation in the thread. An answer waits for the thread for `limitMs` at most, and what
   * was not ready comes with a later one: a single run of a heavy model can take many seconds.
   */
  const open = (
    graph: ChainGraph,
    left: ReadonlyArray<string>,
    paths: ReadonlyMap<string, string>,
    rewriter: Rewriter,
    tried: boolean,
    rehear?: { readonly around: number },
  ) => {
    const key = `d${nextId++}`;
    rewriters.set(key, rewriter);
    const began = shapeWithout(graph, left);
    const verified = requiresVoice(graph);
    let latest: StepsReply = {
      heard: new Float32Array(0),
      add: "",
      tentative: "",
      open: false,
      usesEngine: usesEngine(began),
      textSteps: hasTextSteps(began),
      held: "",
      keepFrom: 0,
      problems: [],
    };
    let ready: StepsReply[] = [];
    let heard: Float32Array[] = [];
    let waiting = 0;
    let settled: Promise<unknown> = Promise.resolve();
    let kept: Float32Array[] = [];
    let keptFrom = 0;
    let needed = 0;
    let head = 0;
    const forget = () => {
      const from = Math.max(needed, head - MAX_KEPT);
      while (kept.length && keptFrom + kept[0]!.length <= from) keptFrom += kept.shift()!.length;
    };
    let held = "";
    let dead = false;
    /** The thread is gone with what it held: the recognition hears that again without any step. */
    const direct = (text: Text, message?: string): StepsReply => {
      if (verified)
        return {
          ...latest,
          add: "",
          tentative: "",
          held: "",
          heard: new Float32Array(0),
          open: false,
          usesEngine: false,
          textSteps: false,
          keepFrom: head,
          problems: message === undefined ? [] : [{ id: "", type: "voiceprint", message }],
        };
      const all = concat(kept);
      const rest = all.slice(Math.max(0, needed - keptFrom));
      keptFrom += all.length;
      kept = [];
      const add = [held, text.add].filter(Boolean).join(" ");
      held = "";
      return {
        ...text,
        add,
        held,
        heard: rest,
        open: false,
        usesEngine: true,
        textSteps: false,
        keepFrom: keptFrom,
        problems: message === undefined ? [] : [{ id: "", type: "", message }],
      };
    };
    const ask = (request: Request<ToWorker>, text: Text) => {
      if (dead) return void ready.push(direct(text));
      const id = nextId++;
      const answer = Promise.withResolvers<StepsReply>();
      pending.set(id, answer);
      waiting += 1;
      const answered = answer.promise.then(
        (reply) => {
          waiting -= 1;
          needed = reply.keepFrom;
          ({ held } = reply);
          forget();
          ready.push(reply);
        },
        (error: Error) => {
          waiting -= 1;
          ready.push(direct(text, dead ? undefined : error.message));
          dead = true;
        },
      );
      settled = Promise.all([settled, answered]);
      post({ ...request, id, key });
    };
    const collect = async (limitMs: number | undefined) => {
      await (limitMs === undefined ? settled : within(settled, limitMs));
      const replies = ready;
      ready = [];
      heard.push(...replies.map((r) => r.heard));
      latest = {
        ...latest,
        ...replies.at(-1),
        heard: new Float32Array(0),
        add: replies.flatMap((r) => r.add || []).join(" "),
        unsaid: replies.some((r) => r.unsaid === true),
        rehear: [],
        problems: replies.flatMap((r) => r.problems),
        ...(tried && { activity: replies.flatMap((r) => r.activity ?? []) }),
      };
      return {
        ...latest,
        open: latest.open || waiting > 0,
        rehear: replies.flatMap((r) => r.rehear ?? []),
      };
    };
    post({ op: "open", key, graph, left, paths, tried, rehear });
    return {
      usesEngine: latest.usesEngine,
      sound: async (x: Float32Array, last: boolean, limitMs?: number) => {
        if (x.length) {
          if (!verified) kept.push(x);
          head += x.length;
          forget();
        }
        ask({ op: "sound", x, last }, { add: "", tentative: "" });
        const reply = await collect(limitMs);
        // Late sound can arrive while text is asked for; it is given here, where it is used.
        const all = concat(heard);
        heard = [];
        return { ...reply, heard: all };
      },
      said: (add: string, tentative: string, last: boolean, limitMs?: number) => {
        ask({ op: "said", add, tentative, last }, { add: add.trim(), tentative });
        return collect(limitMs);
      },
      hurry: () => {
        if (worker && !dead) post({ op: "hurry", key });
      },
      close: () => {
        rewriters.delete(key);
        if (worker) post({ op: "close", key });
      },
    };
  };
  return {
    open,
    retain: () => {
      users += 1;
      clearTimeout(timer);
    },
    release: (idleMs: number | null) => {
      users -= 1;
      if (users > 0 || idleMs === null) return;
      clearTimeout(timer);
      timer = setTimeout(() => users === 0 && stop(new Error("steps released")), idleMs);
      timer.unref();
    },
    dispose: () => stop(new Error("steps released")),
  };
}

async function within(work: Promise<unknown>, limitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  await Promise.race([work, late]);
  clearTimeout(timer);
}
