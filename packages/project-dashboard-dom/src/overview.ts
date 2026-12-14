import type { ProjectDashboard } from "@t3tools/contracts";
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

export type OverviewThread = ProjectDashboard["threads"][number];

export interface OverviewTotals {
  readonly tokens: number;
  /** Null when no thread in the sum has an estimate. */
  readonly estimatedUsd: number | null;
  /** A thread that used tokens has no estimate, so the cost is a lower bound. */
  readonly unpriced: boolean;
}

export interface OverviewGroup extends OverviewTotals {
  readonly key: string;
  readonly topic: string | null;
  readonly tone: number;
  readonly total: number;
  readonly open: number;
  readonly done: number;
  /** Older threads of this topic may not be loaded, so the counts are not the whole topic. */
  readonly partial: boolean;
  /** The open threads when there are any, else every thread. */
  readonly rows: readonly OverviewThread[];
}

function totals(threads: readonly OverviewThread[]): OverviewTotals {
  let tokens = 0;
  let estimatedUsd: number | null = null;
  let unpriced = false;
  for (const { usage } of threads) {
    tokens += usage.totalTokens;
    if (usage.estimatedCostUsd !== null) {
      estimatedUsd = (estimatedUsd ?? 0) + usage.estimatedCostUsd;
    } else if (usage.totalTokens > 0) unpriced = true;
  }
  return { tokens, estimatedUsd, unpriced };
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
    return {
      key: topic ?? "",
      topic,
      tone: topicTone(topic ?? ""),
      total: members.length,
      open: open.length,
      done: members.length - open.length,
      partial,
      ...totals(members),
      rows: (open.length > 0 ? open : [...members]).sort((a, b) =>
        compareProjectThreads(a, b, marks),
      ),
    };
  });
  return { groups, ...totals(threads) };
}

const two = (value: number) => String(value).padStart(2, "0");

/** The `count` calendar days ending on the viewer's local `today`, with 0 for quiet days. */
export function messageDays(days: NonNullable<ProjectDashboard["days"]>, today: Date, count = 9) {
  const messages = new Map(days.map((day) => [day.day, day.messageCount]));
  return Array.from({ length: count }, (_, index) => {
    // Calendar arithmetic on the local date parts, so a clock change cannot skip or repeat a day.
    // oxlint-disable-next-line effecttsgo/global-date -- Local date parts keep a day from being skipped when the clock changes.
    const date = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - (count - 1 - index),
    );
    const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    return { day, messages: messages.get(day) ?? 0 };
  });
}

export const compactNumber = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);

export const usd = (value: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value);

/** Native hosts paint topics with these; they are style.css's chart fallbacks. */
export const TOPIC_TONE_COLORS = ["#5973ab", "#3e877e", "#956296", "#a37537", "#8b6fa3"] as const;
export const LANE_COLORS = { done: "#3e877e", open: "#a37537" } as const;
