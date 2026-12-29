import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type {
  MagicComposerCandidateInput,
  MagicComposerCandidateResult,
} from "@t3tools/contracts/magicComposer";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { resolveEffectiveMagicComposerForScope } from "@t3tools/shared/magicComposer";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { isExecSelectionAvailable } from "./routing.ts";
import { allowedEffortsOf } from "./way.ts";

const USAGE_LIMITS_FRESH_MS = 5 * 60_000;

const quotaStateFor = (
  provider: ServerProvider | undefined,
  model: string,
  now: number,
): MagicComposerCandidateResult["quotaState"] => {
  const usage = provider?.usageLimits;
  const checkedAt = usage === undefined ? NaN : Date.parse(usage.checkedAt);
  if (
    usage === undefined ||
    usage.needsUsageAccess === true ||
    usage.unavailable !== undefined ||
    !Number.isFinite(checkedAt) ||
    checkedAt > now ||
    now - checkedAt > USAGE_LIMITS_FRESH_MS
  ) {
    return "unknown";
  }
  if (usage.zeroSpendCap === true) return "exhausted";

  const modelIds = new Set([
    model,
    provider?.models.find((entry) => entry.aliases?.includes(model))?.slug,
  ]);
  const providerId = model.split("/")[0] ?? "";
  const hasCurrentWindow = usage.windows.some((window) => {
    const resetAt = window.resetsAt === undefined ? undefined : Date.parse(window.resetsAt);
    return (
      (window.modelIds === undefined || window.modelIds.some((id) => modelIds.has(id))) &&
      (window.providerIds === undefined || window.providerIds.includes(providerId)) &&
      (resetAt === undefined || (Number.isFinite(resetAt) && resetAt > now))
    );
  });
  if (!hasCurrentWindow) return "unknown";
  return exhaustedUsageWindow(provider, now, model) === undefined ? "available" : "exhausted";
};

const fingerprint = (
  input: MagicComposerCandidateInput,
  callerKey: string,
  environmentId: string,
  repositoryKeyHash: string | undefined,
  branch: string | undefined,
  upstreamRef: string | undefined,
  head: string | undefined,
  clean: boolean,
  quotaState: MagicComposerCandidateResult["quotaState"],
  available: boolean,
) =>
  hashTelemetryId(
    JSON.stringify({
      projectId: input.projectId,
      callerKey,
      environmentId,
      repositoryKeyHash,
      branch,
      upstreamRef,
      head,
      clean,
      explicitEffort: input.explicitEffort === true,
      modelSelection: input.modelSelection,
      quotaState,
      available,
    }),
  );

export const makeCandidates = Effect.fn("MagicComposerCandidates.makeCandidates")(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* serverEnvironment.getEnvironmentId;

  const candidate = Effect.fn("MagicComposerCandidates.candidate")(function* (
    input: MagicComposerCandidateInput,
    callerKey: string,
  ) {
    const checkedAt = yield* Clock.currentTimeMillis;
    const shellResult = yield* Effect.result(projects.getShell(input.projectId));
    const shell =
      shellResult._tag === "Success" ? Option.getOrUndefined(shellResult.success) : undefined;
    let repositoryKeyHash: string | undefined;
    let branch: string | undefined;
    let upstreamRef: string | undefined;
    let head: string | undefined;
    let clean = false;
    let reason: MagicComposerCandidateResult["reason"] = "project_missing";

    if (shell !== undefined) {
      reason = "repository_unavailable";
      const identityResult = yield* Effect.result(
        identities.resolve(shell.workspaceRoot, { refresh: true }),
      );
      if (identityResult._tag === "Success" && identityResult.success !== null) {
        repositoryKeyHash = hashTelemetryId(repositoryGroupingKeyOf(identityResult.success));
        const statusResult = yield* Effect.result(git.statusDetailsLocal(shell.workspaceRoot));
        if (statusResult._tag === "Success" && statusResult.success.isRepo) {
          const status = statusResult.success;
          branch = status.branch ?? undefined;
          upstreamRef = status.upstreamRef ?? undefined;
          clean = !status.hasWorkingTreeChanges;
          reason = "branch_unavailable";
          if (
            branch !== undefined &&
            upstreamRef !== undefined &&
            status.hasUpstream &&
            status.aheadCount === 0 &&
            clean
          ) {
            const headResult = yield* Effect.result(
              git.resolveCommit({ cwd: shell.workspaceRoot, revision: "HEAD" }),
            );
            if (headResult._tag === "Success") head = headResult.success.commitSha;
          }
        }
      }
    }

    const providerSnapshots = yield* providers.getProviders;
    const provider = providerSnapshots.find(
      (snapshot) => snapshot.instanceId === input.modelSelection.instanceId,
    );
    const model = provider?.models.find(
      (candidateModel) =>
        candidateModel.slug === input.modelSelection.model ||
        candidateModel.aliases?.includes(input.modelSelection.model),
    );
    const quotaState = quotaStateFor(
      provider,
      model?.slug ?? input.modelSelection.model,
      checkedAt,
    );
    const settingsResult = yield* Effect.result(settings.getSettings);
    const projectAllowsProvider =
      settingsResult._tag === "Success" &&
      resolveProjectProviderInstanceEnabled(
        settingsResult.success,
        input.projectId,
        input.modelSelection.instanceId,
      );
    const modelAvailable =
      model !== undefined &&
      projectAllowsProvider &&
      isExecSelectionAvailable(
        providerSnapshots,
        input.modelSelection,
        checkedAt,
        input.explicitEffort === true
          ? undefined
          : settingsResult._tag === "Success"
            ? allowedEffortsOf(
                resolveEffectiveMagicComposerForScope(settingsResult.success, {
                  projectId: input.projectId,
                  lockedPaths: settings.managedPolicy?.lockedSettings,
                }).settings,
              )
            : [],
      );
    const repositoryReady =
      repositoryKeyHash !== undefined && branch !== undefined && head !== undefined && clean;
    const available =
      callerKey.trim().length > 0 &&
      repositoryReady &&
      modelAvailable &&
      quotaState === "available";
    if (shell === undefined) reason = "project_missing";
    else if (repositoryKeyHash === undefined) reason = "repository_unavailable";
    else if (!repositoryReady) reason = "branch_unavailable";
    else if (provider === undefined || model === undefined || !projectAllowsProvider)
      reason = "model_unavailable";
    else if (quotaState === "exhausted") reason = "quota_exhausted";
    else if (quotaState === "unknown") reason = "quota_unknown";
    else if (!modelAvailable) reason = "model_unavailable";
    else if (available) reason = undefined;
    else reason = "unsupported";

    return {
      candidateId: fingerprint(
        input,
        callerKey,
        environmentId,
        repositoryKeyHash,
        branch,
        upstreamRef,
        head,
        clean,
        quotaState,
        available,
      ),
      environmentId,
      projectId: input.projectId,
      modelSelection: input.modelSelection,
      ...(repositoryKeyHash === undefined ? {} : { repositoryKeyHash }),
      ...(branch === undefined ? {} : { branch }),
      ...(head === undefined ? {} : { head }),
      checkedAt,
      quotaState,
      available,
      ...(reason === undefined ? {} : { reason }),
    } satisfies MagicComposerCandidateResult;
  });

  return { candidate };
});
