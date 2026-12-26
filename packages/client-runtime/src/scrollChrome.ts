/** Positive deltas move toward the end. A small reversal should not toggle the bars. */
export function createScrollChromeTracker() {
  let travel = 0;
  return {
    reset() {
      travel = 0;
    },
    move(deltaY: number): boolean | null {
      if (!Number.isFinite(deltaY) || deltaY === 0) return null;
      if (deltaY * travel < 0) travel = 0;
      travel += deltaY;
      if (Math.abs(travel) < 12) return null;
      travel = 0;
      return deltaY > 0;
    },
  };
}
