import type { ComposerRangeReplaceResult } from "../../native/T3ComposerEditor.types";

export interface ComposerRangeReplaceInput {
  readonly start: number;
  readonly end: number;
  readonly expected: string;
  readonly replacement: string;
}

type Replacer = (input: ComposerRangeReplaceInput) => Promise<ComposerRangeReplaceResult>;

const replacers = new Map<string, Replacer>();

export function registerComposerRangeReplacer(key: string, replacer: Replacer | null): void {
  if (replacer) replacers.set(key, replacer);
  else replacers.delete(key);
}

export function replaceComposerRange(
  key: string,
  input: ComposerRangeReplaceInput,
): Promise<ComposerRangeReplaceResult> {
  const replacer = replacers.get(key);
  if (!replacer) return Promise.resolve({ accepted: false, reason: "range" });
  return replacer(input);
}

export interface ComposerCorrectionUndo {
  readonly ownerKey: string;
  readonly resetGeneration: number;
  readonly correctionId: string;
  readonly run: () => Promise<boolean>;
}

let undo: ComposerCorrectionUndo | null = null;
const listeners = new Set<() => void>();

export function composerCorrectionUndo(): ComposerCorrectionUndo | null {
  return undo;
}

export function subscribeComposerCorrectionUndo(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setComposerCorrectionUndo(next: ComposerCorrectionUndo | null): void {
  undo = next;
  for (const listener of listeners) listener();
}

export function clearComposerCorrectionUndo(match?: {
  readonly ownerKey?: string | null;
  readonly correctionId?: string | null;
}): void {
  if (!undo) return;
  if (match?.ownerKey != null && undo.ownerKey !== match.ownerKey) return;
  if (match?.correctionId != null && undo.correctionId !== match.correctionId) return;
  setComposerCorrectionUndo(null);
}
