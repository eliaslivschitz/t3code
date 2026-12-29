import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  USAGE_ATTRIBUTION_MAX_DAYS,
  type UsageAttribution,
  type UsageAttributionInput,
  type UsageAttributionThread,
} from "@t3tools/contracts/usageAttribution";
import { formatCost } from "@t3tools/shared/usageFormat";
import { collectLimitAccounts, type LimitPresentations } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A fall this large means the allowance was refilled, not that a reading wobbled. */
const REFILL_DROP_POINTS = 5;
/** Providers report whole percents late, so a lone small rise waits for the usage that caused it. */
const LAG_POINTS = 1;

export type QuotaWindow = Pick<
  ServerProviderUsageWindow,
  "id" | "kind" | "usedPercent" | "resetsAt" | "windowDurationMins" | "modelIds"
>;

export interface QuotaInstance {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

export interface QuotaSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly attribution: UsageAttribution;
}

export function usageProviderOfDriver(driver: ProviderDriverKind): UsageProviderKind | null {
  const name: string = driver;
  if (name === "claudeAgent") return "claude";
  return UsageProviderKind.literals.find((kind) => kind === name) ?? null;
}

/**
 * The provider whose "Who used it" covers an instance, so a thread can link there. Null when that
 * provider reports no limit, which leaves nothing to open.
 */
export function quotaBreakdownDriver(
  presentations: LimitPresentations,
  { environmentId, instanceId }: QuotaInstance,
): ProviderDriverKind | null {
  const driver = presentations
    .get(environmentId)
    ?.serverConfig?.providers.find((provider) => provider.instanceId === instanceId)?.driver;
  if (driver === undefined || usageProviderOfDriver(driver) === null) return null;
  return collectLimitAccounts(presentations).some((account) => account.driver === driver)
    ? driver
    : null;
}

/** What a breakdown row cost, or null when none of its usage had a price. */
export function quotaCostText(
  row: { readonly costUsd: number; readonly estimated: boolean; readonly partial: boolean },
  locale: string | undefined,
) {
  return row.partial && row.costUsd === 0 ? null : formatCost(row.costUsd, row.estimated, locale);
}

/** The account a linked instance signs in to, or the first when none says. */
export function quotaAccountIndex(
  accounts: ReadonlyArray<{ readonly instances?: ReadonlyArray<QuotaInstance> | undefined }>,
  instance: {
    readonly environmentId?: string | undefined;
    readonly instanceId?: string | undefined;
  },
) {
  const index = accounts.findIndex((account) =>
    account.instances?.some(
      (entry) =>
        entry.environmentId === instance.environmentId && entry.instanceId === instance.instanceId,
    ),
  );
  return Math.max(0, index);
}

/** When the allowance this window is counting began. */
function quotaCycleStart(window: QuotaWindow, now: number) {
  // Monthly windows do not all report their real length.
  const duration =
    window.kind === "monthly"
      ? 30 * DAY_MS
      : window.windowDurationMins
        ? window.windowDurationMins * MINUTE_MS
        : window.kind === "weekly"
          ? 7 * DAY_MS
          : window.kind === "session"
            ? 5 * HOUR_MS
            : DAY_MS;
  const resetsAt = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
  return (resetsAt > now ? resetsAt : now) - duration;
}

/** One request covers every window of a provider; it stays the same between bucket edges. */
export function usageAttributionInput(
  provider: UsageProviderKind,
  windows: ReadonlyArray<QuotaWindow>,
  now: number,
): UsageAttributionInput {
  const since = Math.max(
    now - USAGE_ATTRIBUTION_MAX_DAYS * DAY_MS,
    Math.min(now - HOUR_MS, ...windows.map((window) => quotaCycleStart(window, now))),
  );
  const span = now - since;
  const bucketMinutes =
    span <= 6 * HOUR_MS ? 5 : span <= 36 * HOUR_MS ? 10 : span <= 8 * DAY_MS ? 20 : 60;
  const bucketMs = bucketMinutes * MINUTE_MS;
  return {
    provider,
    sinceTime: DateTime.formatIso(DateTime.makeUnsafe(Math.floor(since / bucketMs) * bucketMs)),
    bucketMinutes,
  };
}

