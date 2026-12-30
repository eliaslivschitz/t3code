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

/** Where a scroller stands, in pixels from its start. `end` is the furthest it can scroll. */
export interface ScrollPosition {
  readonly offset: number;
  readonly end: number;
}

/**
 * How far the reader scrolled between two frames. Rows measured above the viewport push the offset
 * and the end by the same amount, which is no travel; text arriving below moves the end alone. The
 * reading closest to the frame before tells them apart.
 */
export function readerTravel(from: ScrollPosition, to: ScrollPosition, lastTravel: number) {
  "worklet";
  const moved = to.offset - from.offset;
  const anchored = moved - (to.end - from.end);
  return Math.abs(anchored - lastTravel) < Math.abs(moved - lastTravel) ? anchored : moved;
}

/**
 * Pixels a bar has left the screen by. It rides the content one to one, up to its own size, and is
 * always back in place at both ends: without that, leaving the start or the end shows a gap.
 */
export function rideScroll(out: number, size: number, travel: number, position: ScrollPosition) {
  "worklet";
  return Math.max(0, Math.min(out + travel, size, position.offset, position.end - position.offset));
}

/** Whether bars left half way out finish leaving. They return where the ends leave no room. */
export function restsOut(out: number, size: number, position: ScrollPosition) {
  "worklet";
  return out > size / 2 && Math.min(position.offset, position.end - position.offset) >= size;
}
