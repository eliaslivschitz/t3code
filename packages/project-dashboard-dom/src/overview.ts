import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import {
  compareProjectThreads,
  projectThreadLane,
  type ProjectThreadMark,
} from "@t3tools/shared/projectThreadLane";
import {
  groupVisibleThreads,
  indexThreadTopics,
  orderTopicGroups,
} from "@t3tools/shared/projectThreadTopics";
import { formatCost, turnsCost } from "@t3tools/shared/usageFormat";

export type OverviewThread = ProjectDashboard["threads"][number];

export interface OverviewGroup {
  readonly key: string;
  readonly topic: string | null;
  readonly tone: number;
  readonly total: number;
  readonly tokens: number;
  /** Null when none of the topic's usage has a price. */
  readonly costUsd: number | null;
  readonly costEstimated: boolean;
  /** Some of the topic's turns are not in `costUsd`. */
  readonly costPartial: boolean;
  /** Threads that wait on the reader. */
  readonly needsYou: number;
  readonly working: number;
  /** Open threads that neither wait nor work. */
  readonly openOnly: number;
  /** The newest `updatedAt` among the topic's threads. */
  readonly latestUpdatedAt: string | null;
  /** `needsYou + working + openOnly`. */
  readonly open: number;
  readonly done: number;
  /** Older threads of this topic may not be loaded, so the counts are not the whole topic. */
  readonly partial: boolean;
  /** The open threads when there are any, else every thread. */
  readonly rows: readonly OverviewThread[];
}

function totals(threads: readonly OverviewThread[]) {
  let tokens = 0;
  let costUsd: number | null = null;
  let costEstimated = false;
  let costPartial = false;
  for (const { usage } of threads) {
    tokens += usage.totalTokens;
    const cost = turnsCost(usage);
    if (cost) {
      costUsd = (costUsd ?? 0) + cost.costUsd;
      costEstimated ||= cost.estimated;
    }
    costPartial ||= usage.pricedTurns < usage.totalTurns;
  }
  return { tokens, costUsd, costEstimated, costPartial };
}

const topicTone = (topic: string) =>
  Array.from(topic).reduce((hash, char) => (hash * 31 + char.codePointAt(0)!) >>> 0, 0) % 5;

export function projectOverview({
  threads,
  marks,
  locale,
  partial,
}: {
  readonly threads: readonly OverviewThread[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly locale: string;
  readonly partial: boolean;
}) {
  const lane = (thread: OverviewThread) => projectThreadLane(thread, marks?.[thread.threadId]);
  const rank = (group: readonly OverviewThread[]) =>
    Math.min(
      ...group.map((thread) => ({ needsYou: 0, working: 1, open: 2, done: 3 })[lane(thread)]),
    );
  const groups: OverviewGroup[] = orderTopicGroups(
    groupVisibleThreads(threads, indexThreadTopics(threads)),
    rank,
    locale,
  ).map(([topic, members]) => {
    const open = members.filter((thread) => lane(thread) !== "done");
    const laneCount = (wanted: ReturnType<typeof lane>) =>
      members.filter((thread) => lane(thread) === wanted).length;
    const latestUpdatedAt = members.reduce<string | null>(
      (latest, { updatedAt }) =>
        Number.isFinite(Date.parse(updatedAt)) && (latest === null || updatedAt > latest)
          ? updatedAt
          : latest,
      null,
    );
    return {
      key: topic ?? "",
      topic,
      tone: topicTone(topic ?? ""),
      total: members.length,
      needsYou: laneCount("needsYou"),
      working: laneCount("working"),
      openOnly: laneCount("open"),
      latestUpdatedAt,
      open: open.length,
      done: members.length - open.length,
      partial,
      ...totals(members),
      rows: (open.length > 0 ? open : [...members]).sort((a, b) =>
        compareProjectThreads(a, b, marks),
      ),
    };
  });
  return { groups };
}

const two = (value: number) => String(value).padStart(2, "0");

export type ProjectPulseFilter = "needsYou" | "running" | "prs" | "history" | null;

export type ProjectPulseRepo = {
  readonly branch: string | null;
  readonly aheadCount?: number | undefined;
  readonly behindCount?: number | undefined;
  readonly dirtyFileCount?: number | undefined;
  readonly worktreeCount?: number | undefined;
};

export type ProjectPulsePullRequest = {
  readonly threadId: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly checksState?: string | null | undefined;
  readonly reviewDecision?: string | null | undefined;
  readonly isDraft?: boolean | undefined;
  readonly url?: string | undefined;
};

export type ProjectPulseTasksSummary = {
  readonly open: number;
  readonly inProgress: number;
  readonly waitingOwner: number;
};

export type ProjectPulseScheduledTask = {
  readonly id: string;
  readonly title: string;
  readonly enabled: boolean;
};

/** A recurring thread the project keeps out of its thread lists. */
export type ProjectPulseStandingThread = {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly mark: ProjectThreadMark;
  /** How the scheduled task that runs it repeats; null when none does. */
  readonly schedule: string | null;
  readonly nextRunAt: string | null;
  readonly paused: boolean;
};

/** Another checkout of the project that has standing threads; `label` counts them and names it. */
export type ProjectStandingCheckout = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly label: string;
  /** Its folder, when the machine holds several checkouts. */
  readonly path: string | null;
};

