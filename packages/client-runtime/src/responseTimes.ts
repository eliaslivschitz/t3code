import {
  LONG_RESPONSE_MS,
  type ResponseTimeActivity,
  type ResponseTimeCheck,
  type ResponseTimeVerdict,
  type ThreadResponse,
  type ThreadResponseTimes,
} from "@t3tools/contracts/responseTimes";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, type M } from "gt-i18n";

import { formatWorkingDurationLabel } from "./state/models.ts";

const MINUTE_MS = 60_000;

const ACTIVITY_LABELS: Record<ResponseTimeActivity, string> = {
  agent: msg("Thinking and writing"),
  commands: msg("Running commands"),
  tools: msg("Other tools"),
  subagents: msg("Waiting for other agents"),
  user: msg("Waiting for you"),
  compaction: msg("Compacting the conversation"),
  provider: msg("Provider limits and errors"),
  idle: msg("Nothing running"),
};

const VERDICT_LABELS: Record<ResponseTimeVerdict, string> = {
  justified: msg("Justified"),
  partly: msg("Partly justified"),
  unjustified: msg("Not justified"),
};

export function responseTimesCopy(m: M) {
  return {
    heading: m(msg`Answers over ${{ minutes: LONG_RESPONSE_MS / MINUTE_MS }} minutes`),
    justify: m(msg`Justify`),
    checking: m(msg`Checking…`),
    failed: m(msg`The check did not finish. Try again.`),
    unexplained: m(msg`Only the times could be measured. Check again for an explanation.`),
    faster: m(msg`What would have been faster`),
    activities: m(msg`Where the time went`),
    steps: m(msg`Longest steps`),
    again: m(msg`Check again`),
    more: m(msg`Show more`),
  };
}

const spent = (ms: number, m: M) =>
  ms < LONG_RESPONSE_MS ? formatDuration(ms, m) : formatWorkingDurationLabel(ms, m);

function checkView(check: ResponseTimeCheck, tookMs: number, m: M) {
  const percentOf = (ms: number) => Math.round((100 * ms) / Math.max(1, check.durationMs));
  const { explanation } = check;
  return {
    verdict: explanation?.verdict ?? null,
    verdictLabel: m(explanation ? VERDICT_LABELS[explanation.verdict] : msg`No verdict`),
    why: explanation?.why ?? null,
    faster: explanation?.faster ?? null,
    activities: check.activities.flatMap(({ activity, ms }) => {
      const percent = percentOf(ms);
      return percent === 0
        ? []
        : [{ id: activity, label: m(ACTIVITY_LABELS[activity]), duration: spent(ms, m), percent }];
    }),
    steps: check.steps.map(({ activity, label, count, ms }) => ({
      id: `${activity}:${label}`,
      label: count === 1 ? label : `${label} ×${count}`,
      duration: spent(ms, m),
    })),
    /** Said when the response went on after it was checked. */
    covers:
      tookMs - check.durationMs < MINUTE_MS
        ? null
        : m(msg`Covers the first ${{ duration: spent(check.durationMs, m) }}`),
  };
}

/** `nowMs` is the environment's time; a minute of precision is enough. */
export function responseTimesView(
  { latest, typicalMs, long }: ThreadResponseTimes,
  nowMs: number,
  m: M,
  locale: string | undefined,
) {
  const tookMs = ({ startedAt, endedAt }: ThreadResponse) =>
    Math.max(0, (endedAt === null ? nowMs : Date.parse(endedAt)) - Date.parse(startedAt));
  const latestLine = (response: ThreadResponse) => {
    const duration = spent(tookMs(response), m);
    switch (response.outcome) {
      case null:
        return tookMs(response) < MINUTE_MS
          ? m(msg`Just started`)
          : m(msg`Working for ${{ duration: formatWorkingDurationLabel(tookMs(response), m) }}`);
      case "completed":
        return m(msg`Last answer took ${{ duration }}`);
      case "failed":
        return m(msg`Last answer failed after ${{ duration }}`);
      case "stopped":
        return m(msg`Last answer stopped after ${{ duration }}`);
    }
  };
  const stateLabel = ({ outcome }: ThreadResponse) => {
    if (outcome === null) return m(msg`Running`);
    if (outcome === "failed") return m(msg`Failed`);
    return outcome === "stopped" ? m(msg`Stopped`) : null;
  };
  // A running answer becomes a long one while the list is on screen.
  const listed =
    latest !== null &&
    latest.endedAt === null &&
    tookMs(latest) >= LONG_RESPONSE_MS &&
    !long.some(({ runId }) => runId === latest.runId)
      ? [latest, ...long]
      : long;
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return {
    /** The thread's response times in one line; null before its first response. */
    summary:
      latest &&
      [
        latestLine(latest),
        ...(typicalMs === null ? [] : [m(msg`Usually ${{ duration: spent(typicalMs, m) }}`)]),
      ].join(" · "),
    long: listed.map((response) => ({
      runId: response.runId,
      // The clock ticks by the minute, so it can still read less for one the server listed.
      duration: formatWorkingDurationLabel(Math.max(LONG_RESPONSE_MS, tookMs(response)), m),
      detail: [stateLabel(response), format.format(Date.parse(response.startedAt))]
        .filter((part) => part !== null)
        .join(" · "),
      prompt: response.prompt,
      check: response.check && checkView(response.check, tookMs(response), m),
    })),
  };
}

export type LongResponseView = ReturnType<typeof responseTimesView>["long"][number];
