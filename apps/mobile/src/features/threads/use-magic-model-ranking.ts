import { useAtomValue } from "@effect/atom-react";
import {
  isMagicAssessAnswer,
  magicModelRecommendations,
  magicRotationCacheKey,
} from "@t3tools/client-runtime/state/magic-composer";
import type {
  EnvironmentId,
  MagicComposerModelRecommendation,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import { useEffect, useEffectEvent, useState } from "react";

import { magicComposerEnvironment } from "../../state/magicComposer";
import { useAtomCommand } from "../../state/use-atom-command";

const NO_RANKING: ReadonlyArray<MagicComposerModelRecommendation> = [];
const RANKING_CACHE_LIMIT = 24;
const rankingCache = new Map<string, ReadonlyArray<MagicComposerModelRecommendation>>();

function rememberRanking(key: string, ranking: ReadonlyArray<MagicComposerModelRecommendation>) {
  rankingCache.delete(key);
  rankingCache.set(key, ranking);
  for (const oldest of rankingCache.keys()) {
    if (rankingCache.size <= RANKING_CACHE_LIMIT) break;
    rankingCache.delete(oldest);
  }
}

/**
 * Magic Composer's model ranking for an open thread's draft, asked once when the picker opens.
 * The picker never waits on it, and a failed ask leaves the ranking empty.
 */
export function useExistingThreadMagicRanking(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly settings: ServerSettings | undefined;
}): ReadonlyArray<MagicComposerModelRecommendation> {
  const [openedText] = useState(input.text);
  const canAssess = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(input.environmentId),
  );
  const assess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const active =
    input.settings?.magicComposer.enabled === true &&
    canAssess &&
    !shouldSkipMagicAssess(openedText, "existing");
  // A changed rotation ranks the same text differently.
  const cacheKey = JSON.stringify([
    input.environmentId,
    input.threadId,
    openedText,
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
        input: { text: openedText, target: { kind: "existing", threadId: input.threadId } },
      },
      { signal },
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server once per opened picker; the answer arrives after render
  useEffect(() => {
    if (!active || rankingCache.has(cacheKey)) return;
    const controller = new AbortController();
    void ask(controller.signal).then((outcome) => {
      if (outcome._tag !== "Success") return;
      const ranking = magicModelRecommendations(outcome.value);
      // A timeout or a disabled engine is not an answer; the next opening asks again.
      if (isMagicAssessAnswer(outcome.value)) rememberRanking(cacheKey, ranking);
      if (!controller.signal.aborted) setAnswer({ key: cacheKey, ranking });
    });
    return () => controller.abort();
  }, [active, cacheKey]);
  if (!active) return NO_RANKING;
  return answer?.key === cacheKey ? answer.ranking : (rankingCache.get(cacheKey) ?? NO_RANKING);
}