/** Whether a model draws on this window, for providers with a separate allowance per model family. */
function quotaWindowCovers(provider: UsageProviderKind, window: QuotaWindow) {
  const modelIds = window.modelIds;
  if (modelIds !== undefined) return (model: string) => modelIds.includes(model);
  if (provider === "claude") {
    const family = /^seven_day_(fable|opus|sonnet|haiku)/.exec(window.id)?.[1];
    if (family) return (model: string) => model.includes(family);
  }
  if (provider === "antigravity") {
    const thirdParty = /claude|gpt|opus|sonnet|haiku|fable/i;
    if (window.id.startsWith("3p-")) return (model: string) => thirdParty.test(model);
    if (window.id.startsWith("gemini-")) return (model: string) => !thirdParty.test(model);
  }
  return () => true;
}

export interface QuotaThread {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  /** Subagent threads counted in this one. */
  readonly subagents: number;
  /** Percentage points of the quota used inside the range. */
  readonly percent: number;
  readonly costUsd: number;
  /** Some of `costUsd` was priced from list rates. */
  readonly estimated: boolean;
  /** Some usage had no price, so `costUsd` leaves it out. */
  readonly partial: boolean;
  readonly totalTokens: number;
}

export interface QuotaProject {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** `null` for sessions run outside T3 Code, which have no threads either. */
  readonly projectId: ProjectId | null;
  readonly title: string | null;
  readonly percent: number;
  /** Points over the whole window, which is what the chart stacks. */
  readonly cyclePercent: number;
  readonly costUsd: number;
  readonly estimated: boolean;
  readonly partial: boolean;
  readonly totalTokens: number;
  readonly threads: ReadonlyArray<QuotaThread>;
}

export interface QuotaPoint {
  readonly at: number;
  /** Percent used at `at`. */
  readonly used: number;
  /** Each project's share of `used`, in `projects` order; the rest was used elsewhere. */
  readonly projects: ReadonlyArray<number>;
}

export interface QuotaBreakdown {
  readonly from: number;
  readonly to: number;
  /** Before this there are no saved readings, so the split over time is a guess from cost. */
  readonly estimatedUntil: number | null;
  readonly percent: number;
  /** Rises with no usage here to explain them: another device, or the provider's own apps. */
  readonly elsewherePercent: number;
  readonly projects: ReadonlyArray<QuotaProject>;
  readonly points: ReadonlyArray<QuotaPoint>;
}

interface Usage {
  readonly at: number;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly costUsd: number;
  readonly estimated: boolean;
  readonly partial: boolean;
  readonly totalTokens: number;
  points: number;
}

/**
 * Splits a window's percentage over the projects and threads that spent it. Each rise between two
 * readings is shared by the usage since the previous rise, in proportion to its API price.
 */
