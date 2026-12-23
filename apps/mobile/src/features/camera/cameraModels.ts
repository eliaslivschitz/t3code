const listeners = new Set<() => void>();

/** Android does not tell when a model has come or gone, so whoever downloads or deletes one does. */
export function notifyCameraModelsChanged() {
  for (const listener of listeners) listener();
}

export function onCameraModelsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
