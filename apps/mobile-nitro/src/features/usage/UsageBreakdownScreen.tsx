import { useAtomValue } from "@effect/atom-react";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import {
  activeProviderThreads,
  buildQuotaBreakdown,
  quotaChartSeries,
  quotaCostText,
  QUOTA_ELSEWHERE_COLOR,
  usageAttributionInput,
  usageProviderOfDriver,
  type QuotaBreakdown,
  type QuotaInstance,
  type QuotaSource,
} from "@t3tools/client-runtime/state/usage-attribution";
import { EnvironmentId, type ProviderDriverKind, type UsageProviderKind } from "@t3tools/contracts";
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
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural } from "gt-i18n";
import { type ReactNode, useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { UsageRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { projectGroupsAtom } from "../../state/projects.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";
import { selectPresentations, useNowMinuteMs } from "./UsageLimits.tsx";

type Presentations = Parameters<typeof collectLimitAccounts>[0];
type Range = "all" | "24h" | "6h" | "1h";

const RANGE_MS: Record<Range, number | null> = {
  all: null,
  "24h": 86_400_000,
  "6h": 21_600_000,
  "1h": 3_600_000,
};
/** Fewer than apps/mobile's, since each column is its own touch target here. */
const CHART_POINTS = 32;
const CHART_HEIGHT = 144;
const THREADS_SHOWN = 5;

const windowKey = (window: LimitPoolWindow) => `${window.kind}:${window.id}`;
const points = (value: number, locale: string) => formatPercent(value / 100, 1, locale);
const whole = (value: number, locale: string) => formatPercent(value / 100, 0, locale);

/** A row's cost, marked the way the thread page marks it. */
function useCostLabel() {
  const m = useMessages();
  const locale = useFormattingLocale();
  return (row: Parameters<typeof quotaCostText>[0]) => {
    const text = quotaCostText(row, locale);
    if (text === null) return m(msg("Unpriced"));
    return row.partial ? m(msg`${{ text }} (partial)`) : text;
  };
}

/** Counted labels that read right for one. */
function useCounts() {
  const m = useMessages();
  return {
    threads: (count: number) =>
      m(
        msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
      ),
    subagents: (count: number) =>
      m(
        msg`${plural({ count }, { one: part`${{ count }} subagent`, other: part`${{ count }} subagents` })}`,
      ),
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

function Card(props: { readonly children: ReactNode; readonly gap?: number }) {
  const theme = useTheme();
  return (
    <View
      layout={{ gap: props.gap ?? 8, padding: 16 }}
      style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
    >
      {props.children}
    </View>
  );
}

function Swatch(props: { readonly color: string }) {
  return (
    <View layout={{ width: 10, height: 10 }} style={{ background: props.color, cornerRadius: 2 }} />
  );
}

/** A provider card's way into its breakdown, with how much is working on it now. */
export function QuotaBreakdownRow(props: {
  readonly pool: LimitPool;
  readonly presentations: Presentations;
  readonly environmentIds: readonly string[] | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const counts = useCounts();
  const navigation = useNavigation<StackNavigationProp<UsageRoutes>>();
  const shells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const { driver } = props.pool;
  if (usageProviderOfDriver(driver) === null) return null;
  const active = activeProviderThreads(shells, driverInstances(driver, props.presentations));
  return (
    <Pressable
      onPress={() =>
        navigation.push("UsageBreakdown", { driver, environmentIds: props.environmentIds })
      }
      layout={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.foreground} layout={{ flex: 1 }}>
        {m(msg("Who used it"))}
      </Text>
      {active.threads + active.subagents > 0 ? (
        <Text fontSize={13} color={theme.secondary}>
          {m(
            msg`${{ threads: active.threads }} working · ${{ subagents: counts.subagents(active.subagents) }}`,
          )}
        </Text>
      ) : null}
      <Icon name="chevron.right" size={12} color={theme.tertiary} />
    </Pressable>
  );
}

export function UsageBreakdownScreen() {
  const theme = useTheme();
  const m = useMessages();
  const { driver, environmentIds } = useRoute().params as UsageRoutes["UsageBreakdown"];
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = useNowMinuteMs();
  const selected = selectPresentations(
    presentations,
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id))),
  );
  const pool = collectLimitPools(collectLimitAccounts(selected), now).find(
    (candidate) => candidate.driver === driver,
  );
  const provider = usageProviderOfDriver(driver);
  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={16}
      background={theme.screen}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ProviderIcon driver={driver} size={24} />
        <Text fontSize={20} fontWeight="bold" color={theme.foreground} layout={{ flex: 1 }}>
          {providerClients.get(driver)?.label ?? driver}
        </Text>
      </View>
      {pool && provider ? (
        <PoolBreakdown pool={pool} provider={provider} presentations={selected} now={now} />
      ) : (
        <Text fontSize={16} color={theme.secondary} numberOfLines={0}>
          {m(msg("This provider is no longer reporting limits on the selected environments."))}
        </Text>
      )}
      <WorkingNow driver={driver} presentations={selected} />
    </ScrollPage>
  );
}

function PoolBreakdown(props: {
  readonly pool: LimitPool;
  readonly provider: UsageProviderKind;
  readonly presentations: Presentations;
  readonly now: number;
}) {
  const { pool } = props;
  const m = useMessages();
  const windows = displayLimitWindows(pool);
  // Opens on the fullest window, the one that is about to stop work.
  const [selectedWindow, setSelectedWindow] = useState(() => {
    const fullest = [...windows].sort((left, right) => right.usedPercent - left.usedPercent)[0];
    return fullest ? windowKey(fullest) : "";
  });
  const [selectedAccount, setSelectedAccount] = useState(() => pool.accounts[0]?.key ?? "");
  const [range, setRange] = useState<Range>("all");
  const poolWindow = windows.find((window) => windowKey(window) === selectedWindow) ?? windows[0];
  const member =
    poolWindow?.members.find((entry) => entry.account.key === selectedAccount) ??
    poolWindow?.members[0];
  return (
    <View layout={{ gap: 12 }}>
      {windows.length > 1 ? (
        <SegmentedControl
          compact
          options={windows.map((window) => ({ value: windowKey(window), label: window.label }))}
          selected={poolWindow ? windowKey(poolWindow) : ""}
          onSelect={setSelectedWindow}
        />
      ) : null}
      {pool.accounts.length > 1 ? (
        <SegmentedControl
          compact
          options={pool.accounts.map((account) => ({
            value: account.key,
            label: account.displayName ?? account.plan ?? m(msg("Account")),
          }))}
          selected={member?.account.key}
          onSelect={setSelectedAccount}
        />
      ) : null}
      <SegmentedControl<Range>
        compact
        options={[
          { value: "all", label: m(msg("Since reset")) },
          { value: "24h", label: m(msg("24h")) },
          { value: "6h", label: m(msg("6h")) },
          { value: "1h", label: m(msg("1h")) },
        ]}
        selected={range}
        onSelect={setRange}
      />
      {member ? (
        <WindowBreakdown
          provider={props.provider}
          windows={member.account.limits.windows}
          window={member.window}
          instances={pool.accounts.length > 1 ? (member.account.instances ?? []) : null}
          presentations={props.presentations}
          now={props.now}
          rangeMs={RANGE_MS[range]}
        />
      ) : null}
    </View>
  );
}

function WindowBreakdown(props: {
  readonly provider: UsageProviderKind;
  readonly windows: Parameters<typeof usageAttributionInput>[1];
  readonly window: Parameters<typeof buildQuotaBreakdown>[0]["window"];
  readonly instances: ReadonlyArray<QuotaInstance> | null;
  readonly presentations: Presentations;
  readonly now: number;
  readonly rangeMs: number | null;
}) {
  const { presentations, window } = props;
  const theme = useTheme();
  const m = useMessages();
  const counts = useCounts();
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState<string | null>(null);
  const cost = useCostLabel();
  const projectGroups = useAtomValue(projectGroupsAtom);
  const query = usageAttributionInput(props.provider, props.windows, props.now);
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
      <View layout={{ alignItems: "center", gap: 8, paddingTop: 32, paddingBottom: 32 }}>
        <ActivityIndicator />
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("Reading usage…"))}
        </Text>
      </View>
    );
  }
  const breakdown = buildQuotaBreakdown({
    query,
    sources,
    window,
    instances: props.instances,
    now: props.now,
    rangeMs: props.rangeMs,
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
    <View layout={{ gap: 12 }}>
      <Card gap={12}>
        <Text fontSize={30} fontWeight="bold" color={theme.foreground}>
          {m(msg`${{ used: whole(window.usedPercent, locale) }} used`)}
        </Text>
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(
            msg`${{ added: whole(breakdown.percent, locale) }} added since ${{ time: time(breakdown.from) }}`,
          )}
        </Text>
        <QuotaChart breakdown={breakdown} chart={chart} time={time} />
        {breakdown.estimatedUntil !== null && breakdown.estimatedUntil > breakdown.from ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {m(
              msg`No saved readings before ${{ time: time(breakdown.estimatedUntil) }}, so the timing before it is a guess.`,
            )}
          </Text>
        ) : null}
        <Text fontSize={12} color={theme.tertiary} numberOfLines={0}>
          {m(msg("Shares are estimated from the API price of each thread's tokens."))}
        </Text>
        {failures.length > 0 ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {m(
              msg`Could not read usage from ${{ environments: failures.join(", ") }}. It may need a server update.`,
            )}
          </Text>
        ) : null}
      </Card>

      {shown.map((project) => {
        const all = expanded === project.key;
        const threads = all ? project.threads : project.threads.slice(0, THREADS_SHOWN);
        const name = project.title ?? m(msg("Outside T3 Code"));
        const groupKey = projectGroups.find((group) =>
          group.members.some(
            ({ project: member }) =>
              member.environmentId === project.environmentId && member.id === project.projectId,
          ),
        )?.key;
        const heading = (
          <>
            <Swatch color={chart.colorOf(project.key)} />
            <Text
              fontSize={16}
              fontWeight="medium"
              color={theme.foreground}
              numberOfLines={1}
              layout={{ flex: 1 }}
            >
              {several ? `${name} · ${project.environmentLabel}` : name}
            </Text>
            <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
              {points(project.percent, locale)}
            </Text>
          </>
        );
        return (
          <Card key={project.key}>
            {groupKey === undefined ? (
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>{heading}</View>
            ) : (
              <Pressable
                onPress={() =>
                  openAppLink({ kind: "settings", screen: { name: "Project", groupKey } })
                }
                layout={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                {heading}
                <Icon name="chevron.right" size={12} color={theme.tertiary} />
              </Pressable>
            )}
            <Text fontSize={12} color={theme.secondary}>
              {cost(project)}
            </Text>
            {threads.map((thread) => (
              <Pressable
                key={thread.key}
                onPress={() =>
                  openAppLink({
                    kind: "thread",
                    environmentId: thread.environmentId,
                    threadId: thread.threadId,
                  })
                }
                layout={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
                    {thread.title}
                  </Text>
                  <Text fontSize={12} color={theme.secondary}>
                    {thread.subagents > 0
                      ? `${cost(thread)} · +${counts.subagents(thread.subagents)}`
                      : cost(thread)}
                  </Text>
                </View>
                <Text fontSize={14} color={theme.foreground}>
                  {points(thread.percent, locale)}
                </Text>
              </Pressable>
            ))}
            {project.threads.length > THREADS_SHOWN ? (
              <Pressable
                onPress={() => setExpanded(all ? null : project.key)}
                layout={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text fontSize={14} fontWeight="medium" color={theme.primary}>
                  {all
                    ? m(msg("Show fewer"))
                    : m(msg`Show ${{ count: project.threads.length - THREADS_SHOWN }} more`)}
                </Text>
              </Pressable>
            ) : null}
          </Card>
        );
      })}
      {breakdown.elsewherePercent > 0 ? (
        <Card>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Swatch color={QUOTA_ELSEWHERE_COLOR} />
            <Text fontSize={14} color={theme.secondary} numberOfLines={0} layout={{ flex: 1 }}>
              {m(msg("Elsewhere: another device, or the provider's own apps"))}
            </Text>
            <Text fontSize={14} color={theme.foreground}>
              {points(breakdown.elsewherePercent, locale)}
            </Text>
          </View>
        </Card>
      ) : null}
      {shown.length === 0 && breakdown.elsewherePercent === 0 ? (
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(msg("Nothing was used in this range."))}
        </Text>
      ) : null}
    </View>
  );
}

