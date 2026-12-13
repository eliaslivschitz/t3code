import { describe, expect, it } from "@effect/vitest";

import {
  detectTrigger,
  nudgeBudget,
  observe,
  threadsInWaitCycles,
  type ThreadFacts,
} from "./stallDetection.ts";

const MINUTE = 60_000;
const BOOT = 1_000 * MINUTE;

const facts = (overrides: Partial<ThreadFacts> = {}): ThreadFacts => ({
  status: "completed",
  itemCount: 10,
  lastActivityMs: BOOT,
  latestRunCompletedAtMs: BOOT,
  lastErrorClass: null,
  stopRequested: false,
  waitingOnOwner: false,
  hasBackgroundWork: false,
  inWaitCycle: false,
  lastMessage: { role: "assistant", text: "Done. Both files are committed." },
  ...overrides,
});

describe("detectTrigger", () => {
  it("leaves a finished thread alone", () => {
    expect(detectTrigger(facts(), BOOT)).toBeNull();
  });

  it("sees a turn the restart cut, the way a closed Cursor session reports it", () => {
    const cut = facts({
      status: "failed",
      lastErrorClass: "transport_error",
      latestRunCompletedAtMs: BOOT - 3_000,
    });
    expect(detectTrigger(cut, BOOT)).toBe("cut_by_restart");
  });

  it("calls a failure far from the restart a failed run", () => {
    const failed = facts({ status: "failed", latestRunCompletedAtMs: BOOT + 30 * MINUTE });
    expect(detectTrigger(failed, BOOT)).toBe("failed_run");
  });

  it("does not touch a thread the owner stopped, one out of quota, or one asking the owner", () => {
    expect(detectTrigger(facts({ status: "interrupted", stopRequested: true }), BOOT)).toBeNull();
    expect(detectTrigger(facts({ status: "failed", lastErrorClass: "usage_limit" }), BOOT)).toBe(
      null,
    );
    expect(
      detectTrigger(
        facts({ waitingOnOwner: true, lastMessage: { role: "assistant", text: "I'll wait" } }),
        BOOT,
      ),
    ).toBeNull();
  });

  it("sees a message that got no real answer", () => {
    expect(
      detectTrigger(
        facts({ lastMessage: { role: "assistant", text: "No response requested." } }),
        BOOT,
      ),
    ).toBe("unanswered_message");
    expect(
      detectTrigger(facts({ lastMessage: { role: "user", text: "Queue Lite 34 now." } }), BOOT),
    ).toBe("unanswered_message");
  });

  it("sees a promised next step, in English and in Hebrew", () => {
    expect(
      detectTrigger(
        facts({
          lastMessage: { role: "assistant", text: "Built. I'll queue both once it restarts." },
        }),
        BOOT,
      ),
    ).toBe("promised_next_step");
    expect(
      detectTrigger(
        facts({ lastMessage: { role: "assistant", text: "השרת עלה. אבדוק שהתהליכים רצים." } }),
        BOOT,
      ),
    ).toBe("promised_next_step");
  });

  it("sees a message cut in the middle", () => {
    expect(
      detectTrigger(
        facts({ lastMessage: { role: "assistant", text: "The processes run from the" } }),
        BOOT,
      ),
    ).toBe("cut_mid_sentence");
  });

  it("flags a running turn only as silent, or as a wait cycle", () => {
    expect(detectTrigger(facts({ status: "running" }), BOOT)).toBe("silent_run");
    expect(detectTrigger(facts({ status: "running", inWaitCycle: true }), BOOT)).toBe("wait_cycle");
    expect(detectTrigger(facts({ status: "queued" }), BOOT)).toBeNull();
  });
});

describe("observe", () => {
  const stuck = facts({ status: "failed", latestRunCompletedAtMs: BOOT + 60 * MINUTE });

  it("only notes a thread the first time, then acts once the quiet time has passed", () => {
    const first = observe(undefined, stuck, "failed_run", BOOT + 20 * MINUTE);
    expect(first).toEqual({
      watch: { trigger: "failed_run", itemCount: 10, stage: "suspect" },
      due: false,
    });
    expect(observe(first.watch, stuck, "failed_run", BOOT + 5 * MINUTE).due).toBe(false);
    expect(observe(first.watch, stuck, "failed_run", BOOT + 11 * MINUTE).due).toBe(true);
  });

  it("starts over when the progress counter moves", () => {
    const first = observe(undefined, stuck, "failed_run", BOOT + 20 * MINUTE);
    const moved = observe(
      first.watch,
      { ...stuck, itemCount: 11 },
      "failed_run",
      BOOT + 40 * MINUTE,
    );
    expect(moved.due).toBe(false);
    expect(moved.watch?.itemCount).toBe(11);
  });

  it("gives a silent run with a build or subagent more time", () => {
    const running = facts({ status: "running" });
    const watch = observe(undefined, running, "silent_run", BOOT).watch;
    expect(observe(watch, running, "silent_run", BOOT + 25 * MINUTE).due).toBe(true);
    const building = { ...running, hasBackgroundWork: true };
    expect(observe(watch, building, "silent_run", BOOT + 25 * MINUTE).due).toBe(false);
    expect(observe(watch, building, "silent_run", BOOT + 46 * MINUTE).due).toBe(true);
  });

  it("leaves a cleared thread alone until it moves, and forgets one with no trigger", () => {
    const cleared = { trigger: "failed_run", itemCount: 10, stage: "cleared" } as const;
    expect(observe(cleared, stuck, "failed_run", BOOT + 600 * MINUTE).due).toBe(false);
    expect(observe(cleared, stuck, null, BOOT).watch).toBeUndefined();
  });
});

describe("nudgeBudget", () => {
  const now = BOOT + 600 * MINUTE;

  it("nudges, cools down for half an hour, and gives up after two in three hours", () => {
    expect(nudgeBudget([], now)).toBe("nudge");
    expect(nudgeBudget([now - 10 * MINUTE], now)).toBe("cooling_down");
    expect(nudgeBudget([now - 40 * MINUTE], now)).toBe("nudge");
    expect(nudgeBudget([now - 100 * MINUTE, now - 40 * MINUTE], now)).toBe("give_up");
    expect(nudgeBudget([now - 300 * MINUTE, now - 200 * MINUTE], now)).toBe("nudge");
  });
});

describe("threadsInWaitCycles", () => {
  it("finds threads that wait for each other, and not the ones waiting on them", () => {
    const waits = new Map([
      ["a", ["b"]],
      ["b", ["c"]],
      ["c", ["a"]],
      ["d", ["a"]],
      ["e", ["f"]],
    ]);
    expect([...threadsInWaitCycles(waits)].toSorted()).toEqual(["a", "b", "c"]);
  });
});
