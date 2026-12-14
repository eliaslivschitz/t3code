import type { EnvironmentId, ServerConfig, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitPool,
} from "@t3tools/shared/usageLimits";

/** One limit window as the model picker shows it: a bar with its share and next reset. */
export interface PickerLimitLine {
  readonly id: string;
  readonly label: string;
  readonly remainingPercent: number;
  /** Time left in the window as a percent, where an even burn would be; null without a clock. */
  readonly paceRemainingPercent: number | null;
  /** The pooled window whose reset comes next, for its countdown. */
  readonly resetWindow: ServerProviderUsageWindow | null;
}

/** A provider's limits in the Usage screen's window order, the first one its primary window. */
export interface PickerLimitPool {
  readonly driver: LimitPool["driver"];
  readonly accentColor: string | undefined;
  readonly lines: ReadonlyArray<PickerLimitLine>;
}

export function pickerLimitPools(
  pools: ReadonlyArray<LimitPool>,
  now: number,
): ReadonlyMap<string, PickerLimitPool> {
  const byDriver = new Map<string, PickerLimitPool>();
  for (const pool of pools) {
    const lines = displayLimitWindows(pool).map((window): PickerLimitLine => ({
      id: `${window.kind}:${window.id}`,
      label: window.label,
      remainingPercent: window.remainingPercent,
      paceRemainingPercent: window.paceRemainingPercent,
      resetWindow: window.resets.find((reset) => reset.at > now)?.member.window ?? null,
    }));
    if (lines.length === 0) continue;
    byDriver.set(pool.driver, {
      driver: pool.driver,
      accentColor: pool.accounts.find((account) => account.accentColor)?.accentColor,
      lines,
    });
  }
  return byDriver;
}

/**
 * At most `max` lines for a list that mixes providers: the primary window, then the most
 * constrained of the rest, still in window order.
 */
export function compactLimitLines(
  lines: ReadonlyArray<PickerLimitLine>,
  max: number,
): ReadonlyArray<PickerLimitLine> {
  if (lines.length <= max) return lines;
  const [primary, ...rest] = lines;
  const kept = new Set(
    [...rest].sort((a, b) => a.remainingPercent - b.remainingPercent).slice(0, max - 1),
  );
  return [primary!, ...rest.filter((line) => kept.has(line))];
}

// A config is replaced, never changed, so its limits are pooled once per sheet opening.
const poolsByConfig = new WeakMap<
  ServerConfig,
  {
    readonly environmentId: EnvironmentId;
    readonly now: number;
    readonly pools: ReadonlyMap<string, PickerLimitPool>;
  }
>();
const NO_POOLS: ReadonlyMap<string, PickerLimitPool> = new Map();

/** The environment's subscription limits by driver, pooled as the Usage screen pools them. */
export function environmentPickerLimits(
  config: ServerConfig | null,
  environmentId: EnvironmentId | null,
  now: number,
): ReadonlyMap<string, PickerLimitPool> {
  if (config === null || environmentId === null) return NO_POOLS;
  const cached = poolsByConfig.get(config);
  if (cached?.environmentId === environmentId && cached.now === now) return cached.pools;
  const accounts = collectLimitAccounts(
    new Map([[environmentId, { entry: { target: { label: "" } }, serverConfig: config }]]),
  );
  const pools = pickerLimitPools(collectLimitPools(accounts, now), now);
  poolsByConfig.set(config, { environmentId, now, pools });
  return pools;
}