export function buildQuotaBreakdown(input: {
  /** The request every source answered. */
  readonly query: UsageAttributionInput;
  readonly sources: ReadonlyArray<QuotaSource>;
  readonly window: QuotaWindow;
  /** The instances signed in to the account, or `null` to count every session of the provider. */
  readonly instances: ReadonlyArray<QuotaInstance> | null;
  readonly now: number;
  /** Look only at the last part of the window, or `null` for all of it. */
  readonly rangeMs: number | null;
  readonly pointCount: number;
}): QuotaBreakdown {
  const { query, window, now } = input;
  const instanceKeys =
    input.instances &&
    new Set(input.instances.map((entry) => `${entry.environmentId}\0${entry.instanceId}`));
  const inAccount = (environmentId: EnvironmentId, instanceId: ProviderInstanceId | undefined) =>
    !instanceKeys ||
    (instanceId !== undefined && instanceKeys.has(`${environmentId}\0${instanceId}`));

  const cycleStart = quotaCycleStart(window, now);
  let readings = input.sources
    .flatMap((source) =>
      source.attribution.samples.flatMap((sample) => {
        const at = Date.parse(sample.at);
        return sample.windowId === window.id &&
          inAccount(source.environmentId, sample.instanceId) &&
          at > cycleStart &&
          at < now
          ? [{ at, used: sample.usedPercent }]
          : [];
      }),
    )
    .sort((left, right) => left.at - right.at);
  readings.push({ at: now, used: window.usedPercent });
  let start = cycleStart;
  for (let index = readings.length - 1; index > 0; index--) {
    if (readings[index]!.used < readings[index - 1]!.used - REFILL_DROP_POINTS) {
      start = readings[index - 1]!.at;
      readings = readings.slice(index);
      break;
    }
  }
  const estimatedUntil = readings[0]!.at - start > 30 * MINUTE_MS ? readings[0]!.at : null;

  const covers = quotaWindowCovers(query.provider, window);
  const bucketMs = query.bucketMinutes * MINUTE_MS;
  const since = Date.parse(query.sinceTime);
  // Two environments reading one transcript directory report the same usage twice, so each part
  // is taken from one of them, the one that knows its thread. A session that moved between threads
  // has one entry for each, and they all stay.
  const bySlice = new Map<string, Usage[]>();
  for (const [sourceIndex, source] of input.sources.entries()) {
    const { sessions } = source.attribution;
    const own = new Map<string, Usage[]>();
    for (const slice of source.attribution.slices) {
      const session = sessions[slice.session];
      if (!session || !covers(slice.model)) continue;
      if (!inAccount(source.environmentId, session.instanceId)) continue;
      const at = Math.min(now, since + (slice.bucket + 0.5) * bucketMs);
      if (at <= start) continue;
      const key = session.sessionId
        ? `${session.sessionId}\0${slice.bucket}\0${slice.model}`
        : `${sourceIndex}\0${own.size}`;
      const entry = {
        at,
        environmentId: source.environmentId,
        threadId: session.threadId,
        costUsd: slice.costUsd,
        estimated: (slice.estimatedCostUsd ?? 0) > 0,
        partial: (slice.unpricedTokens ?? 0) > 0,
        totalTokens: slice.totalTokens,
        points: 0,
      };
      const entries = own.get(key);
      if (entries) entries.push(entry);
      else own.set(key, [entry]);
    }
    const hasThread = (entry: Usage) => entry.threadId !== undefined;
    for (const [key, entries] of own) {
      const seen = bySlice.get(key);
      if (seen && (seen.some(hasThread) || !entries.some(hasThread))) continue;
      bySlice.set(key, entries);
    }
  }
  const usage = [...bySlice.values()].flat().sort((left, right) => left.at - right.at);

  let pricedCost = 0;
  let pricedTokens = 0;
  for (const entry of usage) {
    if (entry.costUsd <= 0) continue;
    pricedCost += entry.costUsd;
    pricedTokens += entry.totalTokens;
  }
  const costPerToken = pricedTokens > 0 ? pricedCost / pricedTokens : 1e-6;
  const weight = (entry: Usage) =>
    entry.costUsd > 0 ? entry.costUsd : entry.totalTokens * costPerToken;

  const elsewhere: Array<{ at: number; points: number }> = [];
  let next = 0;
  let pending = 0;
  let pendingWeight = 0;
  let highest = 0;
  let carried = 0;
  for (const reading of readings) {
    for (; next < usage.length && usage[next]!.at <= reading.at; next++) {
      pendingWeight += weight(usage[next]!);
    }
    const rise = Math.max(0, reading.used - highest) + carried;
    highest = Math.max(highest, reading.used);
    carried = 0;
    if (rise <= 0) continue;
    if (pendingWeight > 0) {
      for (; pending < next; pending++) {
        usage[pending]!.points = (rise * weight(usage[pending]!)) / pendingWeight;
      }
      pendingWeight = 0;
    } else if (rise <= LAG_POINTS) {
      carried = rise;
    } else {
      elsewhere.push({ at: reading.at, points: rise });
    }
  }
  if (carried > 0) elsewhere.push({ at: now, points: carried });

  const from = input.rangeMs === null ? start : Math.max(start, now - input.rangeMs);
  const threadsByKey = new Map<string, UsageAttributionThread>();
  const projectTitles = new Map<string, string>();
  const environmentLabels = new Map<EnvironmentId, string>();
  for (const source of input.sources) {
    environmentLabels.set(source.environmentId, source.environmentLabel);
    for (const thread of source.attribution.threads) {
      threadsByKey.set(`${source.environmentId}\0${thread.threadId}`, thread);
    }
    for (const project of source.attribution.projects) {
      projectTitles.set(`${source.environmentId}\0${project.projectId}`, project.title);
    }
  }

  type Totals = {
    percent: number;
    cyclePercent: number;
    costUsd: number;
    estimated: boolean;
    partial: boolean;
    totalTokens: number;
  };
  const noTotals = (): Totals => ({
    percent: 0,
    cyclePercent: 0,
    costUsd: 0,
    estimated: false,
    partial: false,
    totalTokens: 0,
  });
  const projects = new Map<
    string,
    Totals & {
      environmentId: EnvironmentId;
      projectId: ProjectId | null;
      threads: Map<string, Totals & { threadId: ThreadId; title: string; subagents: Set<string> }>;
    }
  >();
  const projectKeys = usage.map((entry) => {
    const thread = entry.threadId && threadsByKey.get(`${entry.environmentId}\0${entry.threadId}`);
    // A subagent's usage belongs to the thread that started its tree.
    const root =
      thread &&
      ((thread.subagent && thread.rootThreadId
        ? threadsByKey.get(`${entry.environmentId}\0${thread.rootThreadId}`)
        : undefined) ??
        thread);
    const key = `${entry.environmentId}\0${root?.projectId ?? ""}`;
    let project = projects.get(key);
    if (!project) {
      project = {
        ...noTotals(),
        environmentId: entry.environmentId,
        projectId: root?.projectId ?? null,
        threads: new Map(),
      };
      projects.set(key, project);
    }
    const inRange = entry.at >= from;
    const add = (totals: Totals) => {
      totals.cyclePercent += entry.points;
      if (!inRange) return;
      totals.percent += entry.points;
      totals.costUsd += entry.costUsd;
      totals.estimated ||= entry.estimated;
      totals.partial ||= entry.partial;
      totals.totalTokens += entry.totalTokens;
    };
    add(project);
    if (root) {
      let row = project.threads.get(root.threadId);
      if (!row) {
        row = { ...noTotals(), threadId: root.threadId, title: root.title, subagents: new Set() };
        project.threads.set(root.threadId, row);
      }
      if (inRange && thread !== root) row.subagents.add(thread!.threadId);
      add(row);
    }
    return key;
  });

  const rows = [...projects]
    .filter(([, project]) => project.totalTokens > 0 || project.cyclePercent > 0)
    .sort(
      ([, left], [, right]) =>
        right.percent - left.percent ||
        right.cyclePercent - left.cyclePercent ||
        right.costUsd - left.costUsd,
    );

  const indexes = new Map(rows.map(([key], index) => [key, index]));
  const totals = rows.map(() => 0);
  const width = Math.max(1, now - from) / input.pointCount;
  let usageIndex = 0;
  let elsewhereIndex = 0;
  let other = 0;
  const points = Array.from({ length: input.pointCount }, (_, step): QuotaPoint => {
    const end = step === input.pointCount - 1 ? now : from + width * (step + 1);
    for (; usageIndex < usage.length && usage[usageIndex]!.at <= end; usageIndex++) {
      const index = indexes.get(projectKeys[usageIndex]!);
      if (index !== undefined) totals[index]! += usage[usageIndex]!.points;
    }
    for (; elsewhereIndex < elsewhere.length && elsewhere[elsewhereIndex]!.at <= end;) {
      other += elsewhere[elsewhereIndex++]!.points;
    }
    return {
      at: end,
      used: totals.reduce((sum, value) => sum + value, other),
      projects: [...totals],
    };
  });

  const elsewherePercent = elsewhere.reduce(
    (sum, entry) => (entry.at >= from ? sum + entry.points : sum),
    0,
  );
  return {
    from,
    to: now,
    estimatedUntil,
    percent: rows.reduce((sum, [, project]) => sum + project.percent, elsewherePercent),
    elsewherePercent,
    points,
    projects: rows.map(([key, project]) => ({
      key,
      environmentId: project.environmentId,
      environmentLabel: environmentLabels.get(project.environmentId) ?? "",
      projectId: project.projectId,
      title:
        project.projectId === null
          ? null
          : (projectTitles.get(`${project.environmentId}\0${project.projectId}`) ?? ""),
      percent: project.percent,
      cyclePercent: project.cyclePercent,
      costUsd: project.costUsd,
      estimated: project.estimated,
      partial: project.partial,
      totalTokens: project.totalTokens,
      threads: [...project.threads.values()]
        .filter((thread) => thread.totalTokens > 0 || thread.percent > 0)
        .sort((left, right) => right.percent - left.percent || right.costUsd - left.costUsd)
        .map((thread) => ({
          key: `${project.environmentId}\0${thread.threadId}`,
          environmentId: project.environmentId,
          threadId: thread.threadId,
          title: thread.title,
          subagents: thread.subagents.size,
          percent: thread.percent,
          costUsd: thread.costUsd,
          estimated: thread.estimated,
          partial: thread.partial,
          totalTokens: thread.totalTokens,
        })),
    })),
  };
}

