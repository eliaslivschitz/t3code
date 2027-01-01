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
 * and the end by the same amount, which is no travel; text arriving below moves the end alone. When
 * the reader moves too, the reading closest to the frame before tells them apart.
 */
export function readerTravel(from: ScrollPosition, to: ScrollPosition, lastTravel: number) {
  "worklet";
  const moved = to.offset - from.offset;
  if (moved === 0) return 0;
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

/**
 * `rideScroll` for a conversation. Its reader starts at the end and scrolls up to read, so the bars
 * leave toward older messages and return toward the newest.
 */
export function rideConversation(
  out: number,
  size: number,
  travel: number,
  position: ScrollPosition,
) {
  "worklet";
  return rideScroll(out, size, -travel, position);
}

/** Whether bars left half way out finish leaving. They return where the ends leave no room. */
export function restsOut(out: number, size: number, position: ScrollPosition) {
  "worklet";
  return out > size / 2 && Math.min(position.offset, position.end - position.offset) >= size;
}

/**
 * Which way the reader is going: negative toward the start, 0 when unknown. It holds a few pixels,
 * so the slip of a lifting finger does not turn it around and a real reversal does.
 */
export function readerHeading(heading: number, travel: number) {
  "worklet";
  return Math.max(-4, Math.min(4, heading + travel));
}

/** `restsOut` for a conversation, where the bars finish the way the reader was going. */
export function conversationRestsOut(
  out: number,
  size: number,
  heading: number,
  position: ScrollPosition,
) {
  "worklet";
  if (heading === 0) return restsOut(out, size, position);
  return heading < 0 && Math.min(position.offset, position.end - position.offset) >= size;
}

/**
 * Whether the reader of a conversation is in its history, where the composer is compact. It starts
 * once the bars are away and ends as they come back or at the newest message. The bars also come
 * back at the oldest message, which is still history. Without a heading nothing but the end counts,
 * so new text and a resize leave it alone.
 */
export function readsHistory(
  reading: boolean,
  out: number,
  size: number,
  heading: number,
  position: ScrollPosition,
) {
  "worklet";
  if (position.end - position.offset <= size / 2) return false;
  if (heading < 0) return reading || (size > 0 && out >= size);
  if (heading > 0 && out <= 0 && position.offset >= size) return false;
  return reading;
}
