import { useAtomValue } from "@effect/atom-react";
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
  type QuotaProject,
  type QuotaSource,
} from "@t3tools/client-runtime/state/usage-attribution";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { formatDateTimeShort, formatPercent } from "@t3tools/shared/usageFormat";
import {
  collectLimitAccounts,
  displayLimitWindows,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale, plural, part } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { createContext, useContext, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveHour12 } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { ToggleGroup } from "../ui/toggle-group";
import { Toggle } from "../ui/toggle";
import type { UsageSearch } from "./usageSearch";

type LimitPresentations = Parameters<typeof collectLimitAccounts>[0];
type Range = "all" | "24h" | "6h" | "1h";

/** Where the open breakdown is kept: the Usage page's URL, or else local state. */
export const QuotaBreakdownLocation = createContext<{
  readonly selection: UsageSearch;
  readonly select: (selection: UsageSearch) => void;
} | null>(null);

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

function driverInstances(pool: LimitPool, presentations: LimitPresentations): QuotaInstance[] {
  return [...presentations].flatMap(([environmentId, presentation]) =>
    (presentation.serverConfig?.providers ?? [])
      .filter((provider) => provider.driver === pool.driver)
      .map((provider) => ({ environmentId, instanceId: provider.instanceId })),
  );
}

/** Opens the breakdown of one provider, and says how much is working on it now. */
export function QuotaBreakdownButton({
  pool,
  presentations,
  now,
}: {
  readonly pool: LimitPool;
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const location = useContext(QuotaBreakdownLocation);
  const [local, setLocal] = useState<UsageSearch>({});
  const selection = location?.selection ?? local;
  const select = location?.select ?? setLocal;
  const open = selection.breakdown === pool.driver;
  const gt = useGT();
  const counts = useCounts();
  const provider = usageProviderOfDriver(pool.driver);
  const shells = useAtomValue(environmentThreadShells.allThreadShellsAtom);
  if (provider === null) return null;
  const active = activeProviderThreads(shells, driverInstances(pool, presentations));
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        className="ms-auto"
        onClick={() => select({ breakdown: pool.driver })}
      >
        {active.threads + active.subagents > 0 ? (
          <span className="text-muted-foreground">
            {gt`${{ threads: active.threads }} working · ${{ subagents: counts.subagents(active.subagents) }}`}
          </span>
        ) : null}
        <T>Who used it</T>
        <ChevronRightIcon className="size-3.5 rtl:rotate-180" />
      </Button>
      {open ? (
        <QuotaBreakdownDialog
          pool={pool}
          provider={provider}
          presentations={presentations}
          now={now}
          selection={selection}
          select={select}
          onClose={() => select({ tab: "limits" })}
        />
      ) : null}
    </>
  );
}

