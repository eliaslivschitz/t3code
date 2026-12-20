import type { MagicComposerModelRecommendation } from "@t3tools/contracts";
import {
  magicComposerSessionDisplay,
  type MagicComposerSessionSnapshot,
} from "@t3tools/client-runtime/state/magic-composer-session";
import { createMagicComposerEnvironmentAtoms } from "@t3tools/client-runtime/state/magic-composer";
export {
  createMagicComposerSession,
  magicComposerRemainingDraft,
  magicComposerSessionDisplay,
} from "@t3tools/client-runtime/state/magic-composer-session";
export type {
  MagicComposerSessionIdentity,
  MagicComposerSessionInput,
  MagicComposerSessionSnapshot,
} from "@t3tools/client-runtime/state/magic-composer-session";
export {
  createMagicLiveFillController,
  type MagicLiveFillScheduleInput,
} from "@t3tools/client-runtime/state/magic-composer";
export type { MagicComposerDeliveryOutcome } from "@t3tools/client-runtime/state/magic-composer";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const magicComposerEnvironment = createMagicComposerEnvironmentAtoms(connectionAtomRuntime);

export interface MagicComposerPickerStatus {
  readonly status: MagicComposerSessionSnapshot["status"];
  readonly enabled: boolean;
  readonly elapsedMs?: number;
  readonly alternatives?: ReadonlyArray<MagicComposerModelRecommendation>;
}

const alternativesKey = (
  alternatives: ReadonlyArray<MagicComposerModelRecommendation> | undefined,
): string =>
  alternatives
    ?.map(
      ({ modelSelection, probability }) =>
        `${modelSelection.instanceId}:${modelSelection.model}:${probability}`,
    )
    .join("|") ?? "";

const pickerStatuses = new Map<string, MagicComposerPickerStatus>();
const pickerListeners = new Map<string, Set<() => void>>();

export function readMagicComposerPickerStatus(key: string): MagicComposerPickerStatus | undefined {
  return pickerStatuses.get(key);
}

export function subscribeMagicComposerPickerStatus(key: string, listener: () => void): () => void {
  let listeners = pickerListeners.get(key);
  if (!listeners) pickerListeners.set(key, (listeners = new Set()));
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners?.size === 0) pickerListeners.delete(key);
  };
}

export function publishMagicComposerPickerStatus(
  key: string,
  snapshot: MagicComposerSessionSnapshot,
  enabled: boolean,
): void {
  const elapsedMs = snapshot.status === "idle" ? undefined : snapshot.events.at(-1)?.elapsedMs;
  const alternatives = magicComposerSessionDisplay(snapshot).alternatives;
  const next = {
    status: snapshot.status,
    enabled,
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(alternatives.length > 0 ? { alternatives } : {}),
  } satisfies MagicComposerPickerStatus;
  const previous = pickerStatuses.get(key);
  if (
    previous?.status === next.status &&
    previous.enabled === next.enabled &&
    previous.elapsedMs === next.elapsedMs &&
    alternativesKey(previous.alternatives) === alternativesKey(next.alternatives)
  )
    return;
  pickerStatuses.set(key, next);
  for (const listener of pickerListeners.get(key) ?? []) listener();
}

export function clearMagicComposerPickerStatus(key: string): void {
  if (!pickerStatuses.delete(key)) return;
  for (const listener of pickerListeners.get(key) ?? []) listener();
}
