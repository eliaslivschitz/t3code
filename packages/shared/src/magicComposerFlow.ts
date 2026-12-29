/**
 * The way of a message through Magic Composer, for the server that walks it and for the studio that
 * draws it. The studio page bundles this file, so it leads to no other code.
 */
import type {
  MagicComposerFlow,
  MagicComposerQuestion,
  MagicComposerSettings,
  MagicComposerStepRules,
  MagicComposerStepType,
} from "@t3tools/contracts/magicComposer";

/**
 * The split of a message into tasks. In measured messages every answer at least this sure was
 * right, and the unclear ones stayed below 0.55.
 */
export const MAGIC_COMPOSER_SPLIT: MagicComposerQuestion = {
  _tag: "split",
  id: "split",
  before: 0,
  rule: "",
  sure: 0.75,
  unsure: "confirm",
};
/** Unless the owner chose others, only the split. An agent that comes first splits by itself. */
export const magicComposerQuestions = ({
  pipeline,
  questions,
}: Pick<MagicComposerSettings, "pipeline" | "questions">): ReadonlyArray<MagicComposerQuestion> =>
  questions ?? (pipeline?.[0] === "agent" ? [] : [MAGIC_COMPOSER_SPLIT]);

/** What a step does where its owner has not said otherwise. */
export const MAGIC_COMPOSER_STEPS: MagicComposerStepRules = {
  context: { threads: 40, previews: true },
  memory: { wait: 1.2 },
  guide: { all: "", projects: "", models: "" },
  projects: { list: [] },
  models: { list: [], efforts: null },
  engine: { picks: "both", tell: "" },
  agent: { model: null, tell: "", splits: true },
  split: { rule: "", sure: MAGIC_COMPOSER_SPLIT.sure, unsure: MAGIC_COMPOSER_SPLIT.unsure },
  question: { ask: "", answers: [], sure: 0.8, unsure: "continue" },
  check: { what: "short", words: 5, text: "", kinds: [], project: "" },
  set: { effect: { _tag: "nothing" } },
  rewrite: { ask: "", model: null },
  linked: { onDependency: null },
  trackQuestion: { rule: "", minWords: 3 },
  gate: { always: false, sure: 0.85 },
};
const STEP_TYPES: ReadonlySet<string> = new Set(Object.keys(MAGIC_COMPOSER_STEPS));
export const isMagicComposerStepType = (type: string): type is MagicComposerStepType =>
  STEP_TYPES.has(type);

export type MagicComposerStep = MagicComposerFlow["nodes"][number];
type Wire = MagicComposerFlow["wires"][number];
/** Rules that a drawn `flow` stands in place of. Setting any of them without `flow` supersedes an inherited `flow`. */
export const MAGIC_COMPOSER_WAY_RULE_KEYS = [
  "instructions",
  "projectInstructions",
  "modelInstructions",
  "systemProjectIds",
  "modelRotation",
  "allowedEfforts",
  "useMemory",
  "pipeline",
  "questions",
  "agentModelSelection",
  "onNoDecision",
  "onDependency",
  "autoConfidence",
  "requireConfirmation",
  "skipShortFollowUpWords",
] as const;
/** The rules that also say which way a message goes. */
export type MagicComposerWayRules = Pick<
  MagicComposerSettings,
  (typeof MAGIC_COMPOSER_WAY_RULE_KEYS)[number]
>;

/** Follows the wires of a way. An output leads to one step; what informs a step can be many. */
export function magicComposerWay(flow: MagicComposerFlow) {
  const steps = new Map(flow.nodes.map((node) => [node.id, node]));
  return {
    step: (id: string) => steps.get(id),
    after: (id: string, out = "out") => {
      const wire = flow.wires.find((one) => one.from === id && one.out === out);
      return wire && steps.get(wire.to);
    },
    informing: (id: string) =>
      flow.wires.flatMap((wire) =>
        wire.to === id && wire.in === "know" ? (steps.get(wire.from) ?? []) : [],
      ),
  };
}

/** Whether messages of this kind go through it: a way that begins with nothing is as if off. */
export function isMagicComposerOn(
  settings: Pick<MagicComposerSettings, "enabled" | "newThreadEnabled" | "flow"> | undefined,
  kind: "existing" | "new",
): boolean {
  if (settings === undefined) return false;
  const { flow } = settings;
  const start = kind === "existing" ? "from-thread" : "from-draft";
  return (
    (kind === "existing" ? settings.enabled : settings.newThreadEnabled) &&
    (flow === undefined || magicComposerWay(flow).after(start) !== undefined)
  );
}

/**
 * Whether the rule to confirm every message holds. A drawn way says that on its gates, and where
 * none of them does, the rule was turned on by an app that knows no drawn ways.
 */
