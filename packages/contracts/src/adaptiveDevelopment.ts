import * as Schema from "effect/Schema";
import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const AdaptiveDevelopmentAction = Schema.Literals(["plan", "execute", "reassess", "verify"]);
export type AdaptiveDevelopmentAction = typeof AdaptiveDevelopmentAction.Type;

export const AdaptiveDevelopmentStep = Schema.Struct({
  id: Id,
  title: TrimmedNonEmptyString,
  action: AdaptiveDevelopmentAction,
  next: Schema.NullOr(Id),
  revise: Schema.optionalKey(Id),
});
export type AdaptiveDevelopmentStep = typeof AdaptiveDevelopmentStep.Type;

export const AdaptiveDevelopmentPipeline = Schema.Struct({
  id: Id,
  version: PositiveInt,
  description: TrimmedNonEmptyString,
  entry: Id,
  steps: Schema.Array(AdaptiveDevelopmentStep).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
}).check(
  Schema.makeFilter(({ entry, steps }) => {
    const byId = new Map(steps.map((step) => [step.id, step]));
    if (byId.size !== steps.length) return "Step ids must be unique";
    const reachable = new Set([entry]);
    for (const id of reachable) {
      const step = byId.get(id);
      if (!step) return "Every route must point to an existing step";
      if (step.next !== null) reachable.add(step.next);
      if (step.revise !== undefined) reachable.add(step.revise);
    }
    if (reachable.size !== steps.length) return "Every step must be reachable from the entry";

    // Only an explicit revision can repeat work. Following normal outcomes must finish.
    const finished = new Set<string>();
    for (const step of steps) {
      const path = new Set<string>();
      let id: string | null = step.id;
      while (id !== null && !finished.has(id)) {
        if (path.has(id)) return "Use a revision route to repeat a step";
        path.add(id);
        id = byId.get(id)?.next ?? null;
      }
      for (const visited of path) finished.add(visited);
    }
    return true;
  }),
);
export type AdaptiveDevelopmentPipeline = typeof AdaptiveDevelopmentPipeline.Type;

export const ADAPTIVE_DEVELOPMENT_PUBLICATIONS = "development.published";
export const AdaptiveDevelopmentPublication = Schema.Struct({
  id: Id,
  versions: Schema.Array(AdaptiveDevelopmentPipeline).check(Schema.isMinLength(1)),
}).check(
  Schema.makeFilter(
    ({ id, versions }) =>
      versions.every(
        (pipeline, index) =>
          pipeline.id === id && pipeline.version > (versions[index - 1]?.version ?? 0),
      ) || "Published versions must belong to one pipeline and increase in order",
  ),
);
export type AdaptiveDevelopmentPublication = typeof AdaptiveDevelopmentPublication.Type;

const decodePipeline = Schema.decodeSync(AdaptiveDevelopmentPipeline);
const samePipeline = Schema.toEquivalence(AdaptiveDevelopmentPipeline);

/** Compare against the current saved version at write time. A stale draft must be rebased. */
export function reviseAdaptiveDevelopmentPipeline(
  current: AdaptiveDevelopmentPipeline,
  draft: AdaptiveDevelopmentPipeline,
): AdaptiveDevelopmentPipeline | undefined {
  if (current.id !== draft.id || current.version !== draft.version) return undefined;
  const validated = decodePipeline(draft);
  return samePipeline(current, validated)
    ? current
    : { ...validated, version: current.version + 1 };
}

export const DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE: AdaptiveDevelopmentPipeline = {
  id: "adaptive-development",
  version: 1,
  description: "Development with evolving requirements, evidence and a revisable plan",
  entry: "plan",
  steps: [
    { id: "plan", title: "Goal, corrections and next step", action: "plan", next: "work" },
    { id: "work", title: "Next step only", action: "execute", next: "review" },
    {
      id: "review",
      title: "Evidence against the goal",
      action: "reassess",
      next: "verify",
      revise: "plan",
    },
    {
      id: "verify",
      title: "Acceptance and remaining work",
      action: "verify",
      next: null,
      revise: "plan",
    },
  ],
};

// A resumed workflow reads this snapshot from its input/checkpoint, never the current catalog.
export const AdaptiveDevelopmentRun = Schema.Struct({
  pipeline: AdaptiveDevelopmentPipeline,
  selectedBy: Schema.Literals(["explicit", "description"]),
  stepId: Schema.NullOr(Id),
  visit: PositiveInt,
}).check(
  Schema.makeFilter(
    ({ pipeline, stepId }) =>
      stepId === null ||
      pipeline.steps.some((step) => step.id === stepId) ||
      "Unknown current step",
  ),
);
export type AdaptiveDevelopmentRun = typeof AdaptiveDevelopmentRun.Type;
const decodeRun = Schema.decodeSync(AdaptiveDevelopmentRun);

export function adaptiveDevelopmentSkill(pipeline: AdaptiveDevelopmentPipeline) {
  const { id, version, description, entry, steps } = pipeline;
  return { name: id, version, description, entry, steps };
}

export function startAdaptiveDevelopmentRun(
  catalog: ReadonlyArray<AdaptiveDevelopmentPipeline>,
  selection: {
    readonly explicit?: { readonly id: string; readonly version?: number };
    readonly matchesDescription?: (description: string) => boolean;
  },
): AdaptiveDevelopmentRun | undefined {
  const { explicit, matchesDescription } = selection;
  const latest = new Map<string, number>();
  for (const { id, version } of catalog) {
    latest.set(id, Math.max(latest.get(id) ?? 0, version));
  }
  let pipeline: AdaptiveDevelopmentPipeline | undefined;
  for (const candidate of catalog) {
    if (candidate.version !== (explicit?.version ?? latest.get(candidate.id))) continue;
    if (explicit ? candidate.id !== explicit.id : !matchesDescription?.(candidate.description))
      continue;
    if (pipeline) return undefined;
    pipeline = candidate;
  }
  if (!pipeline) return undefined;
  return decodeRun({
    pipeline,
    selectedBy: explicit ? "explicit" : "description",
    stepId: pipeline.entry,
    visit: 1,
  });
}

export function adaptiveDevelopmentWorkflowAction(run: AdaptiveDevelopmentRun) {
  const step = run.pipeline.steps.find(({ id }) => id === run.stepId);
  if (!step) return undefined;
  // The workflow engine replays a completed step by name. A revision is a new visit.
  return { name: `${run.visit}-${step.id}`, step };
}

export function advanceAdaptiveDevelopmentRun(
  run: AdaptiveDevelopmentRun,
  outcome: "next" | "revise",
): AdaptiveDevelopmentRun | undefined {
  const stepId = adaptiveDevelopmentWorkflowAction(run)?.step[outcome];
  if (stepId === undefined) return undefined;
  return { ...run, stepId, visit: run.visit + 1 };
}
