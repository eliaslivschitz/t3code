import { createContext } from "react";

/**
 * What the thread's own page has to know where it shares the screen with the composer: the system
 * tells it only that the app was touched and that a keyboard is open, not that either was its own.
 */
export interface ThreadPageSlot {
  /** The part of the last `windowMs` in which a touch can only have been one in the page. */
  readonly touchWindow: (windowMs: number) => number;
  /** Whether the open keyboard writes in the page. */
  readonly ownsKeyboard: () => boolean;
  /** The reader put the cursor in a field of the page. */
  readonly onFieldFocus: () => void;
}

/** `null` where the page has the screen to itself. */
export const ThreadPageSlotContext = createContext<ThreadPageSlot | null>(null);
