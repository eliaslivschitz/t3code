import { useAtomValue } from "@effect/atom-react";
import {
  magicComposerSettingsFor,
  mergeDraftFillWithExplicitChoices,
  planMagicComposerDestinations,
} from "@t3tools/client-runtime/state/magic-composer";
import { isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";
import type { VerifiedLoadBalanceCandidate } from "@t3tools/client-runtime/load-balancing";
import {
  createMagicComposerSession,
  magicComposerSessionDisplay,
  type MagicComposerSessionIdentity,
  type MagicComposerSessionInput,
} from "@t3tools/client-runtime/state/magic-composer-session";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type MagicComposerAssessResult,
  type MagicComposerCandidateResult,
  type MagicComposerDraftFill,
  type MagicComposerRouteTask,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  composerTargetKey,
  getComposerDraftGeneration,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useStableCallback } from "../../hooks/useStableCallback";
import { rememberMagicAssessResult } from "./magicModelRanking";

export interface MagicComposerRouteProposal {
  /** The prompt the plan was made for; an edit since then drops the plan. */
  readonly text: string;
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  /** Runs on its own after the undo window unless the user acts first. */
  readonly auto: boolean;
  readonly prepared: boolean;
  readonly assessment: MagicComposerAssessResult | undefined;
}

export function useMagicComposerGate(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftTarget: ComposerThreadTarget;
  readonly projectId: ProjectId | undefined;
  readonly isServerThread: boolean;
  readonly isLocalDraftThread: boolean;
  /** Read when a plan runs, so it uses what the composer would send with right now. */
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly modelExplicit: boolean;
  readonly effortExplicit?: boolean;
  readonly hasNonPromptContent: boolean;
  readonly guest: boolean;
  readonly unsupportedTarget: boolean;
  readonly envMode?: "local" | "worktree";
  readonly workspaceExplicit?: boolean;
  readonly automaticEnvironmentSelection?: boolean;
  readonly explicitEnvironment?: boolean;
  readonly destinationEnvironments?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly directlyConnected: boolean;
  }>;
  readonly readResourceCandidates?: (ids: ReadonlyArray<EnvironmentId>) => Promise<
    ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly resources: HostResourcesSnapshot | null;
      readonly receivedAt: number;
      readonly weight: number;
      readonly alwaysOn?: boolean;
    }>
  >;
  readonly selectionKey?: string;
  readonly entryPoint?: MagicComposerSessionInput["entryPoint"];
  readonly planDestinations?: MagicComposerSessionInput["planDestinations"];
  readonly readPromptText: () => string;
  readonly text: string;
  readonly setPromptText: (text: string) => void;
  readonly applyDraftFill?: (fill: MagicComposerDraftFill) => void;
  readonly openThread: (threadId: ThreadId, targetEnvironmentId?: EnvironmentId) => void;
}) {
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(input.environmentId));
  const threadShell = useQuietThreadShell(
    input.isServerThread ? { environmentId: input.environmentId, threadId: input.threadId } : null,
  );
  const settings = magicComposerSettingsFor(serverConfig, {
    projectId: input.projectId,
    threadOverride: threadShell?.magicComposerOverride,
  });
  const mcSettings = settings?.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  const canAssess = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(input.environmentId),
  );
  const runAssess = useAtomCommand(magicComposerEnvironment.assess);
  const runCandidate = useAtomCommand(magicComposerEnvironment.candidate, {
    reportFailure: false,
  });
  const runPrepareNew = useAtomCommand(magicComposerEnvironment.prepareNew, {
    reportFailure: false,
  });
  const runDeliver = useAtomCommand(magicComposerEnvironment.deliver, { reportFailure: false });
  const runCandidatesForPlan = async (
    tasks: Parameters<NonNullable<MagicComposerSessionInput["planDestinations"]>>[0],
    context: Parameters<NonNullable<MagicComposerSessionInput["planDestinations"]>>[1],
  ) => {
    const independentTasks = tasks.filter((task) => task.relation === "independent");
    const heldTasks = tasks.filter((task) => task.relation !== "independent");
    const planTasks = independentTasks.map((task) => ({
      ...task,
      title: "",
      text: "",
      confidence: 0,
    }));
    const heldDestinations = heldTasks.map((task) => ({
      taskId: task.id,
      reason: "kept-together" as const,
    }));
    if (planTasks.length === 0) return heldDestinations;
    if (!input.projectId || !input.destinationEnvironments) {
      return [
        ...planTasks.map((task) => ({ taskId: task.id, reason: "proof-unavailable" as const })),
        ...heldDestinations,
      ];
    }
    const projectsByEnvironment = new Map(
      input.destinationEnvironments.map((candidate) => [candidate.environmentId, candidate]),
    );
    const directCandidates = input.destinationEnvironments.filter(
      (candidate) => candidate.directlyConnected && candidate.projectId !== null,
    );
    const proofs: Record<
      string,
      | import("@t3tools/client-runtime/state/magic-composer").MagicComposerDestinationProofSet
      | undefined
    > = {};
    const canAutoBalance =
      context.enabled &&
      input.automaticEnvironmentSelection === true &&
      input.explicitEnvironment !== true &&
      !context.explicitWorkspace &&
      directCandidates.length > 1;
    if (!canAutoBalance) {
      return [
        ...planTasks.map((task) => ({ taskId: task.id, reason: "proof-unavailable" as const })),
        ...heldDestinations,
      ];
    }
    const resourceResults =
      canAutoBalance && input.readResourceCandidates
        ? await input.readResourceCandidates(
            directCandidates.map((candidate) => candidate.environmentId),
          )
        : [];
    const resourcesByEnvironment = new Map(
      resourceResults.map((resource) => [resource.environmentId, resource]),
    );
    type CandidateCall = {
      readonly candidate: (typeof directCandidates)[number];
      readonly proof: MagicComposerCandidateResult;
      readonly proofReceivedAt: number;
    };
    const candidateCalls = new Map<string, Promise<CandidateCall | undefined>>();
    await Promise.all(
      independentTasks.map(async (task) => {
        if (task.destination._tag !== "new" || task.destination.projectId !== input.projectId)
          return;
        const modelSelection = task.modelSelection ?? input.modelSelection;
        if (!modelSelection) return;
        const candidateResults = await Promise.all(
          directCandidates.map(async (candidate) => {
            const projectId = projectsByEnvironment.get(candidate.environmentId)?.projectId;
            if (!projectId) return undefined;
            const key = `${projectId}:${candidate.environmentId}:${modelSelection.instanceId}:${modelSelection.model}:${JSON.stringify(modelSelection.options ?? [])}`;
            let pending = candidateCalls.get(key);
            if (!pending) {
              pending = (async () => {
                const result = await runCandidate(
                  {
                    environmentId: candidate.environmentId,
                    input: {
                      projectId,
                      modelSelection,
                      ...(context.explicitEffort ? { explicitEffort: true } : {}),
                    },
                  },
                  { signal: context.signal },
                );
                return result._tag === "Success"
                  ? { candidate, proof: result.value, proofReceivedAt: Date.now() }
                  : undefined;
              })();
              candidateCalls.set(key, pending);
            }
            return pending;
          }),
        );
        const usable = candidateResults.flatMap((result) => (result ? [result] : []));
        const source = usable.find(
          (result) => result.candidate.environmentId === input.environmentId,
        );
        if (!source || source.proof.projectId !== input.projectId) return;
        const verified: ReadonlyArray<VerifiedLoadBalanceCandidate> = usable.map((result) => {
          const resource = resourcesByEnvironment.get(result.candidate.environmentId);
          return {
            proof: result.proof,
            proofReceivedAt: result.proofReceivedAt,
            resourceReceivedAt: resource?.receivedAt ?? result.proofReceivedAt,
            resources: resource?.resources ?? null,
            weight: resource?.weight ?? 50,
            ...(resource?.alwaysOn === undefined ? {} : { alwaysOn: resource.alwaysOn }),
            authorized: true,
            directlyConnected: result.candidate.directlyConnected,
          };
        });
        proofs[task.id] = {
          source: source.proof,
          sourceProofReceivedAt: source.proofReceivedAt,
          sourceAuthorized: true,
          candidates: verified,
          expectedProjectId: input.projectId,
          expectedModelSelection: modelSelection,
        };
      }),
    );
    const planned = planMagicComposerDestinations({
      tasks: planTasks,
      proofs,
      automatic: context.enabled && input.automaticEnvironmentSelection === true,
      enabled: context.enabled,
      ...(input.explicitEnvironment !== undefined
        ? { explicitEnvironment: input.explicitEnvironment }
        : {}),
      explicitWorkspace: context.explicitWorkspace,
      now: Date.now(),
    }).destinations;
    return [...planned, ...heldDestinations];
  };
  const proceedRef = useRef<{
    readonly identity: MagicComposerSessionIdentity;
    readonly proceed: (text: string) => void;
    readonly composerModel: ModelSelection | undefined;
  } | null>(null);
  const submitLockRef = useRef(false);
  const latestInput = useStableCallback(() => input);
  const latestProceed = useStableCallback(() => proceedRef.current);
  const setProceed = useStableCallback((value: typeof proceedRef.current) => {
    proceedRef.current = value;
  });
  const clearProceed = useStableCallback(() => {
    proceedRef.current = null;
  });
  const getSubmitLock = useStableCallback(() => submitLockRef.current);
  const setSubmitLock = useStableCallback((value: boolean) => {
    submitLockRef.current = value;
  });
  const runCandidateLatest = useStableCallback((...args: Parameters<typeof runCandidate>) =>
    runCandidate(...args),
  );
  const runPrepareNewLatest = useStableCallback((...args: Parameters<typeof runPrepareNew>) =>
    runPrepareNew(...args),
  );
  const runDeliverLatest = useStableCallback((...args: Parameters<typeof runDeliver>) =>
    runDeliver(...args),
  );
  const [session] = useState(() =>
    createMagicComposerSession({
      sendHere: (_outcome, identity) => {
        const pending = latestProceed();
        const latest = latestInput();
        if (
          !pending ||
          pending.identity.draftKey !== identity.draftKey ||
          pending.identity.revision !== identity.revision ||
          pending.identity.text !== identity.text ||
          pending.identity.environmentId !== identity.environmentId ||
          composerTargetKey(latest.draftTarget) !== identity.draftKey ||
          latest.environmentId !== identity.environmentId ||
          latest.readPromptText() !== identity.text
        ) {
          throw new Error("The draft changed before it could be sent");
        }
        clearProceed();
        setSubmitLock(false);
        pending.proceed(identity.text);
        return "handed-off";
      },
      transport: {
        candidate: async (environmentId, request) => {
          const result = await runCandidateLatest({ environmentId, input: request });
          if (result._tag !== "Success") throw new Error("Candidate check failed");
          return result.value;
        },
        prepareNew: async (environmentId, request) => {
          const result = await runPrepareNewLatest({
            environmentId,
            input: request,
          });
          if (result._tag !== "Success") throw new Error("New thread check failed");
          return result.value;
        },
        deliver: async (environmentId, request) => {
          const result = await runDeliverLatest({ environmentId, input: request });
          if (result._tag !== "Success") throw new Error("Delivery failed");
          return result.value;
        },
      },
    }),
  );
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const sessionLifecycleGenerationRef = useRef(0);
  const acknowledgedModelPickRef = useRef<{
    readonly scopeKey: string;
    readonly selectionKey: string;
    readonly explicitEffort: boolean;
    readonly hadText: boolean;
  } | null>(null);
  const [detailsOverrideState, setDetailsOverrideState] = useState<{
    readonly key: string;
    readonly value: boolean;
  } | null>(null);
  const [wandOverrideState, setWandOverrideState] = useState<{
    readonly key: string;
    readonly value: boolean;
  } | null>(null);
  const identity: MagicComposerSessionIdentity = {
    draftKey: composerTargetKey(input.draftTarget),
    revision: getComposerDraftGeneration(composerTargetKey(input.draftTarget)),
    text: input.text,
    environmentId: input.environmentId,
  };
  const detachedDelivery = snapshot.detachedDelivery;
  const detachedMatchesComposer =
    detachedDelivery?.review.draftKey === identity.draftKey &&
    detachedDelivery.review.environmentId === identity.environmentId;
  const { detachedDelivery: _detachedDelivery, ...snapshotWithoutDetached } = snapshot;
  const displaySnapshot = detachedMatchesComposer
    ? snapshot
    : { ...snapshotWithoutDetached, detachedRemainingText: [] };
  const display = magicComposerSessionDisplay(displaySnapshot);
  const defaultEnabled = isMagicComposerOn(
    mcSettings,
    input.isLocalDraftThread ? "new" : "existing",
  );
  const overrideKey = `${identity.draftKey}:${identity.environmentId}`;
  const wandOverride = wandOverrideState?.key === overrideKey ? wandOverrideState.value : null;
  const effectiveEnabled = wandOverride ?? defaultEnabled;
  const detailsKey = JSON.stringify([
    identity.draftKey,
    identity.environmentId,
    mcSettings.detailLevel,
    effectiveEnabled,
  ]);
  const defaultDetailsOpen =
    display.showStatus && effectiveEnabled && mcSettings.detailLevel === "expanded";
  const detailsOpen =
    detailsOverrideState?.key === detailsKey ? detailsOverrideState.value : defaultDetailsOpen;
  const setDetailsOpen = (next: boolean | ((current: boolean) => boolean)) => {
    setDetailsOverrideState({
      key: detailsKey,
      value: typeof next === "function" ? next(detailsOpen) : next,
    });
  };
  const modelSelection = input.modelSelection;
  const sessionInput: MagicComposerSessionInput = {
    ...identity,
    target: input.isServerThread
      ? { kind: "existing", threadId: input.threadId }
      : {
          kind: "new",
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.envMode ? { envMode: input.envMode } : {}),
        },
    settingsKey: JSON.stringify([
      mcSettings,
      input.runtimeMode,
      input.interactionMode,
      input.selectionKey,
    ]),
    enabled: effectiveEnabled,
    ...(wandOverride === true ? { wandOverride: true } : {}),
    canAssess,
    hasAttachments: input.hasNonPromptContent,
    guest: input.guest,
    unsupportedTarget: input.unsupportedTarget,
    detailLevel: mcSettings.detailLevel,
    previewEnabled: detailsOpen || input.isLocalDraftThread,
    onPreviewResult: (previewText, result) => {
      rememberMagicAssessResult(
        input.environmentId,
        input.draftTarget,
        previewText,
        settings,
        result,
      );
      if (input.isLocalDraftThread && input.applyDraftFill && result.outcome === "propose") {
        const merged = mergeDraftFillWithExplicitChoices(result.fill, {
          model: input.modelExplicit,
          effort: input.effortExplicit === true,
        });
        if (merged) input.applyDraftFill(merged);
      }
    },
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.envMode ? { envMode: input.envMode } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    explicitModel: input.modelExplicit,
    ...(input.effortExplicit === true ? { explicitEffort: true } : {}),
    ...(input.workspaceExplicit !== undefined
      ? { explicitWorkspace: input.workspaceExplicit }
      : {}),
    ...(input.explicitEnvironment !== undefined
      ? { explicitEnvironment: input.explicitEnvironment }
      : {}),
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    creationSource: "web",
    ...(input.entryPoint !== undefined ? { entryPoint: input.entryPoint } : {}),
    ...(input.automaticEnvironmentSelection !== undefined
      ? { automaticEnvironmentSelection: input.automaticEnvironmentSelection }
      : {}),
    ...(input.selectionKey !== undefined ? { selectionKey: input.selectionKey } : {}),
    planDestinations: input.planDestinations ?? runCandidatesForPlan,
    assess: (request, options) => runAssess(request, options),
  };

  // Keep the session's external controller in sync with the latest draft revision after each render.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the active session with the composer draft store
  useEffect(() => {
    const scopeKey = `${sessionInput.draftKey}:${sessionInput.environmentId}`;
    const currentSelection = sessionInput.modelSelection;
    const currentSelectionKey = currentSelection ? JSON.stringify(currentSelection) : null;
    let acknowledgedPick = acknowledgedModelPickRef.current;
    if (acknowledgedPick?.scopeKey === scopeKey && acknowledgedPick.hadText && input.text === "") {
      acknowledgedPick = null;
    }
    if (input.modelExplicit && currentSelection && currentSelectionKey) {
      acknowledgedPick = {
        scopeKey,
        selectionKey: currentSelectionKey,
        explicitEffort: input.effortExplicit === true,
        hadText: input.text !== "",
      };
    } else if (
      acknowledgedPick &&
      (acknowledgedPick.scopeKey !== scopeKey ||
        acknowledgedPick.selectionKey !== currentSelectionKey)
    ) {
      acknowledgedPick = null;
    } else if (acknowledgedPick && input.text !== "" && !acknowledgedPick.hadText) {
      acknowledgedPick = { ...acknowledgedPick, hadText: true };
    }
    acknowledgedModelPickRef.current = acknowledgedPick;

    const synchronizedInput = {
      ...sessionInput,
      revision: getComposerDraftGeneration(sessionInput.draftKey),
      ...(!input.modelExplicit && acknowledgedPick
        ? {
            ...(currentSelection ? { modelSelection: currentSelection } : {}),
            explicitModel: true,
            ...(acknowledgedPick.explicitEffort ? { explicitEffort: true } : {}),
          }
        : {}),
    };
    session.sync(synchronizedInput);
  });
  // The session owns a short-lived undo timer; defer cleanup one microtask so StrictMode's
  // immediate effect replay can reattach before an actual unmount disposes it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize session lifetime with this mounted composer
  useEffect(() => {
    const generation = ++sessionLifecycleGenerationRef.current;
    return () => {
      queueMicrotask(() => {
        if (sessionLifecycleGenerationRef.current === generation) session.dispose();
      });
    };
  }, [session]);

  const review =
    snapshot.outcome?._tag === "review" &&
    ["review", "holding", "sending"].includes(snapshot.status)
      ? snapshot.outcome
      : null;
  const proposal: MagicComposerRouteProposal | null = review
    ? {
        text: review.text,
        tasks: review.tasks,
        auto: snapshot.status === "holding" && snapshot.undoUntil !== undefined,
        prepared: review.assessment?.prepared !== undefined,
        assessment: review.assessment,
      }
    : null;
  const interceptSend = (
    promptText: string,
    proceedSend: (text: string) => void,
    composerModel: ModelSelection | undefined,
  ): boolean => {
    if (getSubmitLock()) return true;
    setSubmitLock(true);
    const revision = getComposerDraftGeneration(composerTargetKey(input.draftTarget));
    const sentInput = {
      ...sessionInput,
      revision,
      text: promptText,
      ...(composerModel === undefined ? {} : { composerModel }),
      ...(!sessionInput.explicitModel &&
      acknowledgedModelPickRef.current?.scopeKey ===
        `${sessionInput.draftKey}:${sessionInput.environmentId}` &&
      acknowledgedModelPickRef.current.selectionKey ===
        (sessionInput.modelSelection ? JSON.stringify(sessionInput.modelSelection) : null)
        ? {
            ...(sessionInput.modelSelection ? { modelSelection: sessionInput.modelSelection } : {}),
            explicitModel: true,
            ...(acknowledgedModelPickRef.current.explicitEffort ? { explicitEffort: true } : {}),
          }
        : {}),
    };
    const sentIdentity = {
      draftKey: sentInput.draftKey,
      revision: sentInput.revision,
      text: promptText,
      environmentId: sentInput.environmentId,
    };
    setProceed({ identity: sentIdentity, proceed: proceedSend, composerModel });
    void session.submit(sentInput).then((result) => {
      if (result._tag === "ignored" || result._tag === "stale" || result._tag === "retry") {
        setSubmitLock(false);
      }
    });
    return true;
  };
  const readCurrentIdentity = (): MagicComposerSessionIdentity => {
    const draftKey = composerTargetKey(input.draftTarget);
    return {
      draftKey,
      revision: getComposerDraftGeneration(draftKey),
      text: input.readPromptText(),
      environmentId: input.environmentId,
    };
  };
  const confirmSendHere = () => {
    void session.sendHere(readCurrentIdentity());
  };
  const retrySendHere = () => {
    void session.retrySendHere(readCurrentIdentity());
  };
  const retryAssessment = () => {
    const pending = latestProceed();
    const latest = latestInput();
    const draftKey = composerTargetKey(latest.draftTarget);
    const revision = getComposerDraftGeneration(draftKey);
    const text = latest.readPromptText();
    if (
      !pending ||
      pending.identity.draftKey !== draftKey ||
      pending.identity.environmentId !== latest.environmentId ||
      pending.identity.revision !== revision ||
      pending.identity.text !== text
    ) {
      return;
    }
    interceptSend(text, pending.proceed, pending.composerModel);
  };
  const cancelProposal = () => {
    clearProceed();
    setSubmitLock(false);
    session.cancel();
  };
  const undoRoute = () => {
    void session.undo(readCurrentIdentity()).then(() => {
      if (session.getSnapshot().status === "idle") {
        clearProceed();
        setSubmitLock(false);
      }
    });
  };
  const confirmRoute = () => {
    if (snapshot.status === "holding") undoRoute();
    else void session.confirm();
  };

  return {
    assessing: snapshot.status === "assessing",
    routing: snapshot.status === "sending",
    proposal,
    snapshot: displaySnapshot,
    showStatus: display.showStatus,
    display,
    identity,
    detailsOpen,
    setDetailsOpen,
    wandOverride,
    effectiveEnabled,
    canRankModels:
      effectiveEnabled &&
      canAssess &&
      !input.hasNonPromptContent &&
      !input.guest &&
      !input.unsupportedTarget &&
      (input.isServerThread || input.isLocalDraftThread),
    rankingDryRun: wandOverride === true && !defaultEnabled,
    toggleWandOverride: () => {
      if (input.hasNonPromptContent) {
        setDetailsOpen(true);
        return;
      }
      setWandOverrideState({ key: overrideKey, value: !(wandOverride ?? defaultEnabled) });
    },
    onDraftChanged: (text: string) => {
      clearProceed();
      setSubmitLock(false);
      session.sync({
        ...sessionInput,
        revision: getComposerDraftGeneration(composerTargetKey(input.draftTarget)),
        text,
      });
    },
    interceptSend,
    confirmSendHere,
    retrySendHere,
    retryAssessment,
    confirmRoute,
    undoRoute,
    openThread: input.openThread,
    confirmIndependent: () => void session.confirmIndependent(),
    cancelProposal,
    retryDelivery: () => void session.retry(),
    refreshStatus: () => void session.refreshStatus(),
  };
}