function QuotaBreakdownDialog({
  pool,
  provider,
  presentations,
  now,
  selection,
  select,
  onClose,
}: {
  readonly pool: LimitPool;
  readonly provider: UsageProviderKind;
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly selection: UsageSearch;
  readonly select: (selection: UsageSearch) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  // Opens on the fullest window, the one that is about to stop work.
  const [fullest] = useState(() => {
    const first = [...windows].sort((left, right) => right.usedPercent - left.usedPercent)[0];
    return first ? windowKey(first) : "";
  });
  const selectedWindow = selection.limit ?? fullest;
  const linked = { environmentId: selection.environment, instanceId: selection.instance };
  const account =
    pool.accounts[selection.account ?? quotaAccountIndex(pool.accounts, linked)] ??
    pool.accounts[0];
  const range: Range = selection.range ?? "all";
  const poolWindow = windows.find((window) => windowKey(window) === selectedWindow) ?? windows[0];
  const member =
    poolWindow?.members.find((entry) => entry.account.key === account?.key) ??
    poolWindow?.members[0];
  const selectRange = (next: Range) => {
    const { range: _, ...rest } = selection;
    select(next === "all" ? rest : { ...rest, range: next });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <ProviderInstanceIcon
              driverKind={pool.driver}
              displayName={label}
              iconClassName="size-5"
            />
            <DialogTitle>{gt`Who used the ${{ provider: label }} limit`}</DialogTitle>
          </div>
          <DialogDescription>
            <T>Shares are estimated from the API price of each thread's tokens.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-2">
              {windows.length > 1 ? (
                <ToggleGroup
                  aria-label={gt`Limit window`}
                  value={[poolWindow ? windowKey(poolWindow) : ""]}
                  onValueChange={(value) =>
                    value[0] && select({ ...selection, limit: value[0] as string })
                  }
                >
                  {windows.map((window) => (
                    <Toggle key={windowKey(window)} value={windowKey(window)}>
                      {window.label}
                    </Toggle>
                  ))}
                </ToggleGroup>
              ) : null}
              {pool.accounts.length > 1 ? (
                <ToggleGroup
                  aria-label={gt`Account`}
                  value={[member?.account.key ?? ""]}
                  onValueChange={(value) =>
                    value[0] &&
                    select({
                      ...selection,
                      account: pool.accounts.findIndex((entry) => entry.key === value[0]),
                    })
                  }
                >
                  {pool.accounts.map((account) => (
                    <Toggle key={account.key} value={account.key}>
                      {account.displayName ?? account.email ?? account.plan ?? account.key}
                    </Toggle>
                  ))}
                </ToggleGroup>
              ) : null}
              <ToggleGroup
                aria-label={gt`Time range`}
                value={[range]}
                onValueChange={(value) => value[0] && selectRange(value[0] as Range)}
                className="ms-auto"
              >
                <Toggle value="all">{gt`Since reset`}</Toggle>
                <Toggle value="24h">{gt`24h`}</Toggle>
                <Toggle value="6h">{gt`6h`}</Toggle>
                <Toggle value="1h">{gt`1h`}</Toggle>
              </ToggleGroup>
            </div>

            {member ? (
              <QuotaWindowBreakdown
                provider={provider}
                windows={member.account.limits.windows}
                window={member.window}
                instances={pool.accounts.length > 1 ? (member.account.instances ?? []) : null}
                presentations={presentations}
                now={now}
                rangeMs={RANGE_MS[range]}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>This provider reports no limit window to break down.</T>
              </p>
            )}

            <WorkingNow pool={pool} presentations={presentations} />
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function QuotaWindowBreakdown({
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
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly rangeMs: number | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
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
  const loading = sources.length === 0 && results.some(({ result }) => result.waiting);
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
    formatDateTimeShort(new Date(at).toISOString(), undefined, hour12, locale);
  const shown = breakdown.projects.filter(
    (project) => project.percent > 0 || project.totalTokens > 0,
  );
  const several = new Set(shown.map((project) => project.environmentId)).size > 1;

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        <T>Reading usage…</T>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-2xl font-semibold tabular-nums">
          {gt`${{ used: whole(window.usedPercent, locale) }} used`}
        </span>
        <span className="text-sm text-muted-foreground">
          {gt`${{ added: whole(breakdown.percent, locale) }} added since ${{ time: time(breakdown.from) }}`}
        </span>
      </div>

      <QuotaChart breakdown={breakdown} chart={chart} time={time} />

      {breakdown.estimatedUntil !== null && breakdown.estimatedUntil > breakdown.from ? (
        <p className="text-xs text-muted-foreground">
          {gt`No saved readings before ${{ time: time(breakdown.estimatedUntil) }}, so the timing before it is a guess.`}
        </p>
      ) : null}
      {failures.length > 0 ? (
        <p className="text-xs text-warning">
          {gt`Could not read usage from ${{ environments: failures.join(", ") }}. It may need a server update.`}
        </p>
      ) : null}

      <ul className="flex flex-col divide-y">
        {shown.map((project) => (
          <ProjectRow
            key={project.key}
            project={project}
            color={chart.colorOf(project.key)}
            showEnvironment={several}
          />
        ))}
        {breakdown.elsewherePercent > 0 ? (
          <li className="flex items-center gap-2 py-2 text-sm">
            <Swatch color={QUOTA_ELSEWHERE_COLOR} />
            <span className="min-w-0 flex-1 text-muted-foreground">
              <T>Elsewhere: another device, or the provider's own apps</T>
            </span>
            <span className="tabular-nums">{points(breakdown.elsewherePercent, locale)}</span>
          </li>
        ) : null}
        {shown.length === 0 && breakdown.elsewherePercent === 0 ? (
          <li className="py-2 text-sm text-muted-foreground">
            <T>Nothing was used in this range.</T>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/** Stacked columns; pointing at one says what rose in it, which is why the number jumped. */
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
  const [pointed, setPointed] = useState<number | null>(null);
  const column = pointed === null ? undefined : chart.columns[pointed];
  const before = pointed === null ? undefined : chart.columns[pointed - 1];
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
  return (
    <div className="flex flex-col gap-1">
      <div
        className="flex h-40 items-end gap-px border-b"
        role="img"
        aria-label={gt`Limit used over time, by project`}
        onPointerLeave={() => setPointed(null)}
      >
        {chart.columns.map((entry, index) => (
          <div
            key={entry.at}
            className={`flex h-full min-w-0 flex-1 flex-col-reverse overflow-hidden ${pointed === index ? "bg-accent" : ""}`}
            onPointerEnter={() => setPointed(index)}
            onPointerDown={() => setPointed(index)}
          >
            {entry.segments.map((segment) => (
              <div
                key={segment.key}
                className="w-full shrink-0"
                style={{ height: `${segment.value}%`, backgroundColor: segment.color }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{time(breakdown.from)}</span>
        <span>{time(breakdown.to)}</span>
      </div>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {column ? (
          <>
            <span className="font-medium tabular-nums">
              {gt`${{ time: time(column.at) }}: ${{ used: whole(column.used, locale) }} used`}
            </span>
            {rises.map((segment) => (
              <span key={segment.key} className="flex items-center gap-1 text-muted-foreground">
                <Swatch color={segment.color} />
                {`+${points(segment.rise, locale)} ${nameOf(segment.key)}`}
              </span>
            ))}
          </>
        ) : (
          <span className="text-muted-foreground">
            <T>Point at a column to see what raised the limit then.</T>
          </span>
        )}
      </div>
    </div>
  );
}

function Swatch({ color }: { readonly color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-sm"
      style={{ backgroundColor: color }}
    />
  );
}

function ProjectRow({
  project,
  color,
  showEnvironment,
}: {
  readonly project: QuotaProject;
  readonly color: string;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const counts = useCounts();
  const locale = useLocale();
  const cost = useCostLabel();
  const [showAll, setShowAll] = useState(false);
  const openThread = useOpenThread();
  const navigate = useNavigate();
  const { projectId, environmentId } = project;
  const name = project.title ?? gt`Outside T3 Code`;
  const threads = showAll ? project.threads : project.threads.slice(0, THREADS_SHOWN);
  const heading = (
    <>
      <Swatch color={color} />
      <span className="min-w-0 flex-1 truncate">
        {showEnvironment ? `${name} · ${project.environmentLabel}` : name}
      </span>
      <span className="text-xs font-normal text-muted-foreground tabular-nums">
        {cost(project)}
      </span>
      <span className="w-14 text-end tabular-nums">{points(project.percent, locale)}</span>
    </>
  );
  return (
    <li className="flex flex-col gap-1 py-2">
      {projectId === null ? (
        <div className="flex items-center gap-2 text-sm font-medium">{heading}</div>
      ) : (
        <button
          type="button"
          className="flex cursor-pointer items-center gap-2 rounded-md text-start text-sm font-medium hover:bg-accent"
          onClick={() =>
            void navigate({
              to: "/projects",
              search: { environment: environmentId, project: projectId },
            })
          }
        >
          {heading}
        </button>
      )}
      {threads.map((thread) => (
        <button
          key={thread.key}
          type="button"
          className="flex cursor-pointer items-center gap-2 rounded-md ps-4.5 text-start text-sm hover:bg-accent"
          onClick={() => openThread(thread.environmentId, thread.threadId)}
        >
          <span className="min-w-0 flex-1 truncate">{thread.title}</span>
          {thread.subagents > 0 ? (
            <span className="text-xs text-muted-foreground">
              +{counts.subagents(thread.subagents)}
            </span>
          ) : null}
          <span className="text-xs text-muted-foreground tabular-nums">{cost(thread)}</span>
          <span className="w-14 text-end tabular-nums">{points(thread.percent, locale)}</span>
        </button>
      ))}
      {project.threads.length > THREADS_SHOWN ? (
        <Button
          variant="link"
          size="xs"
          className="ms-4.5 self-start"
          onClick={() => setShowAll(!showAll)}
        >
          {showAll
            ? gt`Show fewer`
            : gt`Show ${{ count: project.threads.length - THREADS_SHOWN }} more`}
        </Button>
      ) : null}
    </li>
  );
}

function useOpenThread() {
  const navigate = useNavigate();
  return (environmentId: EnvironmentId, threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
}

function WorkingNow({
  pool,
  presentations,
}: {
  readonly pool: LimitPool;
  readonly presentations: LimitPresentations;
}) {
  const gt = useGT();
  const counts = useCounts();
  const shells = useAtomValue(environmentThreadShells.allThreadShellsAtom);
  const projects = useProjects();
  const openThread = useOpenThread();
  const active = activeProviderThreads(shells, driverInstances(pool, presentations));
  const projectName = (environmentId: EnvironmentId, projectId: string) =>
    projects.find((project) => project.environmentId === environmentId && project.id === projectId)
      ?.title;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">
        {gt`Working now: ${{ threads: counts.threads(active.threads) }} · ${{ subagents: counts.subagents(active.subagents) }}`}
      </h3>
      {active.rows.map(({ thread, subagent, nativeSubagents }) => (
        <button
          key={`${thread.environmentId}:${thread.id}`}
          type="button"
          className={`flex cursor-pointer items-center gap-2 rounded-md text-start text-sm hover:bg-accent ${subagent ? "ps-4" : ""}`}
          onClick={() => openThread(thread.environmentId, thread.id)}
        >
          <span className="min-w-0 flex-1 truncate">
            {subagent ? "↳ " : ""}
            {thread.title}
          </span>
          {nativeSubagents > 0 ? (
            <span className="text-xs text-muted-foreground">
              +{counts.subagents(nativeSubagents)}
            </span>
          ) : null}
          <span className="truncate text-xs text-muted-foreground">
            {projectName(thread.environmentId, thread.projectId)}
          </span>
          <span className="text-xs text-muted-foreground">{thread.modelSelection.model}</span>
        </button>
      ))}
      {active.rows.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Open a thread to stop it.</T>
        </p>
      ) : null}
    </section>
  );
}
