import { createLiveTimers, layerLiveClock } from "@t3tools/client-runtime/voice-input";

const timers = createLiveTimers(() => performance.now());

/** Android stops JavaScript timers off screen, so a call runs what is due on each microphone frame. */
export const runDueTimers = timers.tick;

export const layer = layerLiveClock(timers);
