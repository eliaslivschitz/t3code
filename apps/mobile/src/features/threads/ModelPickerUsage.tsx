import { useAtomValue } from "@effect/atom-react";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ServerProvider, UsageLimitSourceSnapshots } from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { cursorUsageWindowDetails } from "@t3tools/shared/usageLimitsCopy";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";
import { usageLimitsShowUsedAtom } from "../../state/preferences";
import { resetLabels } from "../usage/UsageLimitsSection";
import { usageProviderKind, useProviderColors } from "../usage/usageProviders";

export type PickerUsageWindow = {
  readonly key: string;
  readonly label: string | null;
  readonly remaining: number;
  readonly paceTimeLeft: number | null;
  readonly resetCompact: string | null;
  readonly resetFull: string | null;
};

export type PickerProviderUsage = {
  readonly driver: string;
  readonly accentColor: string | undefined;
  /** Most constrained first; never empty. */
  readonly windows: ReadonlyArray<PickerUsageWindow>;
};

export type PickerUsageStripEntry = {
  readonly key: string;
  readonly label: string;
  readonly driver: string;
  readonly iconUrl: string | undefined;
  readonly usage: PickerProviderUsage;
};

/**
 * The environment's limits by driver, pooled across its logins and hub sources as the Usage
 * screen pools them.
 */
export function modelPickerUsage(
  config: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
  },
  environmentId: EnvironmentId,
  now: number,
  resolve: MessageResolver,
): ReadonlyMap<string, PickerProviderUsage> {
  const usage = new Map<string, PickerProviderUsage>();
  const accounts = collectLimitAccounts(
    new Map([[environmentId, { entry: { target: { label: "" } }, serverConfig: config }]]),
  );
  for (const pool of collectLimitPools(accounts, now)) {
    const windows = displayLimitWindows(pool)
      .map((window): PickerUsageWindow => {
        const details =
          pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, resolve) : undefined;
        const resetWindow =
          window.resets.find((reset) => reset.at > now)?.member.window ?? window.members[0]?.window;
        const reset = resetWindow ? resetLabels(resetWindow, now, resolve) : null;
        return {
          key: `${window.kind}:${window.id}`,
          label: details ? details.label : window.label,
          remaining: window.remainingPercent,
          paceTimeLeft: window.paceRemainingPercent,
          resetCompact: reset?.compact ?? null,
          resetFull: reset?.full ?? null,
        };
      })
      .sort((left, right) => left.remaining - right.remaining);
    if (windows.length === 0) continue;
    usage.set(pool.driver, {
      driver: pool.driver,
      accentColor: pool.accounts.find((account) => account.accentColor)?.accentColor,
      windows,
    });
  }
  return usage;
}

/** One line per provider in a mixed list, in the order the providers first appear. */
export function usageStripEntries(
  models: ReadonlyArray<ModelOption>,
  usage: ReadonlyMap<string, PickerProviderUsage>,
): ReadonlyArray<PickerUsageStripEntry> {
  if (usage.size === 0) return [];
  const entries = new Map<string, PickerUsageStripEntry>();
  for (const model of models) {
    const driver = model.providerDriver;
    const providerUsage = usage.get(driver);
    if (!providerUsage || entries.has(driver)) continue;
    entries.set(driver, {
      key: driver,
      label: getProviderClient(driver)?.label ?? model.providerLabel,
      driver,
      iconUrl: model.providerIconUrl,
      usage: providerUsage,
    });
  }
  return [...entries.values()];
}

function useQuotaLabel() {
  const gt = useGT();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) !== false;
  return {
    showUsed,
    quota: (window: PickerUsageWindow) =>
      showUsed
        ? gt`${{ used: usageLimitDisplayPercent(window.remaining, true) }}% used`
        : gt`${{ remaining: window.remaining }}% left`,
  };
}

/** Spoken summary of every window, for headers that replace their children's labels. */
export function useUsageAccessibilityText() {
  const { quota } = useQuotaLabel();
  return (usage: PickerProviderUsage | undefined) =>
    usage?.windows
      .map((window) => [window.label, quota(window), window.resetFull].filter(Boolean).join(", "))
      .join(", ") ?? "";
}

/** Bar, percent and reset of one window, sized to share a line with a label. */
export function UsageMeter(props: {
  readonly window: PickerUsageWindow;
  readonly driver: string;
  readonly accentColor: string | undefined;
}) {
  const { showUsed, quota } = useQuotaLabel();
  const colors = useProviderColors();
  const kind = usageProviderKind(props.driver);
  const color = normalizeProviderAccentColor(props.accentColor) ?? (kind ? colors[kind] : null);
  const { remaining, paceTimeLeft, resetCompact } = props.window;
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const tick =
    paceTimeLeft === null
      ? null
      : Math.min(Math.max(usageLimitDisplayPercent(paceTimeLeft, showUsed), 0), 100);
  return (
    <>
      <View className="h-2.5 w-10 justify-center">
        <View className="h-1 flex-row overflow-hidden rounded-full bg-subtle">
          <View
            className={cn(
              "h-full rounded-full",
              remaining <= 10 ? "bg-red-500" : remaining <= 30 ? "bg-amber-500" : "bg-foreground",
            )}
            style={[
              { flex: displayed },
              remaining > 30 && color ? { backgroundColor: color } : null,
            ]}
          />
          <View style={{ flex: 100 - displayed }} />
        </View>
        {tick !== null ? (
          <View
            className="absolute top-0 bottom-0 w-0.5 rounded-full bg-foreground"
            style={{ left: `${tick}%`, marginLeft: -1 }}
          />
        ) : null}
      </View>
      <Text
        className="min-w-[52px] text-right text-xs font-t3-medium tabular-nums text-foreground"
        numberOfLines={1}
      >
        {quota(props.window)}
      </Text>
      <View className="min-w-[44px] shrink flex-row items-center justify-end gap-0.5">
        {resetCompact ? (
          <>
            <SymbolView
              name="arrow.clockwise"
              size={10}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
            <Text className="shrink text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {resetCompact}
            </Text>
          </>
        ) : null}
      </View>
    </>
  );
}

/** A window after a provider's first, indented under the provider's name. */
export function UsageWindowLine(props: {
  readonly window: PickerUsageWindow;
  readonly usage: PickerProviderUsage;
  readonly trailingInset: boolean;
}) {
  return (
    <View className="min-h-5 flex-row items-center gap-2 pl-[23px]">
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        {props.window.label ?? ""}
      </Text>
      <UsageMeter
        window={props.window}
        driver={props.usage.driver}
        accentColor={props.usage.accentColor}
      />
      {props.trailingInset ? <View className="min-w-9" /> : null}
    </View>
  );
}

/** Each provider's most constrained window, for a section that mixes providers. */
export function UsageStrip(props: {
  readonly entries: ReadonlyArray<PickerUsageStripEntry>;
  readonly trailingInset: boolean;
}) {
  return props.entries.map((entry) => {
    const [window] = entry.usage.windows;
    if (!window) return null;
    return (
      <View key={entry.key} className="min-h-5 flex-row items-center gap-2">
        <View className="w-[15px] items-center">
          <ProviderIcon iconUrl={entry.iconUrl} provider={entry.driver} size={13} />
        </View>
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
          {entry.usage.windows.length > 1 && window.label
            ? `${entry.label} · ${window.label}`
            : entry.label}
        </Text>
        <UsageMeter
          window={window}
          driver={entry.usage.driver}
          accentColor={entry.usage.accentColor}
        />
        {props.trailingInset ? <View className="min-w-9" /> : null}
      </View>
    );
  });
}
