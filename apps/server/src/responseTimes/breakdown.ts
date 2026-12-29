import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import type { ResponseTimeActivity, ThreadResponse } from "@t3tools/contracts/responseTimes";

/** A run that started, with times in epoch milliseconds. */
export interface ResponseRun {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly status: OrchestrationV2RunStatus;
  readonly startedAt: number;
  /** Null while the agent works. */
  readonly endedAt: number | null;
  /** Earlier work of the thread woke the agent, so this run goes on with the same response. */
  readonly continues: boolean;
}

export interface ResponseRuns {
  readonly runs: readonly [ResponseRun, ...ReadonlyArray<ResponseRun>];
  readonly startedAt: number;
  /** Null while the thread is still at it. */
  readonly endedAt: number | null;
  readonly outcome: ThreadResponse["outcome"];
}

/** Something that took time: a recorded step, or what the agent waited for between two runs. */
export interface Occupation {
  readonly activity: ResponseTimeActivity;
  readonly label: string;
}

/** A recorded step. One with the activity `agent` is the model writing. */
export interface Step extends Occupation {
  /** Tells different steps with the same label from repeats of one. */
  readonly content: string;
  readonly startedAt: number;
  /** Infinity while it runs. */
  readonly endedAt: number;
  readonly failed: boolean;
}

export interface Spent extends Occupation {
  readonly ms: number;
}

export interface SpentOnStep extends Spent {
  readonly count: number;
  readonly different: number;
  readonly failed: number;
  readonly failedMs: number;
  /** When the first of them started. */
  readonly firstAt: number;
}

export interface Breakdown {
  readonly durationMs: number;
  readonly activities: ReadonlyArray<{
    readonly activity: ResponseTimeActivity;
    readonly ms: number;
  }>;
  readonly steps: ReadonlyArray<SpentOnStep>;
}

function outcomeOf(status: OrchestrationV2RunStatus): NonNullable<ResponseRuns["outcome"]> {
  if (status === "failed") return "failed";
  return status === "interrupted" || status === "cancelled" ? "stopped" : "completed";
}

/**
 * Splits a thread's runs, oldest first, into responses. `waiting`: the thread still waits for
 * background work, so its last response goes on although no run is active.
 */
export function groupResponses(
  runs: ReadonlyArray<ResponseRun>,
  waiting: boolean,
): ReadonlyArray<ResponseRuns> {
  const groups: Array<[ResponseRun, ...Array<ResponseRun>]> = [];
  for (const run of runs) {
    const current = groups.at(-1);
    if (run.continues && current !== undefined) current.push(run);
    else groups.push([run]);
  }
  return groups.map((group, index) => {
    const last = group.at(-1) ?? group[0];
    const next = groups[index + 1]?.[0];
    const endedAt =
      next === undefined && waiting ? null : (last.endedAt ?? next?.startedAt ?? null);
    return {
      runs: group,
      startedAt: group[0].startedAt,
      endedAt,
      outcome: endedAt === null ? null : outcomeOf(last.status),
    };
  });
}

/** Beside background work, a shorter pause is the model thinking and a longer one is a wait for it. */
const WAIT_MIN_MS = 30_000;

const AGENT: Occupation = { activity: "agent", label: "" };

/**
 * Until when the agent waited for a step. Once it writes again, or goes on after a later step is
 * done, this one runs in the background. `steps` are in the order they started.
 */
function heldUntil(step: Step, steps: ReadonlyArray<Step>, index: number): number {
  let firstDone = Infinity;
  for (let at = index + 1; ; at++) {
    const later = steps[at];
    if (later === undefined || later.startedAt >= step.endedAt) return step.endedAt;
    if (later.startedAt >= firstDone) return firstDone;
    if (later.activity !== "agent") firstDone = Math.min(firstDone, later.endedAt);
    else if (later.startedAt > step.startedAt) return later.startedAt;
  }
}

/** What a pause waited for: the last work to end in it, else the next to end after it. */
function awaitedIn(steps: ReadonlyArray<Step>, from: number, to: number) {
  let ended: Step | undefined;
  let next: Step | undefined;
  for (const step of steps) {
    if (step.activity === "agent" || step.startedAt >= to || step.endedAt <= from) continue;
    if (step.endedAt <= to) {
      if (ended === undefined || step.endedAt > ended.endedAt) ended = step;
    } else if (next === undefined || step.endedAt < next.endedAt) next = step;
  }
  return { ended, next };
}

/**
 * Gives every moment of a response one occupation. Steps overlap: tools run in parallel, and a
 * command or a subagent can go on in the background while the model works on.
 */
