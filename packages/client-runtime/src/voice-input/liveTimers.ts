// oxlint-disable effecttsgo/global-timers -- A live call's clock follows its socket and microphone, outside an Effect runtime.
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const MAX_TIMER_MS = 2 ** 31 - 1;

export type LiveTimers = ReturnType<typeof createLiveTimers>;

/**
 * Timers for a running call. Android stops JavaScript timers once the app leaves the screen, but
 * microphone frames keep arriving, so `tick` on each frame runs whatever is already due.
 */
export function createLiveTimers(now: () => number) {
  const pending = new Map<ReturnType<typeof setTimeout>, { at: number; run: () => void }>();
  function fire(timer: ReturnType<typeof setTimeout>) {
    const entry = pending.get(timer);
    clearTimeout(timer);
    if (pending.delete(timer)) entry?.run();
  }
  return {
    /** Runs `run` once after `ms`. Returns a cancel function. */
    after(ms: number, run: () => void): () => void {
      const timer = setTimeout(() => fire(timer), ms);
      pending.set(timer, { at: now() + ms, run });
      return () => {
        clearTimeout(timer);
        pending.delete(timer);
      };
    },
    tick() {
      if (pending.size === 0) return;
      const time = now();
      const due = [...pending].filter(([, { at }]) => at <= time);
      for (const [timer] of due) fire(timer);
    },
    clear() {
      for (const timer of pending.keys()) clearTimeout(timer);
      pending.clear();
    },
  };
}

/** A clock whose sleeps also end on `tick`, for work that has to go on off screen with the call. */
export const layerLiveClock = (timers: LiveTimers) =>
  Layer.effect(
    Clock.Clock,
    Effect.map(Clock.Clock, (clock): Clock.Clock =>
      Object.create(clock, {
        sleep: {
          value: (duration: Duration.Duration) => {
            const ms = Duration.toMillis(duration);
            if (ms <= 0 || ms > MAX_TIMER_MS) return clock.sleep(duration);
            return Effect.callback<void>((resume) =>
              Effect.sync(timers.after(ms, () => resume(Effect.void))),
            );
          },
        },
      }),
    ),
  );
