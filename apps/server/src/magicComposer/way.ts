import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerAnswerEffect,
  type MagicComposerFlow,
  type MagicComposerSettings,
  MagicComposerStepParams,
  type MagicComposerStepRules,
  type MagicComposerStepType,
} from "@t3tools/contracts/magicComposer";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { namesMagicComposerProject } from "@t3tools/shared/magicComposer";
import {
  isMagicComposerStepType,
  MAGIC_COMPOSER_STEPS,
  magicComposerFlow,
  type MagicComposerStep,
  magicComposerWay,
} from "@t3tools/shared/magicComposerFlow";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const STARTS = { existing: "from-thread", new: "from-draft" } as const;
const ENDS = ["send", "straight", "stay"] as const;
type End = (typeof ENDS)[number];

type StepOf<Type extends MagicComposerStepType> = {
  readonly id: string;
  readonly type: Type;
  readonly params: MagicComposerStepRules[Type];
};
type Read = { readonly [Type in MagicComposerStepType]: StepOf<Type> };
export type DecidingStep = Read["engine" | "agent"];
export type AskingStep = Read["split" | "question"];
/** A step that a message can be in. */
export type WalkedStep =
  | Exclude<Read[MagicComposerStepType], Read["memory" | "guide" | "projects" | "models"]>
  | { readonly id: string; readonly type: End };

const WALKED = [
  "context",
  "engine",
  "agent",
  "split",
  "question",
  "check",
  "set",
  "rewrite",
  "linked",
  "trackQuestion",
  "gate",
] as const satisfies ReadonlyArray<MagicComposerStepType>;
const INFORMING = [
  "memory",
  "guide",
  "projects",
  "models",
] as const satisfies ReadonlyArray<MagicComposerStepType>;
/** The types of step that this server runs. Clients mark every other one as not running here. */
export const MAGIC_COMPOSER_STEP_TYPES: ReadonlyArray<string> = [
  ...Object.values(STARTS),
  ...INFORMING,
  ...WALKED,
  ...ENDS,
];

const readParams = {
  context: Schema.decodeUnknownOption(MagicComposerStepParams.context),
  memory: Schema.decodeUnknownOption(MagicComposerStepParams.memory),
  guide: Schema.decodeUnknownOption(MagicComposerStepParams.guide),
  projects: Schema.decodeUnknownOption(MagicComposerStepParams.projects),
  models: Schema.decodeUnknownOption(MagicComposerStepParams.models),
  engine: Schema.decodeUnknownOption(MagicComposerStepParams.engine),
  agent: Schema.decodeUnknownOption(MagicComposerStepParams.agent),
  split: Schema.decodeUnknownOption(MagicComposerStepParams.split),
  question: Schema.decodeUnknownOption(MagicComposerStepParams.question),
  check: Schema.decodeUnknownOption(MagicComposerStepParams.check),
  set: Schema.decodeUnknownOption(MagicComposerStepParams.set),
  rewrite: Schema.decodeUnknownOption(MagicComposerStepParams.rewrite),
  linked: Schema.decodeUnknownOption(MagicComposerStepParams.linked),
  trackQuestion: Schema.decodeUnknownOption(MagicComposerStepParams.trackQuestion),
  gate: Schema.decodeUnknownOption(MagicComposerStepParams.gate),
};

const isOneOf = <const Type extends string>(types: ReadonlyArray<Type>, type: string) =>
  types.includes(type as Type);

/** What the step remembers, or nothing when this server cannot run it. */
function readStep({ id, type, params }: MagicComposerStep) {
  if (isOneOf(ENDS, type)) return { id, type: type as End };
  if (!isMagicComposerStepType(type)) return undefined;
  const read: Option.Option<object> = readParams[type](params);
  return Option.isNone(read)
    ? undefined
    : ({ id, type, params: { ...MAGIC_COMPOSER_STEPS[type], ...read.value } } as Read[typeof type]);
}

/** What the steps after a `context` know. Absent is not known, and an empty list says something. */
export interface Knowledge {
  readonly threads: number;
  readonly previews: boolean;
  /** Seconds to wait for memory. */
  readonly memory?: number;
  readonly guide?: MagicComposerStepRules["guide"];
  readonly projects?: ReadonlyArray<string>;
  readonly models?: MagicComposerStepRules["models"];
}
/** Before any `context`: the message, and the chat or draft it is written in. */
export const NOTHING_KNOWN: Knowledge = { threads: 0, previews: true };

export const effortsOf = (models: Knowledge["models"]): ReadonlyArray<string> =>
  models?.efforts ?? DEFAULT_MAGIC_COMPOSER_SETTINGS.allowedEfforts;

