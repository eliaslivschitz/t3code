import { useAtomValue } from "@effect/atom-react";
import {
  isMagicAssessAnswer,
  magicModelRecommendations,
  magicRotationCacheKey,
} from "@t3tools/client-runtime/state/magic-composer";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MagicComposerModelRecommendation } from "@t3tools/contracts/magicComposer";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import { isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";
import { useEffect, useEffectEvent, useState } from "react";

import { magicComposerEnvironment } from "../../state/magicComposer";
import { useAtomCommand } from "../../state/use-atom-command";

const NO_RANKING: ReadonlyArray<MagicComposerModelRecommendation> = [];

/**
 * Magic Composer's model ranking for an open thread's draft, asked once when the picker opens.
 * The picker never waits on it, and a failed ask leaves the ranking empty.
 */
export function useExistingThreadMagicRanking(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftKey: string;
  readonly text: string;
  readonly hasAttachments: boolean;
  readonly wandOverride?: boolean;
  readonly settings: ServerSettings | undefined;
}): {
  readonly recommendations: ReadonlyArray<MagicComposerModelRecommendation>;
  readonly canAssess: boolean;
} {
  const [openedText] = useState(input.text);
  const canAssess = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(input.environmentId),
  );
  const assess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const isOn = isMagicComposerOn(input.settings?.magicComposer, "existing");
  const enabled = input.wandOverride ?? isOn;
  const dryRun = input.wandOverride === true && !isOn;
  const active =
    enabled && !input.hasAttachments && canAssess && !shouldSkipMagicAssess(openedText, "existing");
  // A changed rotation ranks the same text differently.
  const cacheKey = JSON.stringify([
    input.environmentId,
    input.threadId,
    input.draftKey,
    openedText,
    dryRun,
    magicRotationCacheKey(input.settings),
  ]);
  const [answer, setAnswer] = useState<{
    readonly key: string;
    readonly ranking: ReadonlyArray<MagicComposerModelRecommendation>;
  } | null>(null);
  const ask = useEffectEvent((signal: AbortSignal) =>
    assess(
      {
        environmentId: input.environmentId,
        input: {
          text: openedText,
          ...(dryRun ? { dryRun: true } : {}),
          target: { kind: "existing", threadId: input.threadId },
        },
      },
      { signal },
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server once per opened picker; the answer arrives after render
  useEffect(() => {
    if (!active || answer?.key === cacheKey) return;
    const controller = new AbortController();
    void ask(controller.signal).then((outcome) => {
      if (outcome._tag !== "Success") return;
      // A timeout or a disabled engine is not an answer; the next opening asks again.
      if (!isMagicAssessAnswer(outcome.value) || controller.signal.aborted) return;
      setAnswer({ key: cacheKey, ranking: magicModelRecommendations(outcome.value) });
    });
    return () => controller.abort();
  }, [active, answer?.key, cacheKey]);
  return {
    canAssess,
    recommendations: active ? (answer?.key === cacheKey ? answer.ranking : NO_RANKING) : NO_RANKING,
  };
}
