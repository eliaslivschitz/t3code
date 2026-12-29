import type { DecisionChoiceAnswer } from "@t3tools/contracts/decisionEngine";
import type { MagicComposerModelRecommendation } from "@t3tools/contracts/magicComposer";

export interface Candidate {
  readonly id: string;
  readonly instanceId: string;
  readonly model: string;
}

interface PendingBranch {
  readonly id: string;
  readonly state: "pending";
  readonly dependsOn: readonly string[];
  /** Already authorized by the caller, in fallback order. */
  readonly candidates: readonly Candidate[];
  readonly decision?: Pick<DecisionChoiceAnswer, "choice" | "confidence">;
  readonly composer?: MagicComposerModelRecommendation;
}

export type Branch =
  | PendingBranch
  | { readonly id: string; readonly state: "done" | "blocked" }
  | {
      readonly id: string;
      readonly state: "running" | "waiting" | "withdrawn" | "cancelling";
      readonly runId: string;
      readonly agentId: string;
    };

const selectAgent = (branch: PendingBranch, busy: ReadonlySet<string>, threshold: number) => {
  const { decision, composer } = branch;
  const available = branch.candidates.filter((agent) => !busy.has(agent.id));
  const reliable = (value: number) => threshold >= 0 && value >= threshold && value <= 1;
  const chosen =
    decision && reliable(decision.confidence)
      ? available.find((agent) => agent.id === decision.choice)
      : undefined;
  const recommended =
    composer && reliable(composer.probability)
      ? available.find(
          (agent) =>
            agent.instanceId === composer.modelSelection.instanceId &&
            agent.model === composer.modelSelection.model,
        )
      : undefined;
  return chosen ?? recommended ?? available[0];
};

/** One machine, one snapshot. Read and reserve under the same within(..., { limit: 1 }) lock. */
export const planBranches = (input: {
  readonly branches: readonly Branch[];
  readonly maxParallel: number;
  readonly heavyJob: boolean;
  readonly minConfidence: number;
  readonly otherAgents?: ReadonlySet<string>;
}) => {
  const states = new Map<string, Branch["state"]>();
  const busy = new Set(input.otherAgents);
  const runs = new Set<string>();
  const cancel: string[] = [];
  const start: Array<{ branchId: string; agentId: string }> = [];
  for (const branch of input.branches) {
    if (states.has(branch.id)) throw new Error(`Duplicate branch: ${branch.id}`);
    states.set(branch.id, branch.state);
    if ("runId" in branch) {
      // A waiting turn can resume without another scheduling decision. Cancellation also
      // keeps its reservation until the worker acknowledges it.
      if (runs.has(branch.runId)) throw new Error(`Duplicate run: ${branch.runId}`);
      if (busy.has(branch.agentId)) throw new Error(`Duplicate agent: ${branch.agentId}`);
      runs.add(branch.runId);
      busy.add(branch.agentId);
      if (branch.state === "withdrawn") cancel.push(branch.runId);
    }
  }
  if (input.heavyJob !== false || !Number.isSafeInteger(input.maxParallel))
    return { start, cancel };
  for (const branch of input.branches) {
    if (busy.size >= input.maxParallel) break;
    if (branch.state !== "pending") continue;
    if (!branch.dependsOn.every((id) => states.get(id) === "done")) continue;
    const agent = selectAgent(branch, busy, input.minConfidence);
    if (!agent) continue;
    busy.add(agent.id);
    start.push({ branchId: branch.id, agentId: agent.id });
  }
  return { start, cancel };
};
