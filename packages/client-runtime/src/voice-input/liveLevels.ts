// oxlint-disable effecttsgo/global-timers -- A meter falls on the device's clock, outside an Effect runtime.
type Speaker = "user" | "model";

/** How long a level shows without a newer one, so a meter falls when its side goes quiet. */
const HOLD_MS = 240;

/** How loud each side of a call is now, from 0 to 1. Its own store, so only meters re-render. */
export type LiveLevels = ReturnType<typeof createLiveLevels>;

export function createLiveLevels() {
  let levels: Readonly<Record<Speaker, number>> = { user: 0, model: 0 };
  const falling: { [speaker in Speaker]?: ReturnType<typeof setTimeout> | undefined } = {};
  const listeners = new Set<() => void>();
  function show(speaker: Speaker, level: number) {
    if (levels[speaker] === level) return;
    levels = { ...levels, [speaker]: level };
    for (const listener of listeners) listener();
  }
  return {
    get: () => levels,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(speaker: Speaker, level: number) {
      clearTimeout(falling[speaker]);
      falling[speaker] = level > 0 ? setTimeout(() => show(speaker, 0), HOLD_MS) : undefined;
      show(speaker, level);
    },
  };
}
