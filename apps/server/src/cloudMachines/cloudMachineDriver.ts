import { TextGenerationError } from "@t3tools/contracts/git";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";

/** What a cloud machine takes from the vendor's program on this computer. */
export interface CloudMachineProgram {
  readonly machine: string;
  readonly program: string;
  /** The first version checked with this machine. */
  readonly minimumVersion: string;
  /** The reasoning choice the machine follows, if it follows one. */
  readonly effortOption?: string;
}

/** The program's own status, less what stays on this computer: skills, commands and limits. */
export function cloudMachineSnapshot(
  { machine, program, minimumVersion, effortOption }: CloudMachineProgram,
  local: ServerProviderDraft,
  /** Why the program's sign-in cannot start this machine. */
  signInProblem: string | undefined,
): ServerProviderDraft {
  const { usageLimits: _shownOnProgram, supportedRuntimeModes: _localModes, ...status } = local;
  const tooOld =
    status.installed &&
    status.version !== null &&
    parseSemver(status.version) !== null &&
    compareSemverVersions(status.version, minimumVersion) < 0;
  const problem = tooOld
    ? `${machine} needs ${program} ${minimumVersion} or newer. This computer has ${status.version}.`
    : status.status === "ready"
      ? signInProblem
      : undefined;
  return {
    ...status,
    displayName: machine,
    showInteractionModeToggle: false,
    supportsTextGeneration: false,
    supportedRuntimeModes: ["full-access"],
    skills: [],
    slashCommands: [],
    models: status.models.map((model) => ({
      ...model,
      supportsTextGeneration: false,
      capabilities:
        model.capabilities === null
          ? null
          : {
              ...model.capabilities,
              optionDescriptors: (model.capabilities.optionDescriptors ?? []).filter(
                ({ id }) => id === effortOption,
              ),
            },
    })),
    ...(problem === undefined ? {} : { status: "error" as const, message: problem }),
  };
}

export function noTextGeneration(machine: string): ProviderTextGeneration {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: `${machine} does not provide application text generation.`,
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
}
