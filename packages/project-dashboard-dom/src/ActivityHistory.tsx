import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useState } from "react";

type Day = NonNullable<ProjectDashboard["days"]>[number];
const dayMs = 86_400_000;

function dayIndex(day: string) {
  return Math.floor(Date.parse(day + "T00:00:00Z") / dayMs);
}

export function activityIntervals(days: readonly Day[], windowDays: number | null) {
  if (!days.length) return [];
  const last = dayIndex(days[days.length - 1]!.day);
  const first = windowDays === null ? dayIndex(days[0]!.day) : last - windowDays + 1;
  const step = Math.max(1, Math.ceil((last - first + 1) / 31));
  const intervals = Array.from({ length: Math.ceil((last - first + 1) / step) }, (_, index) => ({
    start: first + index * step,
    end: Math.min(last, first + (index + 1) * step - 1),
    sessionMs: 0,
    prompts: 0,
    activeDays: 0,
  }));
  for (const day of days) {
    const index = Math.floor((dayIndex(day.day) - first) / step);
    const interval = intervals[index];
    if (!interval) continue;
    interval.sessionMs += day.sessionMs;
    interval.prompts += day.messageCount;
    interval.activeDays += Number(day.messageCount > 0);
  }
  return intervals;
}

export function formatActivityTime(ms: number, locale: string) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60)
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: "minute",
      unitDisplay: "short",
    }).format(minutes);
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "hour",
    unitDisplay: "short",
    maximumFractionDigits: 1,
  }).format(ms / 3_600_000);
}

export function ActivityHistory({
  days,
  locale,
  labels,
}: {
  days: readonly Day[];
  locale: string;
  labels: ProjectDashboardLabels;
}) {
  const [period, setPeriod] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const intervals = activityIntervals(days, period);
  const active = intervals.find((interval) => interval.start === selected);
  const totals = intervals.reduce(
    (sum, interval) => ({
      activeDays: sum.activeDays + interval.activeDays,
      prompts: sum.prompts + interval.prompts,
      sessionMs: sum.sessionMs + interval.sessionMs,
    }),
    { activeDays: 0, prompts: 0, sessionMs: 0 },
  );
  const maximum = Math.max(0, ...intervals.map((interval) => interval.sessionMs));
  const number = new Intl.NumberFormat(locale);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const formatDay = (index: number) => date.format(index * dayMs);
  function range(start: number, end: number) {
    return start === end ? formatDay(start) : date.formatRange(start * dayMs, end * dayMs);
  }
  return (
    <section className="pd-activity">
      <header className="pd-section-head">
        <h2>{labels.activity}</h2>
        <div role="group" aria-label={labels.period} className="pd-switch">
          {(
            [
              [null, labels.allTime],
              [90, labels.days90],
              [30, labels.days30],
            ] as const
          ).map(([value, label]) => (
            <button
              type="button"
              key={label}
              aria-pressed={period === value}
              onClick={() => {
                setPeriod(value);
                setSelected(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>
      {intervals.length ? (
        <>
          <div className="pd-activity-stats">
            <div className="pd-feature-stat">
              <span>{labels.sessionsEstimate}</span>
              <strong>{formatActivityTime(totals.sessionMs, locale)}</strong>
            </div>
            <dl>
              <div>
                <dt>{labels.activeDays}</dt>
                <dd>{number.format(totals.activeDays)}</dd>
              </div>
              <div>
                <dt>{labels.humanPrompts}</dt>
                <dd>{number.format(totals.prompts)}</dd>
              </div>
            </dl>
          </div>
          <div className="pd-plot">
            <div className="pd-scale" aria-hidden>
              <span>{formatActivityTime(maximum, locale)}</span>
              <span>{number.format(0)}</span>
            </div>
            <div className="pd-bars" role="group" aria-label={labels.activityRange}>
              {intervals.map((interval) => {
                const description = [
                  range(interval.start, interval.end),
                  formatActivityTime(interval.sessionMs, locale),
                  labels.humanPrompts + " " + number.format(interval.prompts),
                ].join(" · ");
                return (
                  <button
                    type="button"
                    className="pd-bar"
                    key={interval.start}
                    aria-label={description}
                    aria-pressed={active?.start === interval.start}
                    onClick={() =>
                      setSelected(active?.start === interval.start ? null : interval.start)
                    }
                  >
                    <span
                      style={{
                        height: maximum ? (100 * interval.sessionMs) / maximum + "%" : "0%",
                      }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="pd-chart-dates">
            <span>{formatDay(intervals[0]!.start)}</span>
            <span>{formatDay(intervals[intervals.length - 1]!.end)}</span>
          </div>
          <div className="pd-chart-caption" aria-live="polite">
            {active ? (
              <>
                <strong>{range(active.start, active.end)}</strong> ·{" "}
                {formatActivityTime(active.sessionMs, locale)} · {labels.humanPrompts}{" "}
                {number.format(active.prompts)}
              </>
            ) : (
              labels.activityHint
            )}
          </div>
        </>
      ) : (
        <p className="pd-empty">{labels.noActivity}</p>
      )}
    </section>
  );
}
