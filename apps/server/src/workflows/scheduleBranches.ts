import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  DecisionEngineName,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import type { MagicComposerComposeResult } from "@t3tools/contracts/magicComposer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { planBranches, type Branch, type Candidate } from "./planBranches.ts";
import { cancel, Runs } from "./stepServices.ts";
import { RunContext, step, within, type WorkflowDefinition } from "./workflow.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";

// Durable workflow inputs need only the selection, never the routing targets or decision traces.
const confidence = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
export const ComposerAdvice = Schema.Struct({
  status: Schema.Literal("consulted"),
  disposition: Schema.optionalKey(Schema.Literal("send")),
  tasks: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      status: Schema.Literal("proposed"),
      confidence,
      modelSelection: Schema.Struct({
        instanceId: ProviderInstanceId,
        model: TrimmedNonEmptyString,
      }),
    }),
  ),
});
export const DecisionAdvice = Schema.Struct({
  engine: DecisionEngineName,
  answers: Schema.Record(
    TrimmedNonEmptyString,
    Schema.Struct({
      type: Schema.Literal("choice"),
      choice: TrimmedNonEmptyString,
      confidence,
    }),
  ),
});

export const BranchAssignment = Schema.Struct({
  project: Schema.String,
  branchId: Schema.String,
  brief: Schema.String,
  agentId: Schema.String,
  model: Schema.Struct({ instanceId: Schema.String, model: Schema.String }),
});

const Allocation = Schema.Struct({
  branchId: Schema.String,
  agentId: Schema.String,
  runId: Schema.String,
});
const Round = Schema.Struct({
  started: Schema.Array(Allocation),
  active: Schema.Array(Allocation),
  completed: Schema.Array(Schema.String),
  cancelled: Schema.Array(Schema.String),
  heavyJob: Schema.Boolean,
});

interface Schedule {
  readonly project: string;
  /** Stable across coordinators and revisions. Changed work gets a fresh branch id. */
  readonly scope: string;
  readonly worker: WorkflowDefinition<typeof BranchAssignment.Type>;
  readonly maxParallel: number;
  /** Link the children to this run for durable waits and cancellation. Requires a run-local scope. */
  readonly join?: boolean;
  readonly branches: readonly {
    readonly id: string;
    readonly brief: string;
    readonly dependsOn: readonly string[];
    readonly candidates: readonly Candidate[];
  }[];
  readonly withdraw?: readonly string[];
  readonly composer?: MagicComposerComposeResult | typeof ComposerAdvice.Type;
  readonly decision?: DecisionEngineDecideResult | typeof DecisionAdvice.Type;
}

/** Read state and start the selected workers in one short pool turn. Never wait for a worker here. */
export const scheduleBranches = Effect.fn("workflow.scheduleBranches")(function* (
  name: string,
  input: Schedule,
) {
  const { store, runId: parentId } = yield* RunContext;
  const { branchResources } = yield* WorkflowAgents;
  if (!branchResources) return yield* Effect.die(new Error("Branch scheduling is unavailable."));
  return yield* within(
    "@branch/schedule",
    { limit: 1 },
    step(
      name,
      { returns: Round },
      Effect.gen(function* () {
        const resources = yield* branchResources(input.project);
        const prefix = `@branch/${encodeURIComponent(resources.projectId)}/${encodeURIComponent(input.scope)}/`;
        const rows = yield* store.branchRuns(prefix);
        const otherAgents = new Set<string>();
        const active: Array<typeof Allocation.Type> = [];
        const completed: string[] = [];
        const branches: Branch[] = [];
        const known = new Set<string>();
        for (const row of rows) {
          const ours = row.idempotency_key.startsWith(prefix);
          if (ours && row.workflow !== input.worker.name) {
            return yield* Effect.fail("This branch scope already belongs to a different workflow.");
          }
          const id = ours ? decodeURIComponent(row.idempotency_key.slice(prefix.length)) : "";
          if (ours) known.add(id);
          if (row.status === "completed") {
            completed.push(id);
            branches.push({ id, state: "done" });
          } else if (
            row.status === "cancelled" ||
            row.status === "skipped" ||
            row.status === "stopped"
          ) {
            branches.push({ id, state: "blocked" });
          } else {
            const agentId = row.agent_id;
            if (!agentId) return yield* Effect.fail("A scheduled worker is missing its agent id.");
            if (!ours) {
              otherAgents.add(agentId);
              continue;
            }
            const runId = row.run_id;
            const withdrawn = input.withdraw?.includes(runId);
            if (!withdrawn) active.push({ branchId: id, agentId, runId });
            branches.push({
              id,
              runId,
              agentId,
              state: withdrawn ? "withdrawn" : row.status === "running" ? "running" : "waiting",
            });
          }
        }

        const advice = input.composer;
        // A delivered or uncertain request must never be dispatched a second time as a fallback.
        if (
          advice &&
          (advice.status !== "consulted" ||
            advice.disposition === "hold" ||
            advice.disposition === "review")
        ) {
          return yield* Effect.fail(
            "Only a Magic Composer consultation may advise branch scheduling.",
          );
        }
        const tasks = resources.composerEnabled ? (advice?.tasks ?? []) : [];
        const pending = new Map<string, Schedule["branches"][number]>();
        for (const branch of input.branches) {
          if (known.has(branch.id)) continue;
          const candidates = branch.candidates.filter(resources.available);
          const answer =
            input.decision?.engine === resources.decisionEngine
              ? input.decision?.answers[branch.id]
              : undefined;
          const task = tasks.find((item) => item.id === branch.id && item.status === "proposed");
          pending.set(branch.id, { ...branch, candidates });
          branches.push({
            id: branch.id,
            state: "pending",
            dependsOn: branch.dependsOn,
            candidates,
            ...(answer?.type === "choice" ? { decision: answer } : {}),
            ...(task?.modelSelection && task.confidence !== undefined
              ? { composer: { modelSelection: task.modelSelection, probability: task.confidence } }
              : {}),
          });
        }
        const { heavyJob, minConfidence } = resources;
        const plan = planBranches({
          branches,
          otherAgents,
          heavyJob,
          minConfidence,
          maxParallel: input.maxParallel,
        });
        for (const runId of plan.cancel) yield* cancel(runId, "Branch withdrawn");
        const started: Array<typeof Allocation.Type> = [];
        for (const { branchId, agentId } of plan.start) {
          const branch = pending.get(branchId)!;
          const { instanceId, model } = branch.candidates.find((agent) => agent.id === agentId)!;
          const assignment: typeof BranchAssignment.Type = {
            branchId,
            agentId,
            project: resources.projectId,
            brief: branch.brief,
            model: { instanceId, model },
          };
          const { runId } = yield* (yield* Runs).start(input.worker.name, assignment, {
            idempotencyKey: prefix + encodeURIComponent(branchId),
            version: input.worker.version,
            ...(input.join ? { parent: { runId: parentId, wait: branchWait(branchId) } } : {}),
          });
          started.push({ branchId, agentId, runId });
        }
        return { started, active, completed, cancelled: plan.cancel, heavyJob };
      }),
    ),
  );
});

export const branchWait = (id: string) => `branch/${id}`;