export function breakDown(input: {
  /** Each run with what the agent waited for before it, null for the first. */
  readonly runs: ReadonlyArray<{
    readonly startedAt: number;
    readonly endedAt: number;
    readonly wait: Occupation | null;
  }>;
  readonly steps: ReadonlyArray<Step>;
  /** When the response ended, or now. */
  readonly endedAt: number;
  /** What a response without an active run still waits for. */
  readonly waitingFor: Occupation | null;
}): Breakdown {
  const steps = input.steps.toSorted((a, b) => a.startedAt - b.startedAt);
  const waits: Array<Step> = [];
  const activities = new Map<ResponseTimeActivity, number>();
  const labels = new Map<string, Spent & { readonly failedMs: number }>();
  const keyOf = ({ activity, label }: Occupation) => `${activity}\n${label}`;
  const spend = (on: Occupation & { readonly failed?: boolean }, ms: number) => {
    const { activity, label } = on;
    if (ms <= 0) return;
    activities.set(activity, (activities.get(activity) ?? 0) + ms);
    if (label === "") return;
    const key = keyOf(on);
    const { ms: before = 0, failedMs = 0 } = labels.get(key) ?? {};
    labels.set(key, {
      activity,
      label,
      ms: before + ms,
      failedMs: failedMs + (on.failed ? ms : 0),
    });
  };

  const spendRun = (from: number, to: number) => {
    const spans = steps.flatMap((step, index) => {
      if (step.startedAt >= to || step.endedAt <= from) return [];
      const until =
        step.startedAt < from
          ? from
          : step.activity === "agent"
            ? step.endedAt
            : heldUntil(step, steps, index);
      return [{ step, until }];
    });
    const bounds = [
      ...new Set([
        from,
        to,
        ...spans.flatMap(({ step, until }) => [step.startedAt, until, step.endedAt]),
      ]),
    ]
      .filter((at) => at >= from && at <= to)
      .toSorted((a, b) => a - b);

    let next = 0;
    let active: typeof spans = [];
    let pausedAt: number | undefined;
    const endPause = (at: number) => {
      if (pausedAt === undefined) return;
      const { ended, next: later } = awaitedIn(steps, pausedAt, at);
      const wait = at - pausedAt >= WAIT_MIN_MS ? (ended ?? later) : undefined;
      spend(wait ?? AGENT, at - pausedAt);
      pausedAt = undefined;
    };
    const rank = ({ activity }: Step) => (activity === "user" ? 2 : activity === "agent" ? 0 : 1);
    for (const [index, at] of bounds.entries()) {
      const until = bounds[index + 1];
      if (until === undefined) break;
      for (let span = spans[next]; span !== undefined && span.step.startedAt <= at;) {
        active.push(span);
        span = spans[++next];
      }
      active = active.filter(({ step }) => step.endedAt > at);
      // Of parallel steps, the one that ends last is what the agent waited for.
      let holding: (typeof spans)[number] | undefined;
      for (const span of active) {
        if (span.until <= at) continue;
        const ahead =
          holding === undefined
            ? 1
            : rank(span.step) - rank(holding.step) || span.until - holding.until;
        // On a tie it is the later one: the earlier went on in the background.
        if (ahead >= 0) holding = span;
      }
      if (holding === undefined && active.length > 0) {
        pausedAt ??= at;
        continue;
      }
      endPause(at);
      spend(holding?.step ?? AGENT, until - at);
    }
    endPause(to);
  };

  const spendWait = (step: Step | undefined, wait: Occupation | null, from: number, to: number) => {
    if (to <= from) return;
    if (step === undefined && wait !== null) {
      waits.push({ ...wait, content: wait.label, startedAt: from, endedAt: to, failed: false });
    }
    spend(step ?? wait ?? AGENT, to - from);
  };

  let at = input.runs[0]?.startedAt ?? input.endedAt;
  const startedAt = at;
  for (const run of input.runs) {
    // Only the limit holds a run back that a usage limit cut, whatever else ends meanwhile.
    const { ended } = awaitedIn(steps, at, run.startedAt);
    spendWait(run.wait?.activity === "provider" ? undefined : ended, run.wait, at, run.startedAt);
    spendRun(Math.max(at, run.startedAt), run.endedAt);
    at = Math.max(at, run.endedAt);
  }
  spendWait(awaitedIn(steps, at, input.endedAt).next, input.waitingFor, at, input.endedAt);

  const byLabel = Map.groupBy([...steps, ...waits], keyOf);
  return {
    durationMs: input.endedAt - startedAt,
    activities: [...activities]
      .map(([activity, ms]) => ({ activity, ms }))
      .toSorted((a, b) => b.ms - a.ms),
    steps: [...labels.entries()]
      .map(([key, spent]) => {
        const same = byLabel.get(key) ?? [];
        return {
          ...spent,
          count: same.length,
          different: new Set(same.map((step) => step.content)).size,
          failed: same.filter((step) => step.failed).length,
          firstAt: same[0]?.startedAt ?? startedAt,
        };
      })
      .toSorted((a, b) => b.ms - a.ms),
  };
}
