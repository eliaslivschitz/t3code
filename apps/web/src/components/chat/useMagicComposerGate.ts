import { useAtomValue } from "@effect/atom-react";
import {
  launchMagicSplitSegments,
  mergeDraftFillWithExplicitChoices,
} from "@t3tools/client-runtime/state/magic-composer";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import {
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  type EnvironmentId,
  type MagicComposerDraftFill,
  type MagicComposerSegment,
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

export interface MagicComposerSplitProposal {
  readonly segments: ReadonlyArray<MagicComposerSegment>;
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

  const [assessing, setAssessing] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [proposal, setProposal] = useState<MagicComposerSplitProposal | null>(null);
  const assessSeqRef = useRef(0);
  const pendingProceedRef = useRef<(() => void) | null>(null);
  const liveFillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveFillSeqRef = useRef(0);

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
      mcSettings.splitMode === "off" ||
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
      if (
        outcome._tag === "Success" &&
        outcome.value.outcome === "propose" &&
        outcome.value.segments.length >= 2
      ) {
        setProposal({ segments: outcome.value.segments, proceedSend });
        return;
      }
      proceedSend();
    });

    return true;
  };

  const confirmSendHere = () => {
    const current = proposal;
    setProposal(null);
    current?.proceedSend();
  };

  const cancelProposal = () => {
    setProposal(null);
  };

  const confirmSplit = () => {
    const current = proposal;
    if (!current || splitting || !input.projectId || !input.modelSelection) return;
    if (current.segments.length === 0) {
      setProposal(null);
      return;
    }
    setSplitting(true);
    void launchMagicSplitSegments({
      environmentId: input.environmentId,
      creationSource: "web",
      projectId: input.projectId,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      segments: current.segments,
      startTurn: runStartTurn,
    })
      .then((result) => {
        setProposal(null);
        input.setPromptText(result.remainingDraftText);
        if (result.failedSegments.length === 0) {
          current.proceedSend();
        }
      })
      .finally(() => {
        setSplitting(false);
      });
  };

  const scheduleNewThreadLiveFill = (
    promptText: string,
    explicit: { readonly project?: boolean; readonly model?: boolean; readonly effort?: boolean },
  ) => {
    if (liveFillTimerRef.current !== null) {
      clearTimeout(liveFillTimerRef.current);
      liveFillTimerRef.current = null;
    }
    liveFillSeqRef.current += 1;

    if (
      !input.isLocalDraftThread ||
      !mcSettings.newThreadEnabled ||
      !canAssess ||
      !input.applyDraftFill ||
      shouldSkipMagicAssess(promptText, "new")
    ) {
      return;
    }

    const seq = liveFillSeqRef.current;
    liveFillTimerRef.current = setTimeout(() => {
      liveFillTimerRef.current = null;
      void runAssess({
        environmentId: input.environmentId,
        input: {
          text: promptText,
          target: {
            kind: "new",
            ...(input.projectId ? { projectId: input.projectId } : {}),
            ...(explicit.project ? { explicitProject: true } : {}),
            ...(explicit.model ? { explicitModel: true } : {}),
            ...(explicit.effort ? { explicitEffort: true } : {}),
          },
        },
      }).then((outcome) => {
        if (liveFillSeqRef.current !== seq) return;
        if (outcome._tag !== "Success" || outcome.value.outcome !== "propose") return;
        const merged = mergeDraftFillWithExplicitChoices(outcome.value.fill, explicit);
        if (merged) {
          input.applyDraftFill?.(merged);
        }
      });
    }, 900);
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
      if (liveFillTimerRef.current !== null) {
        clearTimeout(liveFillTimerRef.current);
        liveFillTimerRef.current = null;
      }
      liveFillSeqRef.current += 1;
    };
  }, [input.isLocalDraftThread, input.draftTarget, mcSettings.newThreadEnabled, canAssess]);

  return {
    assessing,
    splitting,
    proposal,
    interceptExistingThreadSend,
    cancelAssessingAndSend,
    confirmSendHere,
    confirmSplit,
    cancelProposal,
  };
}
