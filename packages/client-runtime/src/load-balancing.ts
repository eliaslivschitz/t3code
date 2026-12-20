import type {
  HostResourcesSnapshot,
  MagicComposerCandidateResult,
  ModelSelection,
} from "@t3tools/contracts";

const CANDIDATE_PROOF_FRESH_MS = 15_000;

/** Callers supply only connected machines hosting the project and selected provider. */
export function chooseLoadBalancedEnvironment(
  candidates: ReadonlyArray<{
    environmentId: string;
    resources: HostResourcesSnapshot | null;
    /** Client receipt time avoids comparing clocks on different machines. */
    receivedAt?: number;
    weight: number;
    /** The environment descriptor's `alwaysOn`. */
    alwaysOn?: boolean | undefined;
  }>,
  now: number,
): string | null {
  let selected: string | null = null;
  let bestScore = 0;
  // A machine that is often offline can leave in the middle of the work it is given.
  let selectedStays = false;
  for (const { environmentId, resources, receivedAt, weight, alwaysOn } of candidates) {
    const sampledAt = receivedAt ?? resources?.sampledAt ?? 0;
    if (
      !resources ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      now - sampledAt > 15_000 ||
      sampledAt > now + 5_000 ||
      resources.cpuUtilization === null ||
      resources.cpuUtilization >= 0.95 ||
      resources.totalMemoryBytes <= 0 ||
      resources.cpuCount <= 0
    ) {
      continue;
    }
    const memoryAvailable = resources.availableMemoryBytes / resources.totalMemoryBytes;
    if (memoryAvailable <= 0.05) continue;
    const score = weight * resources.cpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
    const stays = alwaysOn !== false;
    if (stays === selectedStays ? score > bestScore : stays) {
      selected = environmentId;
      bestScore = score;
      selectedStays = stays;
    }
  }
  return selected;
}

export interface VerifiedLoadBalanceCandidate {
  readonly proof: MagicComposerCandidateResult;
  /** Independent receipt times stop a new proof from making old host resources look fresh. */
  readonly proofReceivedAt: number;
  readonly resourceReceivedAt: number;
  readonly resources: HostResourcesSnapshot | null;
  readonly weight: number;
  readonly alwaysOn?: boolean | undefined;
  readonly authorized: boolean;
  readonly directlyConnected: boolean;
}

const sameSelection = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId &&
  left.model === right.model &&
  JSON.stringify([...(left.options ?? [])].sort((a, b) => a.id.localeCompare(b.id))) ===
    JSON.stringify([...(right.options ?? [])].sort((a, b) => a.id.localeCompare(b.id)));

const freshReceipt = (receivedAt: number, now: number) =>
  Number.isFinite(receivedAt) &&
  now - receivedAt <= CANDIDATE_PROOF_FRESH_MS &&
  receivedAt <= now + 5_000;

/** Uses local load weights only after fresh server proofs agree on the repo and exact model. */
export function chooseVerifiedLoadBalancedEnvironment(
  input: {
    readonly automatic: boolean;
    readonly enabled: boolean;
    readonly sourceAuthorized: boolean;
    readonly source: MagicComposerCandidateResult;
    readonly sourceProofReceivedAt: number;
    readonly candidates: ReadonlyArray<VerifiedLoadBalanceCandidate>;
  },
  now: number,
): string | null {
  const { source } = input;
  if (
    !input.automatic ||
    !input.enabled ||
    !input.sourceAuthorized ||
    !freshReceipt(input.sourceProofReceivedAt, now) ||
    source.repositoryKeyHash === undefined ||
    source.branch === undefined ||
    source.head === undefined ||
    source.quotaState === "unknown" ||
    (source.reason !== undefined && source.reason !== "quota_exhausted")
  ) {
    return null;
  }
  const candidates = input.candidates
    .filter(
      ({ proof, proofReceivedAt, resourceReceivedAt, authorized, directlyConnected }) =>
        proof.available &&
        proof.reason === undefined &&
        proof.quotaState === "available" &&
        freshReceipt(proofReceivedAt, now) &&
        freshReceipt(resourceReceivedAt, now) &&
        authorized &&
        directlyConnected &&
        proof.repositoryKeyHash === source.repositoryKeyHash &&
        proof.branch === source.branch &&
        proof.head === source.head &&
        sameSelection(proof.modelSelection, source.modelSelection),
    )
    .map(({ proof, resourceReceivedAt, ...candidate }) => ({
      ...candidate,
      receivedAt: resourceReceivedAt,
      environmentId: proof.environmentId,
    }));
  return chooseLoadBalancedEnvironment(candidates, now);
}

/** Confirms a user-selected destination without applying automatic resource scoring. */
export function isVerifiedManualLoadBalanceCandidate(input: {
  readonly source: MagicComposerCandidateResult;
  readonly sourceProofReceivedAt: number;
  readonly sourceAuthorized: boolean;
  readonly candidate: VerifiedLoadBalanceCandidate;
  readonly environmentId: string;
  readonly expectedProjectId?: string;
  readonly expectedModelSelection?: ModelSelection;
  readonly now: number;
}): boolean {
  const { source, candidate } = input;
  const proof = candidate.proof;
  return (
    input.sourceAuthorized &&
    freshReceipt(input.sourceProofReceivedAt, input.now) &&
    source.repositoryKeyHash !== undefined &&
    source.branch !== undefined &&
    source.head !== undefined &&
    source.quotaState !== "unknown" &&
    (source.reason === undefined || source.reason === "quota_exhausted") &&
    (input.expectedProjectId === undefined || source.projectId === input.expectedProjectId) &&
    (input.expectedModelSelection === undefined ||
      sameSelection(source.modelSelection, input.expectedModelSelection)) &&
    proof.environmentId === input.environmentId &&
    proof.available &&
    proof.reason === undefined &&
    proof.quotaState === "available" &&
    freshReceipt(candidate.proofReceivedAt, input.now) &&
    candidate.authorized &&
    candidate.directlyConnected &&
    proof.repositoryKeyHash === source.repositoryKeyHash &&
    proof.branch === source.branch &&
    proof.head === source.head &&
    sameSelection(proof.modelSelection, source.modelSelection) &&
    (input.expectedModelSelection === undefined ||
      sameSelection(proof.modelSelection, input.expectedModelSelection))
  );
}
