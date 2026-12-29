import type { Wakeups } from "@t3tools/client-runtime/connection";
import * as Atom from "effect/reactivity/Atom";

const MOBILE_MIN_BACKGROUND_FOR_WAKEUP_MS = 1_000;
const MOBILE_LONG_BACKGROUND_AFTER_MS = 10_000;

export type MobileApplicationActiveWakeup = Extract<
  Wakeups.ConnectionWakeup,
  "application-active-probe" | "application-active-long" | "application-active-held"
>;

/** Counts classified foreground wakeups that also probe the connection supervisors. */
export const mobileForegroundWakeupsAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-foreground-wakeups"),
);

export function mobileApplicationActiveWakeup(
  backgroundedAtMs: number | null,
  activeAtMs: number,
  syncHeld = false,
): MobileApplicationActiveWakeup | null {
  // iOS goes inactive without suspending for Control Center, alerts, and the app switcher.
  if (backgroundedAtMs === null) return null;
  const elapsedMs = activeAtMs - backgroundedAtMs;
  // Brief Android permission/system overlays background the app for <1s without suspending sockets.
  if (elapsedMs < MOBILE_MIN_BACKGROUND_FOR_WAKEUP_MS) return null;
  // Timers kept running, so the shell did not miss the events a suspension would drop.
  if (syncHeld) return "application-active-held";
  return elapsedMs >= MOBILE_LONG_BACKGROUND_AFTER_MS
    ? "application-active-long"
    : "application-active-probe";
}
