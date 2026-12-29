import type { Native } from "./native.ts";

/** What the phone tells about itself at one moment. Each part is left out where it does not know. */
export interface PowerReading {
  readonly at: number;
  /** As Android counts it: 0 is cool, 3 is severe, 6 is about to shut down. */
  readonly thermalStatus?: number;
  /** The heat expected in ten seconds; from 1 the phone slows itself down. */
  readonly thermalHeadroom?: number;
  readonly batteryPercent?: number;
  /** Negative while the battery empties on most phones, positive on some. */
  readonly batteryCurrentMicroAmps?: number;
  readonly chargeCounterMicroAmpHours?: number;
  readonly batteryTempDeciC?: number;
  /** On a charger, also when the battery is full. The current then says nothing about the work. */
  readonly charging?: boolean;
}
/** Undefined where nobody can tell: a browser, a computer, an iPhone and an older T3Code+. */
export async function readPower(
  native: Pick<Native, "power"> | undefined,
): Promise<PowerReading | undefined> {
  const told = await native?.power().catch(() => undefined);
  return told && { ...told, at: Date.now() };
}
