import { useAtomValue } from "@effect/atom-react";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  collectLimitAccounts,
  collectLimitPools,
  pickerModelSpecificLimitWindow,
  pickerProviderLimitWindows,
  usageLimitDisplayPercent,
  type LimitPoolWindow,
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
  /** The reset texts count down to a banked reset that is lost before the window resets. */
  readonly untilCreditExpiry: boolean;
};

export type PickerProviderUsage = {
  readonly driver: ServerProvider["driver"];
  readonly accentColor: string | undefined;
  /** Single provider-wide summary window for the header. */
  readonly summary: PickerUsageWindow;
  /** Model-specific limit window when a model differs from the provider summary. */
  readonly forModel: (modelSlug: string, modelName?: string) => PickerUsageWindow | null;
};

export type PickerUsageStripEntry = {
  readonly key: string;
  readonly label: string;
  readonly driver: string;
  readonly iconUrl: string | undefined;
  readonly usage: PickerProviderUsage;
};

function resolveResetWindow(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0))?.member
      .window ??
    window.resets.find((reset) => reset.at > now)?.member.window ??
    window.members[0]?.window
  );
}

/**
 * The environment's limits by driver, pooled across its logins and hub sources as the Usage
 * screen pools them, collapsed to one provider summary plus model-specific overrides.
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
    const limits = pickerProviderLimitWindows(pool);
    if (!limits) continue;
    const toPickerWindow = (window: LimitPoolWindow): PickerUsageWindow => {
      const details =
        pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, resolve) : undefined;
      const resetWindow = resolveResetWindow(window, now);
      const reset = resetWindow ? resetLabels(resetWindow, now, resolve) : null;
      return {
        key: `${window.kind}:${window.id}`,
        label: details ? details.label : window.label,
        remaining: window.remainingPercent,
        paceTimeLeft: window.paceRemainingPercent,
        resetCompact: reset?.compact ?? null,
        resetFull: reset?.full ?? null,
        untilCreditExpiry: resetWindow?.creditExpiresAt !== undefined,
      };
    };
    const summary = toPickerWindow(limits.summary);
    const scopedCache = new Map<string, PickerUsageWindow>();
    usage.set(pool.driver, {
      driver: pool.driver,
      accentColor: pool.accounts.find((account) => account.accentColor)?.accentColor,
      summary,
      forModel: (modelSlug, modelName) => {
        const specific = pickerModelSpecificLimitWindow({
          driver: pool.driver,
          limits,
          modelSlug,
          modelName,
          now,
        });
        if (!specific) return null;
        const cacheKey = `${specific.kind}:${specific.id}`;
        let cached = scopedCache.get(cacheKey);
        if (!cached) {
          cached = toPickerWindow(specific);
          scopedCache.set(cacheKey, cached);
        }
        return cached;
      },
    });
  }
  return usage;
}

/** One bar per provider in a mixed list, in the order the providers first appear. */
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

/** Spoken summary of one limit window, for accessible headers and model rows. */
export function useUsageWindowAccessibilityText() {
  const { quota } = useQuotaLabel();
  return (window: PickerUsageWindow | null | undefined) =>
    window ? [window.label, quota(window), window.resetFull].filter(Boolean).join(", ") : "";
}

const SPENT_BAR_COLOR = "#ef4444";
const LOW_BAR_COLOR = "#f59e0b";

