import type { ProjectDashboardUsage } from "@t3tools/contracts/projectDashboard";
import type { ThreadStatistics } from "@t3tools/contracts/threadStatistics";
import { formatCost, formatCount, formatTokens, turnsCost } from "@t3tools/shared/usageFormat";
import { msg, part, plural, type M } from "gt-i18n";

import { formatWorkingDurationLabel } from "./state/models.ts";

/** Null before it was read and before the first turn ends. */
function usageView(usage: ProjectDashboardUsage | undefined, locale: string | undefined) {
  if (usage === undefined || usage.totalTurns === 0) return null;
  const { measuredTurns, pricedTurns, totalTurns } = usage;
  const cost = turnsCost(usage);
  return {
    tokens: measuredTurns === 0 ? null : formatTokens(usage.totalTokens, locale),
    tokensPartial: measuredTurns > 0 && measuredTurns < totalTurns,
    cost: cost && formatCost(cost.costUsd, cost.estimated, locale),
    costPartial: cost?.partial ?? false,
    complete: pricedTurns === totalTurns,
  };
}

/** `nowMs` is the environment's time; a minute of precision is enough. */
export function threadStatisticsView(
  statistics: ThreadStatistics,
  options: {
    readonly nowMs: number;
    readonly isPending: boolean;
    readonly m: M;
    readonly locale: string | undefined;
  },
) {
  const { m, locale } = options;
  const { helpers, messageCount, startedAt, usage, workingAt } = statistics;
  const duration = (ms: number) => formatWorkingDurationLabel(ms, m);
  const workedMs =
    statistics.workedMs +
    (workingAt === null ? 0 : Math.max(0, options.nowMs - Date.parse(workingAt)));
  const own = usageView(usage?.thread, locale);
  const theirs = usageView(usage?.helpers, locale);
  const markPartial = (text: string, partial: boolean | undefined) =>
    partial ? m(msg`${{ text }} (partial)`) : text;
  const summary = (ms: number, used: typeof own) => {
    const parts = [m(msg`Worked ${{ duration: duration(ms) }}`)];
    if (used)
      parts.push(
        used.tokens === null
          ? m(msg`Tokens unavailable`)
          : m(msg`${{ tokens: used.tokens }} tokens`),
      );
    if (used?.cost) parts.push(used.cost);
    return markPartial(parts.join(" · "), used?.tokensPartial || used?.costPartial);
  };
  /** Null while the usage is being read. */
  const missing = usage === null && options.isPending ? null : m(msg`Unavailable`);

  return {
    line: summary(workedMs, own),
    /** `usage` marks a figure that the provider's usage limits can explain. */
    cells: [
      {
        label: m(msg`Started`),
        value: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
          Date.parse(startedAt),
        ),
      },
      { label: m(msg`Agent worked`), value: duration(workedMs) },
      // Nothing is counted before the first turn ends.
      ...(usage?.thread.totalTurns === 0
        ? []
        : [
            {
              label: markPartial(m(msg`Tokens`), own?.tokensPartial),
              value: own?.tokens ?? missing,
              usage: true,
            },
            {
              label: markPartial(m(msg`Cost`), own?.costPartial),
              value: own?.cost ?? missing,
              usage: true,
            },
          ]),
      ...(messageCount === 0
        ? []
        : [
            { label: m(msg`Your messages`), value: formatCount(messageCount, locale) },
            { label: m(msg`Dev time (daily span)`), value: duration(statistics.dailySpanMs) },
            { label: m(msg`Dev time (sessions)`), value: duration(statistics.sessionMs) },
          ]),
    ],
    helpers:
      helpers.count === 0
        ? null
        : [
            m(
              msg`${plural(
                { count: helpers.count },
                {
                  one: part`${{ count: helpers.count }} helper agent`,
                  other: part`${{ count: helpers.count }} helper agents`,
                },
              )}`,
            ),
            summary(helpers.workedMs, theirs),
          ].join(" · "),
    howMeasured: m(msg`How this is measured`),
    explanations: [
      m(msg`Agent worked adds up the agent's turns, without the time they waited for you.`),
      ...(helpers.count === 0
        ? []
        : [
            m(msg`Helper agents that ran in their own session are counted only in their own line.`),
          ]),
      ...(messageCount === 0
        ? []
        : [
            m(
              msg`Daily span measures the time from the first prompt to the last message each day.`,
            ),
            m(
              msg`Sessions start after a gap of more than 30 minutes between prompts and include nearby replies.`,
            ),
          ]),
      m(
        msg`Tokens and cost cover finished turns. A cost marked ~ is an estimate at list prices, not what a subscription charges.`,
      ),
      ...([own, theirs].some((used) => used?.complete === false)
        ? [
            m(
              msg`Some turns are missing from tokens or cost. They may have run on another computer, be older than the usage history T3 Code keeps, belong to an agent without usage access, or have used a model without a list price.`,
            ),
          ]
        : []),
    ],
  };
}
