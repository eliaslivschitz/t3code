import { useAtomValue } from "@effect/atom-react";
import {
  createMagicComposerEnvironmentAtoms,
  isMagicAssessAnswer,
  magicModelRecommendations,
} from "@t3tools/client-runtime/state/magic-composer";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { MagicComposerModelRecommendation } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import type { MagicAssessRequest } from "../features/modelPicker/magicPicks.ts";
import { appAtomRegistry } from "./registry.ts";

export const magicComposerEnvironment = createMagicComposerEnvironmentAtoms(connectionAtomRuntime);

type Ranking = ReadonlyArray<MagicComposerModelRecommendation> | "pending";

const NO_RECOMMENDATIONS: ReadonlyArray<MagicComposerModelRecommendation> = [];
/** Enough for switching between a few threads' pickers without asking the model again. */
const RANKINGS_KEPT = 16;

/** Magic Composer's model ranking per assessed draft (`MagicAssessRequest.key`), oldest first. */
const rankingsAtom = Atom.make<ReadonlyMap<string, Ranking>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:magic-model-rankings"),
);

function setRanking(key: string, ranking: Ranking | null): void {
  const next = new Map(appAtomRegistry.get(rankingsAtom));
  next.delete(key);
  if (ranking !== null) next.set(key, ranking);
  for (const oldest of next.keys()) {
    if (next.size <= RANKINGS_KEPT) break;
    next.delete(oldest);
  }
  appAtomRegistry.set(rankingsAtom, next);
}

/**
 * Asks Magic Composer once to rank models for the draft; a ranking already held or on its way
 * is reused. A failed call or a non-answer (timeout, engine not configured) keeps nothing, so
 * the next opening asks again.
 */
export function requestMagicRanking(request: MagicAssessRequest): void {
  if (appAtomRegistry.get(rankingsAtom).has(request.key)) return;
  if (!appAtomRegistry.get(magicComposerEnvironment.assess.permissionAtom(request.environmentId))) {
    return;
  }
  setRanking(request.key, "pending");
  void runAtomCommand(
    appAtomRegistry,
    magicComposerEnvironment.assess,
    { environmentId: request.environmentId, input: request.input },
    { reportFailure: false },
  ).then((result) => {
    if (appAtomRegistry.get(rankingsAtom).get(request.key) !== "pending") return;
    setRanking(
      request.key,
      result._tag === "Success" && isMagicAssessAnswer(result.value)
        ? magicModelRecommendations(result.value)
        : null,
    );
  });
}

/** Whether `key`'s ranking was already answered, as opposed to never asked or on its way. */
export function readMagicRankingReady(key: string): boolean {
  const ranking = appAtomRegistry.get(rankingsAtom).get(key);
  return ranking !== undefined && ranking !== "pending" && ranking.length > 0;
}

/** The ranking held for `key`, best first; empty while it is on its way or when there is none. */
export function useMagicRanking(
  key: string | null,
): ReadonlyArray<MagicComposerModelRecommendation> {
  return useAtomValue(rankingsAtom, (rankings) => {
    const ranking = key === null ? undefined : rankings.get(key);
    return ranking === undefined || ranking === "pending" ? NO_RECOMMENDATIONS : ranking;
  });
}
