import type {
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2ShellThreadStatus,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_STALL_WATCHDOG_SETTINGS,
  type StallWatchdogSettings,
} from "@t3tools/contracts/stallWatchdog";

export type StallTrigger =
  | "cut_by_restart"
  | "failed_run"
  | "unanswered_message"
  | "promised_next_step"
  | "cut_mid_sentence"
  | "silent_run"
  | "wait_cycle"
  /** A settled turn the regex did not flag. Only the settle hook uses it, when every turn is judged. */
  | "turn_ended";

/** What the server recorded about a thread. Nothing here is the agent's own account of its progress. */
export interface ThreadFacts {
  readonly status: OrchestrationV2ShellThreadStatus;
  /** Rises with every recorded message, tool call and command; the progress counter. */
  readonly itemCount: number;
  readonly lastActivityMs: number;
  readonly latestRunCompletedAtMs: number | null;
  readonly lastErrorClass: OrchestrationV2ProviderFailureClass | null;
  readonly stopRequested: boolean;
  /** A question, approval, plan or limit the owner has to answer. */
  readonly waitingOnOwner: boolean;
  readonly hasBackgroundWork: boolean;
  readonly inWaitCycle: boolean;
  readonly lastMessage: { readonly role: string; readonly text: string } | null;
}

const MINUTE_MS = 60_000;
/** A run that failed this close to the server's start was cut by the restart, not by its own work. */
const RESTART_CUT_BEFORE_MS = 2 * MINUTE_MS;
const RESTART_CUT_AFTER_MS = MINUTE_MS;

/** A build or a subagent can run this long without the thread recording anything. */
const SILENT_RUN_WITH_BACKGROUND_WORK_MS = 45 * MINUTE_MS;

type StallTiming = Pick<StallWatchdogSettings, "quietMinutes" | "silentRunMinutes">;

/** How long a trigger must hold with no recorded progress before it is acted on. */
const quietMsFor = (
  trigger: StallTrigger,
  facts: Pick<ThreadFacts, "hasBackgroundWork">,
  timing: StallTiming,
) => {
  if (trigger === "cut_by_restart") return 2 * MINUTE_MS;
  if (trigger !== "silent_run") return timing.quietMinutes * MINUTE_MS;
  const silentMs = timing.silentRunMinutes * MINUTE_MS;
  return facts.hasBackgroundWork
    ? Math.max(silentMs, SILENT_RUN_WITH_BACKGROUND_WORK_MS)
    : silentMs;
};