/** Stacked columns; touching one says what rose in it, which is why the number jumped. */
function QuotaChart(props: {
  readonly breakdown: QuotaBreakdown;
  readonly chart: ReturnType<typeof quotaChartSeries>;
  readonly time: (at: number) => string;
}) {
  const { breakdown, chart, time } = props;
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [touched, setTouched] = useState<number | null>(null);
  const column = touched === null ? undefined : chart.columns[touched];
  const before = touched === null ? undefined : chart.columns[touched - 1];
  const names = new Map(
    breakdown.projects.map((project) => [project.key, project.title ?? m(msg("Outside T3 Code"))]),
  );
  const nameOf = (key: string) =>
    key === "elsewhere" ? m(msg("Elsewhere")) : (names.get(key) ?? m(msg("Other projects")));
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
  return (
    <View layout={{ gap: 4 }}>
      <View layout={{ flexDirection: "row", height: CHART_HEIGHT, gap: 1 }}>
        {chart.columns.map((entry, index) => (
          <Pressable
            key={entry.at}
            onPress={() => setTouched(index)}
            layout={{ flex: 1, height: CHART_HEIGHT, flexDirection: "column-reverse" }}
            style={touched === index ? { background: theme.subtle } : {}}
          >
            {entry.segments.map((segment) => (
              <View
                key={segment.key}
                layout={{ height: (CHART_HEIGHT * segment.value) / 100 }}
                style={{ background: segment.color }}
                isUserInteractionEnabled={false}
              />
            ))}
          </Pressable>
        ))}
      </View>
      <View layout={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text fontSize={12} color={theme.tertiary}>
          {time(breakdown.from)}
        </Text>
        <Text fontSize={12} color={theme.tertiary}>
          {time(breakdown.to)}
        </Text>
      </View>
      {column ? (
        <View layout={{ gap: 4 }}>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
            {m(msg`${{ time: time(column.at) }}: ${{ used: whole(column.used, locale) }} used`)}
          </Text>
          {rises.map((segment) => (
            <View key={segment.key} layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Swatch color={segment.color} />
              <Text fontSize={14} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
                {`+${points(segment.rise, locale)} ${nameOf(segment.key)}`}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(msg("Touch a column to see what raised the limit then."))}
        </Text>
      )}
    </View>
  );
}

function WorkingNow(props: {
  readonly driver: ProviderDriverKind;
  readonly presentations: Presentations;
}) {
  const theme = useTheme();
  const m = useMessages();
  const counts = useCounts();
  const shells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const active = activeProviderThreads(shells, driverInstances(props.driver, props.presentations));
  const projectName = (environmentId: EnvironmentId, projectId: string) =>
    projects.find((project) => project.environmentId === environmentId && project.id === projectId)
      ?.title;
  return (
    <Card>
      <Text fontSize={16} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
        {m(
          msg`Working now: ${{ threads: counts.threads(active.threads) }} · ${{ subagents: counts.subagents(active.subagents) }}`,
        )}
      </Text>
      {active.rows.map(({ thread, subagent, nativeSubagents }) => (
        <Pressable
          key={`${thread.environmentId}:${thread.id}`}
          onPress={() =>
            openAppLink({
              kind: "thread",
              environmentId: thread.environmentId,
              threadId: thread.id,
            })
          }
          layout={{ minHeight: 44, justifyContent: "center", paddingLeft: subagent ? 16 : 0 }}
        >
          <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
            {subagent ? `↳ ${thread.title}` : thread.title}
          </Text>
          <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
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
        <Text fontSize={12} color={theme.tertiary}>
          {m(msg("Open a thread to stop it."))}
        </Text>
      ) : null}
    </Card>
  );
}