export interface ActiveProviderThread {
  readonly thread: EnvironmentThreadShell;
  readonly subagent: boolean;
  /** Working subagents of this thread that have no thread of their own. */
  readonly nativeSubagents: number;
}

/** What is spending a provider's quota right now, each subagent thread after its parent. */
export function activeProviderThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  instances: ReadonlyArray<QuotaInstance>,
) {
  const instanceKeys = new Set(
    instances.map((entry) => `${entry.environmentId}\0${entry.instanceId}`),
  );
  const working = threads.filter(
    (thread) => !thread.deletedAt && !thread.archivedAt && isThreadWorking(thread),
  );
  const childCounts = new Map<string, number>();
  for (const thread of working) {
    const { relationshipToParent, parentThreadId } = thread.lineage;
    if (relationshipToParent !== "subagent" || !parentThreadId) continue;
    const key = `${thread.environmentId}\0${parentThreadId}`;
    childCounts.set(key, (childCounts.get(key) ?? 0) + 1);
  }
  const groupKey = (thread: EnvironmentThreadShell) =>
    `${thread.environmentId}\0${
      thread.lineage.relationshipToParent === "subagent"
        ? (thread.lineage.rootThreadId ?? thread.id)
        : thread.id
    }`;
  const rows: ActiveProviderThread[] = working
    .filter((thread) => instanceKeys.has(`${thread.environmentId}\0${thread.providerInstanceId}`))
    .sort(
      (left, right) =>
        groupKey(left).localeCompare(groupKey(right)) ||
        Number(left.lineage.relationshipToParent === "subagent") -
          Number(right.lineage.relationshipToParent === "subagent"),
    )
    .map((thread) => ({
      thread,
      subagent: thread.lineage.relationshipToParent === "subagent",
      nativeSubagents: Math.max(
        0,
        (thread.runningSubagentCount ?? 0) -
          (childCounts.get(`${thread.environmentId}\0${thread.id}`) ?? 0),
      ),
    }));
  return {
    rows,
    threads: rows.filter((row) => !row.subagent).length,
    subagents: rows.reduce((sum, row) => sum + row.nativeSubagents + Number(row.subagent), 0),
  };
}