const PROMISE_TAIL_CHARS = 400;
const PROMISE =
  /\b(i['’]ll|i will|i am going to|i'm going to|next,? i|then i|after that|once (it|that|they|this))\b|אבדוק|אמשיך|אעדכן|אשלח|אחר כך א|לאחר מכן א/i;
const NO_REPLY = /^no response requested\.?$/i;
const ENDS_A_THOUGHT = /[.!?:;…)\]`*"'”’»>|\d]$|[\p{Extended_Pictographic}]$/u;

const ACTIVE_STATUSES: ReadonlyArray<OrchestrationV2ShellThreadStatus> = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
];

/**
 * The cheap gate: a reason to look closer, from recorded facts alone. Null when nothing looks
 * owed, or when the owner turned the trigger off.
 */
export function detectTrigger(
  facts: ThreadFacts,
  serverStartedAtMs: number,
  enabled: Readonly<Record<StallTrigger, boolean>> = DEFAULT_STALL_WATCHDOG_SETTINGS.triggers,
): StallTrigger | null {
  const trigger = detectAnyTrigger(facts, serverStartedAtMs);
  return trigger !== null && enabled[trigger] ? trigger : null;
}

/** The cheap gate before the owner's trigger switches are applied. */
export function detectAnyTrigger(
  facts: ThreadFacts,
  serverStartedAtMs: number,
): StallTrigger | null {
  if (facts.waitingOnOwner || facts.stopRequested || facts.lastErrorClass === "usage_limit") {
    return null;
  }
  if (ACTIVE_STATUSES.includes(facts.status)) {
    if (facts.inWaitCycle) return "wait_cycle";
    return facts.status === "running" ? "silent_run" : null;
  }
  if (facts.status === "failed" || facts.status === "interrupted") {
    const completedAt = facts.latestRunCompletedAtMs;
    const cutByRestart =
      completedAt !== null &&
      completedAt >= serverStartedAtMs - RESTART_CUT_BEFORE_MS &&
      completedAt <= serverStartedAtMs + RESTART_CUT_AFTER_MS;
    return cutByRestart ? "cut_by_restart" : "failed_run";
  }
  if (facts.status !== "completed") return null;
  const last = facts.lastMessage;
  if (last === null) return null;
  const text = last.text.trim();
  if (last.role !== "assistant") return "unanswered_message";
  if (text === "" || NO_REPLY.test(text)) return "unanswered_message";
  if (PROMISE.test(text.slice(-PROMISE_TAIL_CHARS))) return "promised_next_step";
  return ENDS_A_THOUGHT.test(text) ? null : "cut_mid_sentence";
}

export interface Watch {
  readonly trigger: StallTrigger;
  readonly itemCount: number;
  /** suspect: seen once, a soft warning. cleared: looked at and left alone until it moves. */
  readonly stage: "suspect" | "cleared";
}

/**
 * Two looks before acting: the first only notes the thread, the second acts when the
 * progress counter has not moved and the quiet time has passed.
 */
export function observe(
  previous: Watch | undefined,
  facts: ThreadFacts,
  trigger: StallTrigger | null,
  nowMs: number,
  timing: StallTiming = DEFAULT_STALL_WATCHDOG_SETTINGS,
): { readonly watch: Watch | undefined; readonly due: boolean } {
  if (trigger === null) return { watch: undefined, due: false };
  if (
    previous === undefined ||
    previous.trigger !== trigger ||
    previous.itemCount !== facts.itemCount
  ) {
    return { watch: { trigger, itemCount: facts.itemCount, stage: "suspect" }, due: false };
  }
  if (previous.stage === "cleared") return { watch: previous, due: false };
  return {
    watch: previous,
    due: nowMs - facts.lastActivityMs >= quietMsFor(trigger, facts, timing),
  };
}

type NudgeLimits = Pick<
  StallWatchdogSettings,
  "maxNudges" | "nudgeCooldownMinutes" | "nudgeWindowHours"
>;

export const nudgeWindowMs = (limits: Pick<StallWatchdogSettings, "nudgeWindowHours">) =>
  limits.nudgeWindowHours * 60 * MINUTE_MS;

/** nudge again, wait out the cooldown, or give the thread to the owner. */
export function nudgeBudget(
  nudgedAtMs: ReadonlyArray<number>,
  nowMs: number,
  limits: NudgeLimits = DEFAULT_STALL_WATCHDOG_SETTINGS,
): "nudge" | "cooling_down" | "give_up" {
  const recent = nudgedAtMs.filter((at) => nowMs - at < nudgeWindowMs(limits));
  if (recent.length >= limits.maxNudges) return "give_up";
  const cooldownMs = limits.nudgeCooldownMinutes * MINUTE_MS;
  return recent.some((at) => nowMs - at < cooldownMs) ? "cooling_down" : "nudge";
}

/** Threads on a cycle of waits: each waits for a thread that, directly or not, waits for it. */
export function threadsInWaitCycles<Id>(
  waitsOn: ReadonlyMap<Id, ReadonlyArray<Id>>,
): ReadonlySet<Id> {
  const inCycle = new Set<Id>();
  for (const start of waitsOn.keys()) {
    const seen = new Set<Id>();
    const stack = [...(waitsOn.get(start) ?? [])];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (current === start) {
        inCycle.add(start);
        break;
      }
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push(...(waitsOn.get(current) ?? []));
    }
  }
  return inCycle;
}

export const TRIGGER_REASON: Readonly<Record<StallTrigger, string>> = {
  cut_by_restart: "a server restart cut its last turn, and the turn was not resumed",
  failed_run: "its last turn failed and nothing ran after it",
  unanswered_message: "a message it received got no real answer",
  promised_next_step: "its last message says what it will do next, and nothing ran after it",
  cut_mid_sentence: "its last message stops in the middle",
  silent_run: "its turn is running but has recorded nothing for a long time",
  wait_cycle: "it waits for a thread that is waiting for it",
  turn_ended: "its turn ended, and the recorded facts may still show unfinished work",
};
