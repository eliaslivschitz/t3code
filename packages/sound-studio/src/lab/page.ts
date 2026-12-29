/// <reference lib="webworker" />
import { FILES, MODELS } from "../models.ts";
import { drop, pull, rest, runHere, session } from "../ort.ts";
import { runLab, sourceOf } from "./run.ts";
import type { Case, Combo, Heard, LabHost, Source } from "./types.ts";

export interface LabAsk {
  readonly cases: readonly Case[];
  readonly combos: readonly Combo[];
  readonly code: string;
  readonly done: readonly string[];
}
export type LabPart =
  | { readonly key: string; readonly heard: Heard }
  | { readonly sources: ReadonlyMap<string, Source> };

const opened = new Set<string>();
/** The page's own processor and never the phone's runner, so a dictation is not disturbed there. */
const host: LabHost = {
  now: () => performance.now(),
  async load(model) {
    if (opened.has(model)) return 0;
    const { cpu, label } = MODELS[model]!;
    // What has to come from the internet first is not a part of opening it.
    await pull(cpu, label);
    const began = performance.now();
    await session(model, "cpu");
    opened.add(model);
    return performance.now() - began;
  },
  async run(node, model, feeds, options) {
    await rest();
    return runHere(node, model, "cpu", feeds, options);
  },
  bytes: (file) => pull(FILES[file]!, "מילון"),
  drop,
};
/** Whoever wants it to stop ends the worker; what came until then is not run again. */
export async function labHere(
  { cases, combos, code, done }: LabAsk,
  tell: (part: LabPart) => void,
) {
  // First, because nothing can be judged without it, and it takes only a moment.
  const sources = new Map<string, Source>();
  for (const one of cases) sources.set(one.id, await sourceOf(one, host));
  await runLab({
    cases,
    combos,
    code,
    host,
    done: new Set(done),
    keep: (key, heard) => tell({ key, heard }),
    signal: new AbortController().signal,
  });
  tell({ sources });
}
