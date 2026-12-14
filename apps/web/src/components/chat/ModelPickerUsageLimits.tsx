import { useAtomValue } from "@effect/atom-react";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  usageLimitDisplayPercent,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { limitTone, UsageBar } from "./ThreadDetailsUsage";
import { nextPoolReset } from "./ThreadDetailsUsage.logic";

/**
 * Subscription limits for the providers a model list shows, one line per window: icon and name,
 * bar, percent and time to reset. One provider lists every window, tightest first; a list that
 * mixes providers keeps each to its tightest window. Providers without limits add nothing.
 */
export function ModelPickerUsageLimits(props: {
  environmentId: EnvironmentId | null;
  drivers: ReadonlyArray<ProviderDriverKind>;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  // The listed models run on the picker's environment, so its accounts are the ones they spend.
  const own = props.environmentId === null ? undefined : presentations.get(props.environmentId);
  const scoped =
    props.environmentId === null
      ? presentations
      : new Map(own === undefined ? [] : [[props.environmentId, own] as const]);
  const pools = collectLimitPools(collectLimitAccounts(scoped), now);
  const headlineOnly = props.drivers.length > 1;
  const groups = props.drivers.flatMap((driver) => {
    const pool = pools.find((candidate) => candidate.driver === driver);
    if (!pool) return [];
    const windows = displayLimitWindows(pool).toSorted(
      (left, right) => left.remainingPercent - right.remainingPercent,
    );
    if (windows.length === 0) return [];
    return [
      {
        driver,
        label: providerClients.get(driver)?.label ?? String(driver),
        windows: headlineOnly ? windows.slice(0, 1) : windows,
      },
    ];
  });
  if (groups.length === 0) return null;

  const line = (group: (typeof groups)[number], window: LimitPoolWindow, headline: boolean) => {
    const left = window.remainingPercent;
    const displayed = usageLimitDisplayPercent(left, showUsed);
    const tone = limitTone(left);
    const next = nextPoolReset(window, now);
    const reset = next ? formatResetsIn(next.member.window, now, m, "refill") : null;
    const summary = [
      `${group.label} ${window.label}`,
      showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`,
      reset,
    ]
      .filter(Boolean)
      .join(", ");
    return (
      <li
        key={`${group.driver}:${window.kind}:${window.id}`}
        className="col-span-4 grid h-5 grid-cols-subgrid items-center"
      >
        <span className="sr-only">{summary}</span>
        {headline ? (
          <span aria-hidden className="flex min-w-0 items-center gap-1.5">
            <ProviderInstanceIcon
              driverKind={group.driver}
              displayName={group.label}
              showBadge={false}
              size="compact"
            />
            <span className="max-w-24 shrink-0 truncate font-medium text-foreground">
              {group.label}
            </span>
            <span className="min-w-0 truncate text-muted-foreground">{window.label}</span>
          </span>
        ) : (
          // Indented past the icon, so the window reads as part of the provider above it.
          <span aria-hidden className="min-w-0 truncate ps-5 text-muted-foreground">
            {window.label}
          </span>
        )}
        <UsageBar
          fill={displayed}
          tone={tone}
          tick={
            window.paceRemainingPercent === null
              ? null
              : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed)
          }
        />
        <span
          aria-hidden
          className={cn(
            "text-end font-medium tabular-nums",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground/80",
          )}
        >
          {displayed}%
        </span>
        <span aria-hidden className="text-end whitespace-nowrap text-muted-foreground tabular-nums">
          {reset}
        </span>
      </li>
    );
  };

  return (
    <ul
      aria-label={gt`Usage limits`}
      className="grid max-h-24 shrink-0 grid-cols-[minmax(0,1fr)_3rem_auto_auto] gap-x-2 overflow-y-auto px-3 pt-2 text-xs"
    >
      {groups.flatMap((group) =>
        group.windows.map((window, index) => line(group, window, index === 0)),
      )}
    </ul>
  );
}
