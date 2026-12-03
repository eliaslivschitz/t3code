type Activity = {
  readonly threadId: string;
  readonly role: "user" | "assistant";
  readonly timestampMs: number;
};

const sessionGapMs = 30 * 60_000;
const emptyTotals = () => ({ dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 });

function addDay(events: readonly Activity[], totals: ReturnType<typeof emptyTotals>) {
  const intervals = new Map<string, { start: number; end: number }>();
  const touched = new Set<string>();
  let sessionStart = 0;
  let sessionEnd = 0;
  let lastHuman = -Infinity;
  let firstHuman: number | undefined;

  for (const { role, threadId, timestampMs } of events) {
    if (role === "user") {
      firstHuman ??= timestampMs;
      totals.messageCount++;
      if (timestampMs - lastHuman > sessionGapMs) {
        totals.sessionMs += sessionEnd - sessionStart;
        sessionStart = timestampMs;
        touched.clear();
      }
      lastHuman = timestampMs;
      sessionEnd = timestampMs;
      touched.add(threadId);
      if (!intervals.has(threadId))
        intervals.set(threadId, { start: timestampMs, end: timestampMs });
    } else if (timestampMs - lastHuman <= sessionGapMs && touched.has(threadId)) {
      sessionEnd = timestampMs;
    }
    const interval = intervals.get(threadId);
    if (interval) interval.end = timestampMs;
  }
  if (firstHuman === undefined) return;
  totals.dailySpanMs += events[events.length - 1]!.timestampMs - firstHuman;
  totals.sessionMs += sessionEnd - sessionStart;
  let coveredUntil = -Infinity;
  for (const { start, end } of intervals.values()) {
    totals.threadUnionMs += Math.max(0, end - Math.max(coveredUntil, start));
    coveredUntil = Math.max(coveredUntil, end);
  }
}

export function calculateDevHours(events: readonly Activity[], timeZone: string) {
  const calendar = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const project = emptyTotals();
  const threads = new Map<string, ReturnType<typeof emptyTotals>>();
  const days: Array<{ day: string } & ReturnType<typeof emptyTotals>> = [];
  const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);
  let dayKey: string | undefined;
  let day: Activity[] = [];
  const byThread = new Map<string, Activity[]>();
  function finishDay() {
    if (!dayKey || day.length === 0) return;
    const totals = emptyTotals();
    addDay(day, totals);
    days.push({ day: dayKey, ...totals });
    project.dailySpanMs += totals.dailySpanMs;
    project.threadUnionMs += totals.threadUnionMs;
    project.sessionMs += totals.sessionMs;
    project.messageCount += totals.messageCount;
    for (const [threadId, entries] of byThread) {
      const totals = threads.get(threadId) ?? emptyTotals();
      addDay(entries, totals);
      threads.set(threadId, totals);
    }
    day = [];
    byThread.clear();
  }
  for (const event of sorted) {
    const date = calendar.format(event.timestampMs);
    if (date !== dayKey) {
      finishDay();
      dayKey = date;
    }
    day.push(event);
    const entries = byThread.get(event.threadId);
    if (entries) entries.push(event);
    else byThread.set(event.threadId, [event]);
  }
  finishDay();
  return { project, threads, days };
}