export const isAlwaysConfirmed = ({
  flow,
  requireConfirmation,
}: Pick<MagicComposerSettings, "flow" | "requireConfirmation">): boolean =>
  requireConfirmation === true && !hasGateThatAlwaysAsks(flow);
export const hasGateThatAlwaysAsks = (flow: MagicComposerFlow | undefined): boolean =>
  flow?.nodes.some(({ type, params }) => type === "gate" && params["always"] === true) === true;

const step = <Type extends MagicComposerStepType>(
  type: Type,
  params: Partial<MagicComposerStepRules[Type]>,
  id: string = type,
): MagicComposerStep => ({ id, type, params: params as MagicComposerStep["params"] });

const askingStep = (question: MagicComposerQuestion): MagicComposerStep => {
  const { id, sure, unsure } = question;
  return question._tag === "split"
    ? step("split", { rule: question.rule, sure, unsure }, id)
    : step("question", { ask: question.ask, answers: question.answers, sure, unsure }, id);
};

/** The way that was drawn, or else the one that the rules make. */
export function magicComposerFlow(
  rules: MagicComposerWayRules & Pick<MagicComposerSettings, "flow">,
): MagicComposerFlow {
  if (rules.flow !== undefined) return rules.flow;
  const stages = rules.pipeline ?? ["engine"];
  const questions = magicComposerQuestions(rules);
  const asked = (place: number) =>
    questions
      .filter((question) => Math.min(question.before ?? stages.length, stages.length) === place)
      .map(askingStep);
  const informing = [
    ...(rules.useMemory === false ? [] : [step("memory", {})]),
    step("guide", {
      all: rules.instructions,
      projects: rules.projectInstructions,
      models: rules.modelInstructions,
    }),
    step("projects", { list: rules.systemProjectIds }),
    step("models", { list: rules.modelRotation, efforts: rules.allowedEfforts }),
  ];
  const deciding = stages.map((stage, place) =>
    stage === "engine"
      ? step("engine", {}, `stage-${place}`)
      : step("agent", { model: rules.agentModelSelection ?? null }, `stage-${place}`),
  );
  const way = [
    step("context", {}),
    ...deciding.flatMap((stage, place) => [...asked(place), stage]),
    // A split only helps a step that decides about the tasks.
    ...asked(stages.length).filter(({ type }) => type !== "split"),
    step("linked", { onDependency: rules.onDependency ?? null }),
    step("gate", { always: rules.requireConfirmation === true, sure: rules.autoConfidence }),
  ];
  // Who has to confirm every message also confirms one that nothing decided about.
  const undecided =
    rules.onNoDecision === undefined
      ? undefined
      : rules.onNoDecision === "continue" && rules.requireConfirmation !== true
        ? "straight"
        : "stay";
  const skipShort =
    rules.skipShortFollowUpWords !== undefined && rules.skipShortFollowUpWords > 0
      ? step("check", { what: "short", words: rules.skipShortFollowUpWords })
      : undefined;
  const fixed = (id: string): MagicComposerStep => ({ id, type: id, params: {} });
  const extraEnds = [
    ...(skipShort !== undefined || undecided === "straight" ? [fixed("straight")] : []),
    ...(undecided === "stay" ? [fixed("stay")] : []),
  ];
  return {
    nodes: [
      fixed("from-thread"),
      fixed("from-draft"),
      ...informing,
      ...(skipShort === undefined ? [] : [skipShort]),
      ...way,
      fixed("send"),
      ...extraEnds,
    ],
    wires: [
      ...(skipShort === undefined
        ? [{ from: "from-thread", out: "out", to: "context", in: "in" }]
        : [
            { from: "from-thread", out: "out", to: skipShort.id, in: "in" },
            { from: skipShort.id, out: "yes", to: "straight", in: "in" },
            { from: skipShort.id, out: "no", to: "context", in: "in" },
          ]),
      { from: "from-draft", out: "out", to: "context", in: "in" },
      ...informing.map(({ id }): Wire => ({ from: id, out: "know", to: "context", in: "know" })),
      ...way.map(({ id }, place): Wire => ({
        from: id,
        out: "out",
        to: way[place + 1]?.id ?? "send",
        in: "in",
      })),
      ...(undecided === undefined
        ? []
        : deciding.map(({ id }): Wire => ({ from: id, out: "failed", to: undecided, in: "in" }))),
    ],
  };
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.entries(value)
          .filter(([, entry]) => entry !== undefined)
          .sort(([left], [right]) => (left < right ? -1 : 1))
          .map(([key, entry]) => [key, sorted(entry)])
      : value;
/** The same text for two ways that do the same, wherever their cards lie and whatever they are called. */
const wayText = (flow: MagicComposerFlow, names: ReadonlyMap<string, string> = new Map()) => {
  const name = (id: string) => names.get(id) ?? id;
  return JSON.stringify([
    flow.nodes
      .map(({ id, type, params }) =>
        JSON.stringify([
          name(id),
          type,
          sorted(
            isMagicComposerStepType(type) ? { ...MAGIC_COMPOSER_STEPS[type], ...params } : params,
          ),
        ]),
      )
      .sort(),
    flow.wires.map((wire) => [name(wire.from), wire.out, name(wire.to), wire.in].join("\n")).sort(),
  ]);
};

/** `MAGIC_COMPOSER_MAX_QUESTIONS`, which would bring the contracts along. */
const MOST_QUESTIONS = 12;
/**
 * The rules that make this very way, so the settings pages can go on changing it; `undefined` when
 * it says something that they cannot. `names` has what each step is called in the way they make.
 */
export function magicComposerRules(
  flow: MagicComposerFlow,
):
  | { readonly rules: MagicComposerWayRules; readonly names: ReadonlyMap<string, string> }
  | undefined {
  const way = magicComposerWay(flow);
  const names = new Map<string, string>();
  const read = <Type extends MagicComposerStepType>(
    found: MagicComposerStep | undefined,
    type: Type,
  ): MagicComposerStepRules[Type] => {
    if (found?.type === type) names.set(found.id, type);
    return {
      ...MAGIC_COMPOSER_STEPS[type],
      ...(found?.type === type ? (found.params as Partial<MagicComposerStepRules[Type]>) : {}),
    };
  };
  const firstThread = way.after("from-thread");
  let skipShortFollowUpWords: number | undefined;
  let context = firstThread;
  if (firstThread?.type === "check") {
    const check = read(firstThread, "check");
    if (
      check.what !== "short" ||
      check.words < 1 ||
      check.words > 30 ||
      way.after(firstThread.id, "yes")?.type !== "straight"
    ) {
      return undefined;
    }
    skipShortFollowUpWords = check.words;
    context = way.after(firstThread.id, "no");
  }
  if (context?.type !== "context") return undefined;
  read(context, "context");
  const informing = way.informing(context.id);
  const known = <Type extends MagicComposerStepType>(type: Type) =>
    read(
      informing.find((one) => one.type === type),
      type,
    );
  const guide = known("guide");
  const models = known("models");
  const memory = informing.some(({ type }) => type === "memory");
  known("memory");
  const pipeline: ("engine" | "agent")[] = [];
  const questions: MagicComposerQuestion[] = [];
  const agents: MagicComposerStepRules["agent"][] = [];
  let linked = MAGIC_COMPOSER_STEPS.linked;
  let gate = MAGIC_COMPOSER_STEPS.gate;
  const passed = new Set([context.id]);
  let undecided: string | undefined;
  let at = way.after(context.id);
  while (at !== undefined && at.type !== "send") {
    if (passed.has(at.id)) return undefined;
    passed.add(at.id);
    if (at.type === "engine" || at.type === "agent") {
      if (at.type === "agent") agents.push(read(at, "agent"));
      names.set(at.id, `stage-${pipeline.length}`);
      pipeline.push(at.type);
      undecided = way.after(at.id, "failed")?.type;
    } else if (at.type === "split" || at.type === "question") {
      const { id } = at;
      const before = pipeline.length;
      if (at.type === "split") {
        questions.push({ _tag: "split", id, before, ...read(at, "split") });
      } else {
        const asks = read(at, "question");
        if (asks.ask.trim() === "" || asks.answers.length < 2) return undefined;
        questions.push({ _tag: "choice", id, before, ...asks });
      }
      names.delete(id);
    } else if (at.type === "linked") {
      linked = read(at, "linked");
    } else if (at.type === "gate") {
      gate = read(at, "gate");
    } else {
      return undefined;
    }
    at = way.after(at.id);
  }
  if (
    at === undefined ||
    pipeline.length === 0 ||
    questions.length > MOST_QUESTIONS ||
    models.efforts === null
  ) {
    return undefined;
  }
  const rules: MagicComposerWayRules = {
    instructions: guide.all,
    projectInstructions: guide.projects,
    modelInstructions: guide.models,
    systemProjectIds: known("projects").list,
    modelRotation: models.list,
    allowedEfforts: models.efforts,
    useMemory: memory,
    pipeline,
    questions: questions.map((question) =>
      question.before === pipeline.length ? { ...question, before: null } : question,
    ),
    agentModelSelection: agents[0]?.model ?? null,
    autoConfidence: gate.sure,
    requireConfirmation: gate.always,
    ...(skipShortFollowUpWords === undefined ? {} : { skipShortFollowUpWords }),
    ...(linked.onDependency === null ? {} : { onDependency: linked.onDependency }),
    ...(undecided === "stay"
      ? { onNoDecision: "hold" as const }
      : undecided === "straight"
        ? { onNoDecision: "continue" as const }
        : {}),
  };
  return wayText(magicComposerFlow(rules)) === wayText(flow, names) ? { rules, names } : undefined;
}