/** A row under the pulse strip; `mark` comes with a standing thread, which the page's marks omit. */
export type ProjectPulseThread = Pick<
  OverviewThread,
  "threadId" | "title" | "updatedAt" | "archivedAt"
> & { readonly mark?: ProjectThreadMark };

export type ProjectSinceVisitSummary = {
  readonly finished: number;
  readonly waiting: number;
  readonly updated: number;
};

const DAY_MS = 86_400_000;

/** What the page's pulse strip counts; `today` is the viewer's local date, `nowMs` the shared clock. */
export function projectPulse({
  threads,
  marks,
  days,
  today,
  nowMs,
  standing = [],
}: {
  readonly threads: readonly OverviewThread[];
  readonly marks: Readonly<Record<string, ProjectThreadMark>> | undefined;
  readonly days: ProjectDashboard["days"] | undefined;
  readonly today: Date;
  readonly nowMs: number;
  /** Threads listed apart from `threads`; only one that waits on the reader counts here. */
  readonly standing?: readonly ProjectPulseStandingThread[] | undefined;
}) {
  const needsYouThreads: ProjectPulseThread[] = [];
  const workingThreads: OverviewThread[] = [];
  let openCount = 0;
  let settledCount = 0;
  let settled7d = 0;
  for (const thread of threads) {
    const lane = projectThreadLane(thread, marks?.[thread.threadId]);
    if (lane === "done") {
      settledCount += 1;
      if (Date.parse(thread.updatedAt) >= nowMs - 7 * DAY_MS) settled7d += 1;
      continue;
    }
    openCount += 1;
    if (lane === "needsYou") needsYouThreads.push(thread);
    else if (lane === "working") workingThreads.push(thread);
  }
  const rowMarks = { ...marks };
  for (const { id, title, updatedAt, mark } of standing) {
    if (projectThreadLane({ archivedAt: null }, mark) !== "needsYou") continue;
    rowMarks[id] = mark;
    needsYouThreads.push({
      threadId: ThreadId.make(id),
      title,
      updatedAt,
      archivedAt: null,
      mark,
    });
  }
  const byUpdate = (a: ProjectPulseThread, b: ProjectPulseThread) =>
    compareProjectThreads(a, b, rowMarks);
  needsYouThreads.sort(byUpdate);
  workingThreads.sort(byUpdate);
  const week = new Set(
    Array.from({ length: 7 }, (_, index) => {
      // Calendar arithmetic on the local date parts, so a clock change cannot skip or repeat a day.
      // oxlint-disable-next-line effecttsgo/global-date -- Local date parts keep a day from being skipped when the clock changes.
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (6 - index));
      return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    }),
  );
  let sessionMs7d = 0;
  for (const day of days ?? []) if (week.has(day.day)) sessionMs7d += day.sessionMs;
  return {
    needsYouThreads,
    workingThreads,
    openCount,
    settledCount,
    settled7d,
    sessionMs7d,
    hasHistory: Boolean(days?.some((day) => day.sessionMs > 0 || day.messageCount > 0)),
  };
}

export const compactNumber = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);

/** A cost as the thread page writes it. */
export const costLabel = (
  cost: { readonly costUsd: number; readonly estimated: boolean; readonly partial: boolean },
  locale: string,
  partialWord: string,
) =>
  `${formatCost(cost.costUsd, cost.estimated, locale)}${cost.partial ? ` (${partialWord})` : ""}`;

/** Native hosts paint topics with these; they are style.css's chart fallbacks. */
export const TOPIC_TONE_COLORS = ["#5973ab", "#3e877e", "#956296", "#a37537", "#8b6fa3"] as const;
export const LANE_COLORS = {
  done: "#3e877e",
  open: "#a37537",
  working: "#5973ab",
  needsYou: "#a37537",
} as const;
