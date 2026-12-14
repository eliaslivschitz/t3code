import { useAtomValue } from "@effect/atom-react";
import {
  isMagicAssessAnswer,
  magicModelRecommendations,
  magicRotationCacheKey,
} from "@t3tools/client-runtime/state/magic-composer";
import type {
  EnvironmentId,
  MagicComposerAssessResult,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import { Atom } from "effect/reactivity";
import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";

import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Where the composer's model picker reads a Magic Composer ranking from. */
export interface MagicRankingSource {
  readonly environmentId: EnvironmentId;
  readonly composerTarget: ComposerThreadTarget;
  /** A server thread asks Magic Composer when the picker opens; a draft reuses its live-fill answer. */
  readonly threadId: ThreadId | null;
}

const REMEMBERED_RESULTS = 16;

const useMagicAssessResults = create<{
  readonly results: ReadonlyMap<string, MagicComposerAssessResult>;
}>(() => ({ results: new Map() }));
const pendingKeys = new Set<string>();

function resultKey(
  environmentId: EnvironmentId,
  target: ComposerThreadTarget,
  text: string,
  settings: ServerSettings | null | undefined,
) {
  return JSON.stringify([
    environmentId,
    composerTargetKey(target),
    text,
    magicRotationCacheKey(settings),
  ]);
}

function remember(key: string, result: MagicComposerAssessResult) {
  if (!isMagicAssessAnswer(result)) return;
  useMagicAssessResults.setState(({ results }) => {
    const next = new Map(results);
    next.delete(key);
    next.set(key, result);
    for (const oldest of next.keys()) {
      if (next.size <= REMEMBERED_RESULTS) break;
      next.delete(oldest);
    }
    return { results: next };
  });
}

/** Keeps an assess answer for its exact prompt, so the picker and send never ask twice. */
export function rememberMagicAssessResult(
  environmentId: EnvironmentId,
  target: ComposerThreadTarget,
  text: string,
  settings: ServerSettings | null | undefined,
  result: MagicComposerAssessResult,
) {
  remember(resultKey(environmentId, target, text, settings), result);
}

export function readMagicAssessResult(
  environmentId: EnvironmentId,
  target: ComposerThreadTarget,
  text: string,
  settings: ServerSettings | null | undefined,
): MagicComposerAssessResult | undefined {
  return useMagicAssessResults
    .getState()
    .results.get(resultKey(environmentId, target, text, settings));
}

const noSettingsAtom = Atom.make<ServerSettings | null>(null);
const noPermissionAtom = Atom.make(false);

/** Magic Composer's ranked models for the composer's current prompt, best first. */
export function useMagicModelRecommendations(source: MagicRankingSource | undefined) {
  const text = useComposerDraftStore((state) =>
    source ? (state.getComposerDraft(source.composerTarget)?.prompt ?? "") : "",
  );
  const settings = useAtomValue(
    source ? serverEnvironment.settingsValueAtom(source.environmentId) : noSettingsAtom,
  );
  const canAssess = useAtomValue(
    source
      ? magicComposerEnvironment.assess.permissionAtom(source.environmentId)
      : noPermissionAtom,
  );
  const key = source
    ? resultKey(source.environmentId, source.composerTarget, text, settings)
    : null;
  const result = useMagicAssessResults((state) =>
    key === null ? undefined : state.results.get(key),
  );
  const runAssess = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const threadId = source?.threadId ?? null;
  // A draft's ranking comes from live fill, which runs only while new-thread assist is on.
  const enabled =
    threadId !== null
      ? settings?.magicComposer.enabled === true
      : settings?.magicComposer.newThreadEnabled === true;
  const shouldAssess =
    source !== undefined &&
    threadId !== null &&
    result === undefined &&
    enabled &&
    canAssess &&
    !shouldSkipMagicAssess(text, "existing");

  const assess = useEffectEvent((requestKey: string) => {
    if (!source || threadId === null || pendingKeys.has(requestKey)) return;
    pendingKeys.add(requestKey);
    void runAssess({
      environmentId: source.environmentId,
      input: { text, target: { kind: "existing", threadId } },
    }).then((outcome) => {
      pendingKeys.delete(requestKey);
      // Kept under the prompt it answers, so a reply for older text never ranks the current one.
      if (outcome._tag === "Success") remember(requestKey, outcome.value);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server once per open picker and prompt; clicks, keybindings and the palette all open the picker
  useEffect(() => {
    if (shouldAssess && key !== null) assess(key);
  }, [shouldAssess, key]);

  return enabled && canAssess ? magicModelRecommendations(result) : [];
}
