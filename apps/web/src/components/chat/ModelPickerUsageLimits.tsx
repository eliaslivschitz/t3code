import { useAtomValue } from "@effect/atom-react";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  collectLimitAccounts,
  collectLimitPools,
  pickerProviderLimitWindows,
  usageLimitDisplayPercent,
  type LimitPool,
  type LimitPoolWindow,
  type PickerProviderLimitWindows,
} from "@t3tools/shared/usageLimits";
import { cursorUsageWindowDetails, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { TicketIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { barColor } from "../usage/UsageLimits";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { limitTone } from "./ThreadDetailsUsage";
import { nextPoolReset } from "./ThreadDetailsUsage.logic";

export interface ModelPickerUsagePool {
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly accentColor: string | undefined;
  readonly pool: LimitPool;
  readonly limits: PickerProviderLimitWindows;
}

/** Pooled subscription limits for the picker's environment, indexed by provider driver. */
export function useModelPickerUsagePools(environmentId: EnvironmentId | null): {
  readonly now: number;
  readonly poolsByDriver: ReadonlyMap<ProviderDriverKind, ModelPickerUsagePool>;
} {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  // The listed models run on the picker's environment, so its accounts are the ones they spend.
  const own = environmentId === null ? undefined : presentations.get(environmentId);
  const scoped =
    environmentId === null
      ? presentations
      : new Map(own === undefined ? [] : [[environmentId, own] as const]);
  const poolsByDriver = new Map<ProviderDriverKind, ModelPickerUsagePool>();
  for (const pool of collectLimitPools(collectLimitAccounts(scoped), now)) {
    const limits = pickerProviderLimitWindows(pool);
    if (!limits) continue;
    poolsByDriver.set(pool.driver, {
      driver: pool.driver,
      label: providerClients.get(pool.driver)?.label ?? String(pool.driver),
      accentColor: pool.accounts.find((account) => account.accentColor)?.accentColor,
      pool,
      limits,
    });
  }
  return { now, poolsByDriver };
}

function PickerUsageBar(props: {
  readonly window: LimitPoolWindow;
  readonly driver: ProviderDriverKind;
  readonly accentColor: string | undefined;
  readonly label: string | null;
  readonly tooltipTitle?: string;
  readonly now: number;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const left = props.window.remainingPercent;
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const tone = limitTone(left);
  const color = normalizeProviderAccentColor(props.accentColor) ?? barColor(props.driver);
  const tick =
    props.window.paceRemainingPercent === null
      ? null
      : Math.min(
          Math.max(usageLimitDisplayPercent(props.window.paceRemainingPercent, showUsed), 2),
          98,
        );
  const next = nextPoolReset(props.window, props.now);
  const reset = next ? formatResetsIn(next.member.window, props.now, m, "refill") : null;
  const resetFull = next ? formatResetsIn(next.member.window, props.now, m, "full") : null;
  const quotaText = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`;
  const compact = props.compact === true;
  const summary = [props.tooltipTitle ?? props.label, quotaText, resetFull]
    .filter(Boolean)
    .join(", ");

  const content = (
    <>
      <div aria-hidden className="pointer-events-none absolute inset-0">
        {displayed > 0 ? (
          <div
            className={cn(
              "absolute inset-y-0 left-0",
              tone === "error"
                ? "bg-error/30"
                : tone === "warning"
                  ? "bg-warning/30"
                  : "opacity-35",
            )}
            style={{
              width: `${displayed}%`,
              ...(tone === null ? { backgroundColor: color } : {}),
            }}
          />
        ) : null}
        {tick !== null ? (
          <span
            className="absolute inset-y-0 w-px -translate-x-1/2 bg-foreground/25"
            style={{ left: `${tick}%` }}
          />
        ) : null}
      </div>
      <div
        aria-hidden
        className={cn(
          "relative flex h-full min-w-0 items-center gap-2",
          compact ? "px-1.5 text-2xs" : "px-2 text-xs",
        )}
      >
        {props.label ? (
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              compact ? "text-muted-foreground" : "font-medium text-foreground",
            )}
          >
            {props.label}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <span
          className={cn(
            "shrink-0 font-semibold tabular-nums",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {quotaText}
        </span>
        {reset ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
            {next?.member.window.creditExpiresAt ? <TicketIcon className="size-3" /> : null}
            {reset}
          </span>
        ) : null}
      </div>
    </>
  );

  const barClassName = cn(
    "relative min-w-0 flex-1 overflow-hidden bg-foreground/[0.06] dark:bg-foreground/[0.08]",
    compact ? "h-5 rounded-sm" : "h-6 rounded-md",
  );

  if (compact) {
    return (
      <div role="img" aria-label={summary} className={barClassName}>
        {content}
      </div>
    );
  }

  return (
    <SharedTooltipTrigger
      render={<div role="img" aria-label={summary} className={barClassName} />}
      label={
        <div className="flex flex-col gap-0.5">
          <span className="text-foreground">
            {[props.tooltipTitle ?? props.label, quotaText].filter(Boolean).join(" · ")}
          </span>
          {resetFull ? <span className="text-muted-foreground">{resetFull}</span> : null}
        </div>
      }
    >
      {content}
    </SharedTooltipTrigger>
  );
}

/**
 * One Usage-Limits-style summary bar per provider shown in the model list, stretching from the
 * provider logo to the trailing edge. Model-specific windows appear under their own model rows.
 */
export function ModelPickerUsageLimits(props: {
  readonly drivers: ReadonlyArray<ProviderDriverKind>;
  readonly poolsByDriver: ReadonlyMap<ProviderDriverKind, ModelPickerUsagePool>;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const groups = props.drivers.flatMap((driver) => {
    const entry = props.poolsByDriver.get(driver);
    return entry ? [entry] : [];
  });
  if (groups.length === 0) return null;

  return (
    <ul
      aria-label={gt`Usage limits`}
      className="flex max-h-24 shrink-0 flex-col gap-1 overflow-y-auto px-3 pt-2"
    >
      {groups.map((group) => {
        const details =
          group.driver === "cursor"
            ? cursorUsageWindowDetails(group.limits.summary.id, group.pool, m)
            : undefined;
        const windowLabel = details ? details.label : group.limits.summary.label;
        return (
          <li key={group.driver} className="flex min-w-0 items-center gap-2">
            <ProviderInstanceIcon
              driverKind={group.driver}
              displayName={group.label}
              showBadge={false}
              size="compact"
              className="shrink-0"
            />
            <PickerUsageBar
              window={group.limits.summary}
              driver={group.driver}
              accentColor={group.accentColor}
              label={group.label}
              tooltipTitle={windowLabel ? `${group.label} · ${windowLabel}` : group.label}
              now={props.now}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Slim bar rendered beneath a model row whose quota bucket differs from its provider header. */
export function ModelPickerModelLimitBar(props: {
  readonly pool: ModelPickerUsagePool;
  readonly window: LimitPoolWindow;
  readonly now: number;
}) {
  const m = useMessages();
  const details =
    props.pool.driver === "cursor"
      ? cursorUsageWindowDetails(props.window.id, props.pool.pool, m)
      : undefined;
  const label = details ? details.label : props.window.label;
  return (
    <PickerUsageBar
      compact
      window={props.window}
      driver={props.pool.driver}
      accentColor={props.pool.accentColor}
      label={label}
      now={props.now}
    />
  );
}
