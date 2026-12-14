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
import { readMagicAssessResult, rememberMagicAssessResult } from "./magicModelRanking";

export interface MagicComposerRouteProposal {
  /** The prompt the plan was made for; an edit since then drops the plan. */
  readonly text: string;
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
  /** Read when a plan runs, so it uses what the composer would send with right now. */
  readonly readModelSelection: () => ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly readPromptText: () => string;
  readonly setPromptText: (text: string) => void;
  readonly applyDraftFill?: (fill: MagicComposerDraftFill) => void;
  readonly openThread: (threadId: ThreadId) => void;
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

  const [assessing, setAssessing] = useState(false);
  const [routing, setRouting] = useState(false);
  const [proposal, setProposal] = useState<MagicComposerRouteProposal | null>(null);
  const assessSeqRef = useRef(0);
  const pendingProceedRef = useRef<(() => void) | null>(null);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownThreadRef = useRef<ThreadId | null>(null);
  const lastDraftAnswerRef = useRef<{
    readonly text: string;
    readonly result: MagicComposerAssessResult;
  } | null>(null);
  const liveFillControllerRef = useRef<MagicLiveFillController | null>(null);
  const getLiveFillController = () => {
    if (liveFillControllerRef.current === null) {
      liveFillControllerRef.current = createMagicLiveFillController();
    }
    return liveFillControllerRef.current;
  };

  const clearAutoTimer = () => {
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  };

  const applyRoute = (current: MagicComposerRouteProposal) => {
    clearAutoTimer();
    // `input` is from the render that proposed, so a thread switch since then drops the plan.
    if (shownThreadRef.current !== input.threadId || input.readPromptText() !== current.text) {
      setProposal(null);
      return;
    }
    const modelSelection = input.readModelSelection();
    if (routing || modelSelection === null) return;
    setRouting(true);
    void applyMagicRoutePlan({
      environmentId: input.environmentId,
      creationSource: "web",
      source: {
        threadId: input.threadId,
        modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
      },
      tasks: current.tasks,
      startTurn: runStartTurn,
      forkThread: runFork,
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
        // The whole prompt went to one thread, so show it there instead of an empty composer.
        if (result.soleDestinationThreadId !== null && unsent.length === 0) {
          input.openThread(result.soleDestinationThreadId);
        }
      })
      .finally(() => setRouting(false));
  };

  const propose = (next: MagicComposerRouteProposal) => {
    clearAutoTimer();
    setProposal(next);
    if (next.auto) {
      autoTimerRef.current = setTimeout(() => applyRoute(next), MAGIC_ROUTE_UNDO_MS);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a pending plan and its auto-route timer when the composer switches threads or unmounts
  useEffect(() => {
    shownThreadRef.current = input.threadId;
    return () => {
      shownThreadRef.current = null;
      if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
      assessSeqRef.current += 1;
      pendingProceedRef.current = null;
      lastDraftAnswerRef.current = null;
      setProposal(null);
      setAssessing(false);
    };
  }, [input.threadId]);

  /** A send while a plan is being made or applied is ignored; one while the card shows replaces it. */
  const busyWithEarlierSend = (): boolean => {
    if (assessing || routing) return true;
    if (proposal !== null) cancelProposal();
    return false;
  };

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
    if (busyWithEarlierSend()) return true;

    const proposeFrom = (result: MagicComposerAssessResult | null): boolean => {
      const tasks = result?.outcome === "propose" ? routeTasksToApply(result.tasks, null) : null;
      if (result === null || tasks === null) return false;
      propose({ text: promptText, tasks, auto: result.autoApply === true, proceedSend });
      return true;
    };
    const settings = serverConfig?.settings;
    // The model picker may have assessed this exact prompt already.
    const remembered = readMagicAssessResult(
      input.environmentId,
      input.draftTarget,
      promptText,
      settings,
    );
    if (remembered !== undefined) return proposeFrom(remembered);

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
      if (outcome._tag === "Success") {
        rememberMagicAssessResult(
          input.environmentId,
          input.draftTarget,
          promptText,
          settings,
          outcome.value,
        );
      }
      if (assessSeqRef.current !== seq) return;
      setAssessing(false);
      pendingProceedRef.current = null;
      if (!proposeFrom(outcome._tag === "Success" ? outcome.value : null)) proceedSend();
    });

    return true;
  };

  /** A draft reuses the plan its last pause produced; a send never waits on the engine. */
  const interceptNewThreadSend = (promptText: string, proceedSend: () => void): boolean => {
    const answer = lastDraftAnswerRef.current;
    if (!input.isLocalDraftThread) return false;
    if (busyWithEarlierSend()) return true;
    if (answer === null || answer.text !== promptText || answer.result.outcome !== "propose") {
      return false;
    }
    const tasks = routeTasksToApply(answer.result.tasks, input.projectId ?? null);
    if (tasks === null) return false;
    lastDraftAnswerRef.current = null;
    propose({ text: promptText, tasks, auto: answer.result.autoApply === true, proceedSend });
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
        rememberMagicAssessResult(
          input.environmentId,
          input.draftTarget,
          text,
          serverConfig?.settings,
          result,
        );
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
