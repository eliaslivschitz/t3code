import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import {
  activeProviderThreads,
  buildQuotaBreakdown,
  quotaAccountIndex,
  quotaChartSeries,
  quotaCostText,
  QUOTA_ELSEWHERE_COLOR,
  usageAttributionInput,
  usageProviderOfDriver,
  type QuotaBreakdown,
  type QuotaInstance,
  type QuotaSource,
} from "@t3tools/client-runtime/state/usage-attribution";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { formatPercent } from "@t3tools/shared/usageFormat";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale, plural, part } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, View, type GestureResponderEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useNowMinuteMs } from "../../lib/clock";
import { useProjects, useThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

type Presentations = Parameters<typeof collectLimitAccounts>[0];
type Range = "all" | "24h" | "6h" | "1h";

const RANGE_MS: Record<Range, number | null> = {
  all: null,
  "24h": 86_400_000,
  "6h": 21_600_000,
  "1h": 3_600_000,
};
const CHART_POINTS = 48;
const THREADS_SHOWN = 5;

const windowKey = (window: LimitPoolWindow) => `${window.kind}:${window.id}`;
const points = (value: number, locale: string) => formatPercent(value / 100, 1, locale);
const whole = (value: number, locale: string) => formatPercent(value / 100, 0, locale);

/** Counted labels that read right for one. */
function useCounts() {
  const gt = useGT();
  return {
    threads: (count: number) =>
      gt`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
    subagents: (count: number) =>
      gt`${plural({ count }, { one: part`${{ count }} subagent`, other: part`${{ count }} subagents` })}`,
  };
}

/** A row's cost, marked the way the thread page marks it. */
function useCostLabel() {
  const gt = useGT();
  const locale = useLocale();
  return (row: Parameters<typeof quotaCostText>[0]) => {
    const text = quotaCostText(row, locale);
    if (text === null) return gt`Unpriced`;
    return row.partial ? gt`${{ text }} (partial)` : text;
  };
}

function driverInstances(
  driver: ProviderDriverKind,
  presentations: Presentations,
): QuotaInstance[] {
  return [...presentations].flatMap(([environmentId, presentation]) =>
    (presentation.serverConfig?.providers ?? [])
      .filter((provider) => provider.driver === driver)
      .map((provider) => ({ environmentId, instanceId: provider.instanceId })),
  );
}

/** A provider card's way into its breakdown, with how much is working on it now. */
export function QuotaBreakdownRow({
  pool,
  presentations,
  environmentIds,
}: {
  readonly pool: LimitPool;
  readonly presentations: Presentations;
  readonly environmentIds: readonly string[] | null;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const counts = useCounts();
  const shells = useThreadShells();
  if (usageProviderOfDriver(pool.driver) === null) return null;
  const active = activeProviderThreads(shells, driverInstances(pool.driver, presentations));
  return (
    <Pressable
      accessibilityRole="button"
      className="min-h-11 flex-row items-center gap-2 border-t border-border-subtle pt-3"
      onPress={() =>
        navigation.navigate("SettingsUsageBreakdown", { driver: pool.driver, environmentIds })
      }
    >
      <Text className="flex-1 text-sm font-t3-medium text-foreground">
        <T>Who used it</T>
      </Text>
      {active.threads + active.subagents > 0 ? (
        <Text className="text-sm text-foreground-muted">
          {gt`${{ threads: active.threads }} working · ${{ subagents: counts.subagents(active.subagents) }}`}
        </Text>
      ) : null}
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-tertiary" />
    </Pressable>
  );
}

type BreakdownScreenProps = StaticScreenProps<{
  driver: ProviderDriverKind;
  environmentIds: readonly string[] | null;
  /** The instance whose account it opens on, set by links from elsewhere. */
  instance?: { readonly environmentId: string; readonly instanceId: string };
}>;

export function UsageBreakdownScreen({ route }: BreakdownScreenProps) {
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const now = useNowMinuteMs();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { driver, environmentIds, instance } = route.params;
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
  const pool = collectLimitPools(collectLimitAccounts(selected), now).find(
    (candidate) => candidate.driver === driver,
  );
  const provider = usageProviderOfDriver(driver);
  const label = providerClients.get(driver)?.label ?? driver;
  return (
    <SettingsScreen title={gt({ context: "screen title" })`Who used it`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 p-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <View className="flex-row items-center gap-2">
          <ProviderIcon provider={driver} size={24} />
          <Text className="flex-1 text-xl font-t3-bold text-foreground">{label}</Text>
        </View>
        {pool && provider ? (
          <PoolBreakdown
            pool={pool}
            provider={provider}
            presentations={selected}
            now={now}
            instance={instance}
          />
        ) : (
          <Text className="text-base text-foreground-muted">
            <T>This provider is no longer reporting limits on the selected environments.</T>
          </Text>
        )}
        <WorkingNow driver={driver} presentations={selected} />
      </ScrollView>
    </SettingsScreen>
  );
}

function PoolBreakdown({
  pool,
  provider,
  presentations,
  now,
  instance,
}: {
  readonly pool: LimitPool;
  readonly provider: UsageProviderKind;
  readonly presentations: Presentations;
  readonly now: number;
  readonly instance: BreakdownScreenProps["route"]["params"]["instance"];
}) {
  const gt = useGT();
  const windows = displayLimitWindows(pool);
  // Opens on the fullest window, the one that is about to stop work.
  const [selectedWindow, setSelectedWindow] = useState(() => {
    const fullest = [...windows].sort((left, right) => right.usedPercent - left.usedPercent)[0];
    return fullest ? windowKey(fullest) : "";
  });
  const [selectedAccount, setSelectedAccount] = useState(
    () => pool.accounts[quotaAccountIndex(pool.accounts, instance ?? {})]?.key ?? "",
  );
  const [range, setRange] = useState<Range>("all");
  const poolWindow = windows.find((window) => windowKey(window) === selectedWindow) ?? windows[0];
  const member =
    poolWindow?.members.find((entry) => entry.account.key === selectedAccount) ??
    poolWindow?.members[0];
  return (
    <View className="gap-3">
      {windows.length > 1 ? (
        <SegmentedControl
          size="compact"
          options={windows.map((window) => ({ value: windowKey(window), label: window.label }))}
          selected={poolWindow ? windowKey(poolWindow) : ""}
          onSelect={setSelectedWindow}
        />
      ) : null}
      {pool.accounts.length > 1 ? (
        <SegmentedControl
          size="compact"
          options={pool.accounts.map((account) => ({
            value: account.key,
            label: account.displayName ?? account.plan ?? gt`Account`,
          }))}
          selected={member?.account.key ?? ""}
          onSelect={setSelectedAccount}
        />
      ) : null}
      <SegmentedControl
        size="compact"
        options={[
          { value: "all" as const, label: gt`Since reset` },
          { value: "24h" as const, label: gt`24h` },
          { value: "6h" as const, label: gt`6h` },
          { value: "1h" as const, label: gt`1h` },
        ]}
        selected={range}
        onSelect={setRange}
      />
      {member ? (
        <WindowBreakdown
          provider={provider}
          windows={member.account.limits.windows}
          window={member.window}
          instances={pool.accounts.length > 1 ? (member.account.instances ?? []) : null}
          presentations={presentations}
          now={now}
          rangeMs={RANGE_MS[range]}
        />
      ) : null}
    </View>
  );
}

function WindowBreakdown({
  provider,
  windows,
  window,
  instances,
  presentations,
  now,
  rangeMs,
}: {
  readonly provider: UsageProviderKind;
  readonly windows: Parameters<typeof usageAttributionInput>[1];
  readonly window: Parameters<typeof buildQuotaBreakdown>[0]["window"];
  readonly instances: ReadonlyArray<QuotaInstance> | null;
  readonly presentations: Presentations;
  readonly now: number;
  readonly rangeMs: number | null;
}) {
  const gt = useGT();
  const counts = useCounts();
  const locale = useLocale();
  const openThread = useOpenLinkedThread();
  const navigation = useNavigation();
  const cost = useCostLabel();
  const [expanded, setExpanded] = useState<string | null>(null);
  const query = usageAttributionInput(provider, windows, now);
  const results = useAtomValue(
    serverEnvironment.usageAttributionEverywhere({
      environmentIds: [...presentations.keys()],
      input: query,
    }),
  );
  const environmentLabel = (environmentId: EnvironmentId) =>
    presentations.get(environmentId)?.entry.target.label ?? environmentId;
  const sources: QuotaSource[] = results.flatMap(({ environmentId, result }) =>
    Option.match(AsyncResult.value(result), {
      onNone: () => [],
      onSome: (attribution) => [
        { environmentId, environmentLabel: environmentLabel(environmentId), attribution },
      ],
    }),
  );
  const failures = results.flatMap(({ environmentId, result }) =>
    result._tag === "Failure" && !result.waiting && !Cause.hasInterruptsOnly(result.cause)
      ? [environmentLabel(environmentId)]
      : [],
  );
  if (sources.length === 0 && results.some(({ result }) => result.waiting)) {
    return (
      <View className="items-center gap-2 py-8">
        <ActivityIndicator />
        <Text className="text-sm text-foreground-muted">
          <T>Reading usage…</T>
        </Text>
      </View>
    );
  }
  const breakdown = buildQuotaBreakdown({
    query,
    sources,
    window,
    instances,
    now,
    rangeMs,
    pointCount: CHART_POINTS,
  });
  const chart = quotaChartSeries(breakdown);
  const time = (at: number) =>
    new Date(at).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const shown = breakdown.projects.filter(
    (project) => project.percent > 0 || project.totalTokens > 0,
  );
  const several = new Set(shown.map((project) => project.environmentId)).size > 1;
  return (
    <View className="gap-3">
      <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
        <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
          {gt`${{ used: whole(window.usedPercent, locale) }} used`}
        </Text>
        <Text className="text-sm text-foreground-muted">
          {gt`${{ added: whole(breakdown.percent, locale) }} added since ${{ time: time(breakdown.from) }}`}
        </Text>
        <QuotaChart breakdown={breakdown} chart={chart} time={time} />
        {breakdown.estimatedUntil !== null && breakdown.estimatedUntil > breakdown.from ? (
          <Text className="text-xs text-foreground-muted">
            {gt`No saved readings before ${{ time: time(breakdown.estimatedUntil) }}, so the timing before it is a guess.`}
          </Text>
        ) : null}
        <Text className="text-xs text-foreground-tertiary">
          <T>Shares are estimated from the API price of each thread's tokens.</T>
        </Text>
        {failures.length > 0 ? (
          <Text className="text-xs text-warning-foreground">
            {gt`Could not read usage from ${{ environments: failures.join(", ") }}. It may need a server update.`}
          </Text>
        ) : null}
      </View>

      {shown.map((project) => {
        const all = expanded === project.key;
        const threads = all ? project.threads : project.threads.slice(0, THREADS_SHOWN);
        const name = project.title ?? gt`Outside T3 Code`;
        const { projectId } = project;
        const heading = (
          <>
            <Swatch color={chart.colorOf(project.key)} />
            <Text numberOfLines={1} className="flex-1 text-base font-t3-medium text-foreground">
              {several ? `${name} · ${project.environmentLabel}` : name}
            </Text>
            <Text className="text-base font-t3-medium tabular-nums text-foreground">
              {points(project.percent, locale)}
            </Text>
          </>
        );
        return (
          <View
            key={project.key}
            className="gap-1 rounded-[24px] border-continuous bg-grouped-card p-4"
          >
            {projectId === null ? (
              <View className="flex-row items-center gap-2">{heading}</View>
            ) : (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 flex-row items-center gap-2"
                onPress={() =>
                  navigation.dispatch(
                    StackActions.push("ProjectDashboard", {
                      environmentId: project.environmentId,
                      projectId,
                    }),
                  )
                }
              >
                {heading}
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-foreground-tertiary"
                />
              </Pressable>
            )}
            <Text className="text-xs tabular-nums text-foreground-muted">{cost(project)}</Text>
            {threads.map((thread) => (
              <Pressable
                key={thread.key}
                accessibilityRole="button"
                className="min-h-11 flex-row items-center gap-2"
                onPress={() =>
                  openThread({ environmentId: thread.environmentId, threadId: thread.threadId })
                }
              >
                <View className="min-w-0 flex-1">
                  <Text numberOfLines={1} className="text-sm text-foreground">
                    {thread.title}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {cost(thread)}
                    {thread.subagents > 0 ? ` · +${counts.subagents(thread.subagents)}` : ""}
                  </Text>
                </View>
                <Text className="text-sm tabular-nums text-foreground">
                  {points(thread.percent, locale)}
                </Text>
              </Pressable>
            ))}
            {project.threads.length > THREADS_SHOWN ? (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 justify-center"
                onPress={() => setExpanded(all ? null : project.key)}
              >
                <Text className="text-sm font-t3-medium text-primary">
                  {all
                    ? gt`Show fewer`
                    : gt`Show ${{ count: project.threads.length - THREADS_SHOWN }} more`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
      {breakdown.elsewherePercent > 0 ? (
        <View className="flex-row items-center gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
          <Swatch color={QUOTA_ELSEWHERE_COLOR} />
          <Text className="flex-1 text-sm text-foreground-muted">
            <T>Elsewhere: another device, or the provider's own apps</T>
          </Text>
          <Text className="text-sm tabular-nums text-foreground">
            {points(breakdown.elsewherePercent, locale)}
          </Text>
        </View>
      ) : null}
      {shown.length === 0 && breakdown.elsewherePercent === 0 ? (
        <Text className="text-sm text-foreground-muted">
          <T>Nothing was used in this range.</T>
        </Text>
      ) : null}
    </View>
  );
}

function Swatch({ color }: { readonly color: string }) {
  return <View className="size-2.5 rounded-sm" style={{ backgroundColor: color }} />;
}

/** Stacked columns; touching one says what rose in it, which is why the number jumped. */
function QuotaChart({
  breakdown,
  chart,
  time,
}: {
  readonly breakdown: QuotaBreakdown;
  readonly chart: ReturnType<typeof quotaChartSeries>;
  readonly time: (at: number) => string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [width, setWidth] = useState(0);
  const [touched, setTouched] = useState<number | null>(null);
  const column = touched === null ? undefined : chart.columns[touched];
  const before = touched === null ? undefined : chart.columns[touched - 1];
  const names = new Map(
    breakdown.projects.map((project) => [project.key, project.title ?? gt`Outside T3 Code`]),
  );
  const nameOf = (key: string) =>
    key === "elsewhere" ? gt`Elsewhere` : (names.get(key) ?? gt`Other projects`);
  const rises = column
    ? column.segments
        .map((segment) => ({
          ...segment,
          rise:
            segment.value -
            (before?.segments.find((entry) => entry.key === segment.key)?.value ?? 0),
        }))
        .filter((segment) => segment.rise >= 0.05)
        .sort((left, right) => right.rise - left.rise)
    : [];
  const touch = (event: GestureResponderEvent) => {
    if (width <= 0) return;
    const index = Math.floor((event.nativeEvent.locationX / width) * chart.columns.length);
    setTouched(Math.max(0, Math.min(chart.columns.length - 1, index)));
  };
  return (
    <View className="gap-1">
      <View
        accessible
        accessibilityLabel={gt`Limit used over time, by project`}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onResponderGrant={touch}
        onResponderMove={touch}
      >
        <View pointerEvents="none" className="h-36 flex-row gap-px border-b border-border-subtle">
          {chart.columns.map((entry, index) => (
            <View
              key={entry.at}
              className={`h-full flex-1 flex-col-reverse overflow-hidden ${touched === index ? "bg-subtle" : ""}`}
            >
              {entry.segments.map((segment) => (
                <View
                  key={segment.key}
                  style={{ height: `${segment.value}%`, backgroundColor: segment.color }}
                />
              ))}
            </View>
          ))}
        </View>
      </View>
      <View className="flex-row justify-between">
        <Text className="text-xs text-foreground-tertiary">{time(breakdown.from)}</Text>
        <Text className="text-xs text-foreground-tertiary">{time(breakdown.to)}</Text>
      </View>
      {column ? (
        <View className="gap-1">
          <Text className="text-sm font-t3-medium tabular-nums text-foreground">
            {gt`${{ time: time(column.at) }}: ${{ used: whole(column.used, locale) }} used`}
          </Text>
          {rises.map((segment) => (
            <View key={segment.key} className="flex-row items-center gap-2">
              <Swatch color={segment.color} />
              <Text numberOfLines={1} className="flex-1 text-sm text-foreground-muted">
                {`+${points(segment.rise, locale)} ${nameOf(segment.key)}`}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text className="text-xs text-foreground-muted">
          <T>Touch a column to see what raised the limit then.</T>
        </Text>
      )}
    </View>
  );
}

function WorkingNow({
  driver,
  presentations,
}: {
  readonly driver: ProviderDriverKind;
  readonly presentations: Presentations;
}) {
  const gt = useGT();
  const counts = useCounts();
  const shells = useThreadShells();
  const projects = useProjects();
  const openThread = useOpenLinkedThread();
  const active = activeProviderThreads(shells, driverInstances(driver, presentations));
  const projectName = (environmentId: EnvironmentId, projectId: string) =>
    projects.find((project) => project.environmentId === environmentId && project.id === projectId)
      ?.title;
  return (
    <View className="gap-1 rounded-[24px] border-continuous bg-grouped-card p-4">
      <Text className="text-base font-t3-medium text-foreground">
        {gt`Working now: ${{ threads: counts.threads(active.threads) }} · ${{ subagents: counts.subagents(active.subagents) }}`}
      </Text>
      {active.rows.map(({ thread, subagent, nativeSubagents }) => (
        <Pressable
          key={`${thread.environmentId}:${thread.id}`}
          accessibilityRole="button"
          className={`min-h-11 justify-center ${subagent ? "ps-4" : ""}`}
          onPress={() => openThread({ environmentId: thread.environmentId, threadId: thread.id })}
        >
          <Text numberOfLines={1} className="text-sm text-foreground">
            {subagent ? "↳ " : ""}
            {thread.title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {[
              projectName(thread.environmentId, thread.projectId),
              thread.modelSelection.model,
              nativeSubagents > 0 ? `+${counts.subagents(nativeSubagents)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Pressable>
      ))}
      {active.rows.length > 0 ? (
        <Text className="text-xs text-foreground-tertiary">
          <T>Open a thread to stop it.</T>
        </Text>
      ) : null}
    </View>
  );
}
