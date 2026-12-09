import { useAtomValue } from "@effect/atom-react";
import {
  applyMagicRoutePlan,
  createMagicLiveFillController,
  MAGIC_ROUTE_UNDO_MS,
  routeTasksToApply,
  type MagicLiveFillController,
} from "@t3tools/client-runtime/state/magic-composer";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type EnvironmentId,
  type MagicComposerAssessResult,
  type MagicComposerDraftFill,
  type MagicComposerRouteTask,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { workItemEnvironment } from "../../state/workItems";

export interface MagicComposerRouteProposal {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  /** Runs on its own after the undo window unless the user acts first. */
  readonly auto: boolean;
  readonly proceedSend: () => void;
}

export function useMagicComposerGate(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftTarget: ComposerThreadTarget;
  readonly projectId: ProjectId | undefined;
  readonly isServerThread: boolean;
  readonly isLocalDraftThread: boolean;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly setPromptText: (text: string) => void;
  readonly applyDraftFill?: (fill: MagicComposerDraftFill) => void;
}) {
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(input.environmentId));
  const mcSettings = serverConfig?.settings.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  const canAssess = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(input.environmentId),
  );
  const runAssess = useAtomCommand(magicComposerEnvironment.assess);
  const runStartTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: true,
  });
  const runFork = useOrchestrationCommand(threadEnvironment.forkThreadAtLatest, {
    reportFailure: true,
  });
  const runCreateWorkItem = useOrchestrationCommand(workItemEnvironment.create, {
    reportFailure: false,
  });

  const [assessing, setAssessing] = useState(false);
  const [routing, setRouting] = useState(false);
  const [proposal, setProposal] = useState<MagicComposerRouteProposal | null>(null);
  const assessSeqRef = useRef(0);
  const pendingProceedRef = useRef<(() => void) | null>(null);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDraftAnswerRef = useRef<{
    readonly text: string;
    readonly result: MagicComposerAssessResult;
  } | null>(null);
  const liveFillControllerRef = useRef<MagicLiveFillController | null>(null);
  const getLiveFillController = () => {
    liveFillControllerRef.current ??= createMagicLiveFillController();
    return liveFillControllerRef.current;
  };

  const clearAutoTimer = () => {
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  };

  const recordWorkItems = (tasks: ReadonlyArray<MagicComposerRouteTask>) => {
    if (!input.modelSelection) return;
    void applyMagicRoutePlan({
      environmentId: input.environmentId,
      creationSource: "web",
      source: {
        threadId: input.threadId,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      },
      tasks,
      startTurn: runStartTurn,
      forkThread: runFork,
      createWorkItem: runCreateWorkItem,
    });
  };

  const applyRoute = (current: MagicComposerRouteProposal) => {
    clearAutoTimer();
    if (routing || !input.modelSelection) return;
    setRouting(true);
    void applyMagicRoutePlan({
      environmentId: input.environmentId,
      creationSource: "web",
      source: {
        threadId: input.threadId,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      },
      tasks: current.tasks,
      startTurn: runStartTurn,
      forkThread: runFork,
      createWorkItem: runCreateWorkItem,
    })
      .then((result) => {
        setProposal(null);
        const unsent = [result.hereText, ...result.failedTasks.map((task) => task.text)]
          .filter((text) => text.length > 0)
          .join("\n\n");
        input.setPromptText(unsent);
        if (result.failedTasks.length === 0 && result.hereText.length > 0) {
          current.proceedSend();
        }
      })
      .finally(() => setRouting(false));
  };

  const propose = (next: MagicComposerRouteProposal) => {
    clearAutoTimer();
    setProposal(next);
    if (next.auto) {
      // @effect-diagnostics-next-line globalTimers:off - Undo window for a UI action, outside an Effect runtime.
      autoTimerRef.current = setTimeout(() => applyRoute(next), MAGIC_ROUTE_UNDO_MS);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending auto-route timer on unmount
  useEffect(
    () => () => {
      if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current);
    },
    [],
  );

  const cancelAssessingAndSend = () => {
    assessSeqRef.current += 1;
    setAssessing(false);
    const proceed = pendingProceedRef.current;
    pendingProceedRef.current = null;
    proceed?.();
  };

  const interceptExistingThreadSend = (promptText: string, proceedSend: () => void): boolean => {
    if (
      !input.isServerThread ||
      !mcSettings.enabled ||
      !canAssess ||
      shouldSkipMagicAssess(promptText, "existing")
    ) {
      return false;
    }

    const seq = (assessSeqRef.current += 1);
    pendingProceedRef.current = proceedSend;
    setAssessing(true);

    void runAssess({
      environmentId: input.environmentId,
      input: {
        text: promptText,
        target: { kind: "existing", threadId: input.threadId },
      },
    }).then((outcome) => {
      if (assessSeqRef.current !== seq) return;
      setAssessing(false);
      pendingProceedRef.current = null;
      const result = outcome._tag === "Success" ? outcome.value : null;
      const tasks = result?.outcome === "propose" ? routeTasksToApply(result.tasks, null) : null;
      if (result !== null && tasks !== null) {
        propose({ tasks, auto: result.autoApply === true, proceedSend });
        return;
      }
      proceedSend();
      if (result?.reason === "stays_here" && result.tasks !== undefined) {
        recordWorkItems(result.tasks);
      }
    });

    return true;
  };

  /** A draft reuses the plan its last pause produced; a send never waits on the engine. */
  const interceptNewThreadSend = (promptText: string, proceedSend: () => void): boolean => {
    const answer = lastDraftAnswerRef.current;
    if (!input.isLocalDraftThread || answer === null || answer.text !== promptText) return false;
    const tasks = routeTasksToApply(answer.result.tasks, input.projectId ?? null);
    if (tasks === null) return false;
    lastDraftAnswerRef.current = null;
    propose({ tasks, auto: answer.result.autoApply === true, proceedSend });
    return true;
  };

  const confirmSendHere = () => {
    clearAutoTimer();
    const current = proposal;
    setProposal(null);
    current?.proceedSend();
  };

  const cancelProposal = () => {
    clearAutoTimer();
    setProposal(null);
  };

  const confirmRoute = () => {
    if (proposal) applyRoute(proposal);
  };

  const scheduleNewThreadLiveFill = (
    promptText: string,
    explicit: { readonly project?: boolean; readonly model?: boolean; readonly effort?: boolean },
  ) => {
    const controller = getLiveFillController();
    if (
      !input.isLocalDraftThread ||
      !mcSettings.newThreadEnabled ||
      !canAssess ||
      !input.applyDraftFill
    ) {
      controller.cancel();
      return;
    }

    lastDraftAnswerRef.current = null;
    controller.schedule({
      environmentId: input.environmentId,
      text: promptText,
      projectId: input.projectId,
      explicit,
      assess: runAssess,
      onApply: input.applyDraftFill,
      onResult: (text, result) => {
        lastDraftAnswerRef.current = { text, result };
      },
    });
  };

  const onDraftPromptChanged = useEffectEvent(
    (
      nextPrompt: string,
      explicit: { readonly project?: boolean; readonly model?: boolean; readonly effort?: boolean },
    ) => {
      scheduleNewThreadLiveFill(nextPrompt, explicit);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external zustand draft store for pause-debounced assess
  useEffect(() => {
    if (!input.isLocalDraftThread || !mcSettings.newThreadEnabled || !canAssess) {
      return;
    }
    let lastPrompt =
      useComposerDraftStore.getState().getComposerDraft(input.draftTarget)?.prompt ?? "";
    const unsubscribe = useComposerDraftStore.subscribe((state) => {
      const draft = state.getComposerDraft(input.draftTarget);
      const nextPrompt = draft?.prompt ?? "";
      if (nextPrompt === lastPrompt) return;
      lastPrompt = nextPrompt;
      onDraftPromptChanged(nextPrompt, {
        model: draft?.modelSelectionExplicit === true,
      });
    });
    return () => {
      unsubscribe();
      liveFillControllerRef.current?.cancel();
    };
  }, [input.isLocalDraftThread, input.draftTarget, mcSettings.newThreadEnabled, canAssess]);

  return {
    assessing,
    routing,
    proposal,
    interceptExistingThreadSend,
    interceptNewThreadSend,
    cancelAssessingAndSend,
    confirmSendHere,
    confirmRoute,
    cancelProposal,
  };
}
