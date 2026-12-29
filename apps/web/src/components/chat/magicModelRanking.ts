import { useAtomValue } from "@effect/atom-react";
import {
  magicComposerSettingsFor,
  magicModelRecommendations,
  magicRotationCacheKey,
} from "@t3tools/client-runtime/state/magic-composer";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MagicComposerAssessResult } from "@t3tools/contracts/magicComposer";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";

import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore";
import { magicComposerEnvironment } from "../../state/magicComposer";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Where the composer's model picker reads a Magic Composer ranking from. */
export interface MagicRankingSource {
  readonly environmentId: EnvironmentId;
  readonly composerTarget: ComposerThreadTarget;
  /** A server thread asks Magic Composer when the picker opens; a draft reuses its live-fill answer. */
  readonly threadId: ThreadId | null;
  readonly enabled: boolean;
  readonly dryRun: boolean;
}

const REMEMBERED_RESULTS = 16;

const useMagicAssessResults = create<{
  readonly results: ReadonlyMap<string, ReturnType<typeof magicModelRecommendations>>;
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
  const recommendations = magicModelRecommendations(result);
  useMagicAssessResults.setState(({ results }) => {
    const next = new Map(results);
    next.delete(key);
    next.set(key, recommendations);
    for (const oldest of next.keys()) {
      if (next.size <= REMEMBERED_RESULTS) break;
      next.delete(oldest);
    }
    return { results: next };
  });
}

/** Keeps only model recommendations for the exact prompt while its picker is open. */
export function rememberMagicAssessResult(
  environmentId: EnvironmentId,
  target: ComposerThreadTarget,
  text: string,
  settings: ServerSettings | null | undefined,
  result: MagicComposerAssessResult,
) {
  remember(resultKey(environmentId, target, text, settings), result);
}

const noConfigAtom = Atom.make<ServerConfig | null>(null);
const noPermissionAtom = Atom.make(false);

/** The settings with the Magic Composer rules of the chat, or of the project a draft starts in. */
function useMagicSettings(source: MagicRankingSource | undefined) {
  const config = useAtomValue(
    source ? serverEnvironment.configValueAtom(source.environmentId) : noConfigAtom,
  );
  const thread = useQuietThreadShell(
    source && source.threadId !== null
      ? { environmentId: source.environmentId, threadId: source.threadId }
      : null,
  );
  const draftProjectId = useComposerDraftStore((state) =>
    source && source.threadId === null
      ? state.getDraftThread(source.composerTarget)?.projectId
      : undefined,
  );
  return magicComposerSettingsFor(config, {
    projectId: thread?.projectId ?? draftProjectId,
    threadOverride: thread?.magicComposerOverride,
  });
}

/** Magic Composer's ranked models for the composer's current prompt, best first. */
export function useMagicModelRecommendations(source: MagicRankingSource | undefined) {
  const text = useComposerDraftStore((state) =>
    source ? (state.getComposerDraft(source.composerTarget)?.prompt ?? "") : "",
  );
  const settings = useMagicSettings(source);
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
  const enabled = source?.enabled === true;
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
      input: {
        text,
        target: { kind: "existing", threadId },
        ...(source.dryRun ? { dryRun: true } : {}),
      },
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

  return { settings, recommendations: enabled && canAssess ? (result ?? []) : [] };
}