/** Follows the steps of a way that this server can run, and passes over the others along `out`. */
export function readMagicComposerWay(
  flow: MagicComposerFlow,
  /** The id that a project of the rules has on this machine. */
  idHere: (name: string) => string = (name) => name,
) {
  const drawn = magicComposerWay(flow);
  const effectHere = (effect: MagicComposerAnswerEffect): MagicComposerAnswerEffect =>
    effect._tag === "project" ? { ...effect, project: idHere(effect.project) } : effect;
  const steps = new Map<string, WalkedStep | Read["memory" | "guide" | "projects" | "models"]>();
  const passedOver: string[] = [];
  for (const node of flow.nodes) {
    const step = readStep(node);
    if (step === undefined) {
      if (!isOneOf(Object.values(STARTS), node.type)) passedOver.push(`${node.id} (${node.type})`);
    } else if (step.type === "question") {
      const answers = step.params.answers.map((answer) => ({
        ...answer,
        effect: effectHere(answer.effect),
      }));
      steps.set(node.id, { ...step, params: { ...step.params, answers } });
    } else if (step.type === "set") {
      steps.set(node.id, { ...step, params: { effect: effectHere(step.params.effect) } });
    } else if (step.type === "check") {
      const { project } = step.params;
      steps.set(node.id, {
        ...step,
        params: { ...step.params, project: project === "" ? "" : idHere(project) },
      });
    } else {
      steps.set(node.id, step);
    }
  }
  const walked = (id: string): WalkedStep | undefined => {
    const step = steps.get(id);
    return step === undefined || isOneOf(INFORMING, step.type) ? undefined : (step as WalkedStep);
  };
  const after = (id: string, out = "out"): WalkedStep | undefined => {
    const passed = new Set([id]);
    let next = drawn.after(id, out);
    while (next !== undefined && !passed.has(next.id)) {
      const step = walked(next.id);
      if (step !== undefined) return step;
      passed.add(next.id);
      next = drawn.after(next.id);
    }
    return undefined;
  };
  /** The deciding steps that can still come after this one, in the order of the way. */
  const decidingAfter = (
    id: string,
    taken: ReadonlySet<string> = new Set(),
  ): ReadonlyArray<DecidingStep> => {
    const found: DecidingStep[] = [];
    const seen = new Set([...taken, id]);
    const visit = (from: string) => {
      const outs = new Set(
        flow.wires.flatMap((wire) => (wire.from === from && wire.out !== "know" ? wire.out : [])),
      );
      for (const out of [...outs].toSorted((a, b) => Number(b === "out") - Number(a === "out"))) {
        const next = after(from, out);
        if (next === undefined || seen.has(next.id)) continue;
        seen.add(next.id);
        if (next.type === "engine" || next.type === "agent") found.push(next);
        visit(next.id);
      }
    };
    visit(id);
    return found;
  };
  const all = [...steps.values()];
  return {
    /** For the log: what this server cannot run. */
    passedOver,
    start: (kind: "existing" | "new") => {
      const id = STARTS[kind];
      // The first wire can lead to a step that is passed over, and then nowhere.
      return drawn.after(id) === undefined ? undefined : { id, first: after(id) };
    },
    after,
    isWired: (id: string, out: string) => drawn.after(id, out) !== undefined,
    decidingAfter,
    /** The projects that its steps name. */
    projects: all.flatMap((step) => {
      const effects =
        step.type === "question"
          ? step.params.answers.map(({ effect }) => effect)
          : step.type === "set"
            ? [step.params.effect]
            : [];
      return [
        ...effects.flatMap((effect) => (effect._tag === "project" ? effect.project : [])),
        ...(step.type === "check" && step.params.project !== "" ? [step.params.project] : []),
      ].map((project) => ProjectId.make(project));
    }),
    knownFrom: (context: Read["context"]): Knowledge => {
      const informing = drawn.informing(context.id).map(({ id }) => steps.get(id));
      const known = <Type extends (typeof INFORMING)[number]>(type: Type) =>
        informing.find((step) => step?.type === type) as Read[Type] | undefined;
      const memory = known("memory");
      const guide = known("guide");
      const projects = known("projects");
      const models = known("models");
      return {
        ...context.params,
        ...(memory === undefined ? {} : { memory: memory.params.wait }),
        ...(guide === undefined ? {} : { guide: guide.params }),
        ...(projects === undefined ? {} : { projects: projects.params.list }),
        ...(models === undefined ? {} : { models: models.params }),
      };
    },
    /** What each `context` tells the steps after it. */
    contexts: all.flatMap((step) => (step.type === "context" ? step : [])),
  };
}

export const projectIdHere =
  (projects: ReadonlyArray<OrchestrationProjectShell>) =>
  (name: string): string =>
    projects.find(
      (project) => project.archivedAt == null && namesMagicComposerProject([name], project),
    )?.id ?? name;

/** The efforts that a message may start a model with, on any part of its way. */
export function allowedEffortsOf(settings: MagicComposerSettings): ReadonlyArray<string> {
  if (settings.flow === undefined) return settings.allowedEfforts;
  const way = readMagicComposerWay(settings.flow);
  const known = way.contexts.map((context) => way.knownFrom(context).models);
  return [...new Set((known.length > 0 ? known : [undefined]).flatMap(effortsOf))];
}

/** The deciding steps that a message can come to. Older clients count on at least one. */
export function pipelineOf(
  settings: MagicComposerSettings,
  kind: "existing" | "new",
): ReadonlyArray<"engine" | "agent"> {
  const way = readMagicComposerWay(magicComposerFlow(settings));
  const deciding = way.decidingAfter(STARTS[kind]).map(({ type }) => type);
  return deciding.length > 0 ? deciding : ["engine"];
}
