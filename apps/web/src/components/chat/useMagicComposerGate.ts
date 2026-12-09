import { useAtomValue } from "@effect/atom-react";
import {
  mergeDraftFillWithExplicitChoices,
  shouldSkipClientMagicAssess,
} from "@t3tools/client-runtime/state/magic-composer";
import {
  CommandId,
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
  MessageId,
  ThreadId,
  type EnvironmentId,
  type MagicComposerDraftFill,
  type MagicComposerSegment,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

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
  const runLaunchThread = useAtomCommand(magicComposerEnvironment.launchThread, {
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
      shouldSkipClientMagicAssess(promptText, "existing")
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
    const [first, ...rest] = current.segments;
    if (!first) {
      setProposal(null);
      return;
    }
    setSplitting(true);
    const projectId = input.projectId;
    const modelSelection = input.modelSelection;
    void Promise.all(
      rest.map((segment, index) => {
        const suffix = `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 10)}`;
        return runLaunchThread({
          environmentId: input.environmentId,
          input: {
            commandId: CommandId.make(`mc-cmd-${suffix}`),
            creationSource: "web",
            threadId: ThreadId.make(`mc-thr-${suffix}`),
            projectId,
            title: segment.title,
            generateTitle: true,
            modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId: MessageId.make(`mc-msg-${suffix}`),
              text: segment.text,
              attachments: [],
            },
          },
        });
      }),
    )
      .then(() => {
        setProposal(null);
        input.setPromptText(first.text);
        current.proceedSend();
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
      shouldSkipClientMagicAssess(promptText, "new")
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

  // Synchronizes pause-triggered live-fill with the external composerDraftStore.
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
    scheduleNewThreadLiveFill,
  };
}