const PROJECT_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#a855f7", "#ef4444", "#06b6d4"];
const QUOTA_OTHER_COLOR = "#94a3b8";
export const QUOTA_ELSEWHERE_COLOR = "#78716c";

/**
 * The stacked chart: the largest projects keep one color each across every range, the rest share
 * one, and what no usage here explains comes last.
 */
export function quotaChartSeries(breakdown: QuotaBreakdown) {
  const ranked = breakdown.projects
    .map((project, index) => ({ project, index }))
    .sort((left, right) => right.project.cyclePercent - left.project.cyclePercent);
  const shown = ranked.slice(0, PROJECT_COLORS.length);
  const rest = ranked.slice(PROJECT_COLORS.length);
  const colors = new Map(shown.map(({ project }, rank) => [project.key, PROJECT_COLORS[rank]!]));
  const columns = breakdown.points.map((point) => {
    const share = (index: number) => point.projects[index] ?? 0;
    const local = point.projects.reduce((sum, value) => sum + value, 0);
    return {
      at: point.at,
      used: point.used,
      segments: [
        ...shown.map(({ project, index }) => ({
          key: project.key,
          color: colors.get(project.key)!,
          value: share(index),
        })),
        {
          key: "other",
          color: QUOTA_OTHER_COLOR,
          value: rest.reduce((sum, { index }) => sum + share(index), 0),
        },
        { key: "elsewhere", color: QUOTA_ELSEWHERE_COLOR, value: point.used - local },
      ].filter((segment) => segment.value > 0),
    };
  });
  return {
    columns,
    colorOf: (projectKey: string) => colors.get(projectKey) ?? QUOTA_OTHER_COLOR,
  };
}