/** Full-width Usage-Limits-style bar with translucent fill, pace tick, percent, and reset pill. */
function UsageLimitBar(props: {
  readonly window: PickerUsageWindow;
  readonly driver: string;
  readonly accentColor: string | undefined;
  readonly label: string | null;
  readonly compact?: boolean;
}) {
  const { showUsed, quota } = useQuotaLabel();
  const colors = useProviderColors();
  const kind = usageProviderKind(props.driver);
  const providerColor =
    normalizeProviderAccentColor(props.accentColor) ?? (kind ? colors[kind] : null);
  const { remaining, paceTimeLeft, resetCompact } = props.window;
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const tick =
    paceTimeLeft === null
      ? null
      : Math.min(Math.max(usageLimitDisplayPercent(paceTimeLeft, showUsed), 2), 98);
  const fillColor =
    remaining <= 10 ? SPENT_BAR_COLOR : remaining <= 20 ? LOW_BAR_COLOR : providerColor;
  const compact = props.compact === true;

  return (
    <View
      className={cn(
        "relative flex-1 justify-center overflow-hidden bg-subtle",
        compact ? "h-6 rounded-md" : "h-7 rounded-lg",
      )}
    >
      <View pointerEvents="none" className="absolute inset-0 flex-row">
        {displayed > 0 ? (
          <View
            className={cn("h-full", !fillColor && "bg-foreground")}
            style={[
              { flex: displayed, opacity: 0.32 },
              fillColor ? { backgroundColor: fillColor } : null,
            ]}
          />
        ) : null}
        {displayed < 100 ? <View style={{ flex: 100 - displayed }} /> : null}
      </View>
      {tick !== null ? (
        <View
          pointerEvents="none"
          className="absolute top-0 bottom-0 w-px bg-foreground/25"
          style={{ left: `${tick}%` }}
        />
      ) : null}
      <View className={cn("flex-row items-center gap-2", compact ? "px-2" : "px-2.5")}>
        {props.label ? (
          <Text
            className={cn(
              "min-w-0 flex-1",
              compact
                ? "text-2xs font-t3-medium text-foreground-muted"
                : "text-xs font-t3-semibold text-foreground",
            )}
            numberOfLines={1}
          >
            {props.label}
          </Text>
        ) : (
          <View className="flex-1" />
        )}
        <Text
          className={cn(
            "shrink-0 tabular-nums text-foreground",
            compact ? "text-2xs font-t3-semibold" : "text-xs font-t3-semibold",
          )}
          numberOfLines={1}
        >
          {quota(props.window)}
        </Text>
        {resetCompact ? (
          <View className="shrink-0 flex-row items-center gap-0.5">
            <SymbolView
              name={props.window.untilCreditExpiry ? "ticket" : "arrow.clockwise"}
              size={compact ? 9 : 10}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <Text className="text-2xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {resetCompact}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Provider logo plus one full-width summary bar stretching from the logo to the trailing edge. */
export function ProviderUsageHeader(props: {
  readonly label: string;
  readonly driver: string;
  readonly iconUrl?: string | undefined;
  readonly usage: PickerProviderUsage;
}) {
  const windowText = useUsageWindowAccessibilityText();
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={[props.label, windowText(props.usage.summary)].filter(Boolean).join(", ")}
      className="flex-row items-center gap-2"
    >
      <View className="w-[18px] shrink-0 items-center">
        <ProviderIcon iconUrl={props.iconUrl} provider={props.driver} size={16} />
      </View>
      <UsageLimitBar
        window={props.usage.summary}
        driver={props.usage.driver}
        accentColor={props.usage.accentColor}
        label={props.label}
      />
    </View>
  );
}

/** Slim bar under a model row whose quota bucket differs from its provider's header summary. */
export function ModelUsageLimitBar(props: {
  readonly window: PickerUsageWindow;
  readonly driver: string;
  readonly accentColor: string | undefined;
}) {
  return (
    <UsageLimitBar
      compact
      window={props.window}
      driver={props.driver}
      accentColor={props.accentColor}
      label={props.window.label}
    />
  );
}

/** One summary bar per provider for sections that mix models across providers. */
export function UsageStrip(props: { readonly entries: ReadonlyArray<PickerUsageStripEntry> }) {
  return (
    <View className="gap-1.5">
      {props.entries.map((entry) => (
        <ProviderUsageHeader
          key={entry.key}
          label={entry.label}
          driver={entry.driver}
          iconUrl={entry.iconUrl}
          usage={entry.usage}
        />
      ))}
    </View>
  );
}
