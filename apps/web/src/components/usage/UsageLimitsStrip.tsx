import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { ServerProvider, UsageProviderKind } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  sessionAndWeeklyWindows,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";
import { PROVIDER_PRESENTATION } from "./usageProviders";

function limitTone(used: number) {
  if (used >= 90) return "text-destructive";
  if (used >= 70) return "text-warning-foreground";
  return "text-muted-foreground";
}

function withoutHiddenProviders(
  presentations: LimitPresentations,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
): LimitPresentations {
  const hiddenDrivers = new Set<ServerProvider["driver"]>(
    [...hiddenProviders].map((provider) => PROVIDER_PRESENTATION[provider].driverKind),
  );
  if (hiddenDrivers.size === 0) return presentations;
  const isVisible = (driver: ServerProvider["driver"]) => !hiddenDrivers.has(driver);
  return new Map(
    [...presentations].flatMap(([id, presentation]) => {
      const config = presentation.serverConfig;
      if (config === null) return [[id, presentation] as const];
      return [
        [
          id,
          {
            ...presentation,
            serverConfig: {
              ...config,
              providers: config.providers.filter((provider) => isVisible(provider.driver)),
              usageLimitSources: config.usageLimitSources?.flatMap((source) => {
                const accounts = source.accounts.filter((account) => isVisible(account.driver));
                return accounts.length === 0 && source.accounts.length > 0
                  ? []
                  : [{ ...source, accounts }];
              }),
            },
          },
        ] as const,
      ];
    }),
  );
}

/** One short row of session and weekly limits. Hidden providers follow the Usage page. */
export function UsageLimitsStrip() {
  const navigate = useNavigate();
  const [now] = useState(() => Date.now());
  const hiddenProviders = new Set(readUsagePagePreferences().hiddenProviders ?? []);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const badges = collectLimitPools(
    collectLimitAccounts(withoutHiddenProviders(presentations, hiddenProviders)),
    now,
  ).flatMap((pool) => {
    const windows = sessionAndWeeklyWindows(displayLimitWindows(pool));
    if (windows.length === 0) return [];
    return [
      {
        driver: pool.driver,
        label: providerClients.get(pool.driver)?.label ?? pool.driver,
        windows,
      },
    ];
  });
  if (badges.length === 0) return null;
  const open = () => {
    const preferences = readUsagePagePreferences();
    if (preferences.metric !== "limits") {
      saveUsagePagePreferences({ ...preferences, metric: "limits" });
    }
    void navigate({ to: "/usage" });
  };
  return (
    <div className="mb-3 flex h-7 items-center gap-2 overflow-x-auto">
      {badges.map((badge) => (
        <button
          key={badge.driver}
          type="button"
          onClick={open}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-1.5 text-xs text-foreground hover:bg-muted"
        >
          <ProviderInstanceIcon
            driverKind={badge.driver}
            displayName={badge.label}
            showBadge={false}
            size="compact"
          />
          <span className="font-medium">{badge.label}</span>
          {badge.windows.map((window, index) => {
            const used = Math.round(window.usedPercent);
            return (
              <span key={`${window.kind}:${window.id}`} className="tabular-nums">
                {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
                <span className={limitTone(used)}>
                  {window.label} {used}%
                </span>
              </span>
            );
          })}
        </button>
      ))}
    </div>
  );
}
