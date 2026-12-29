import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookRule } from "@t3tools/contracts/lifecycleHooks";
import { describe, expect, it } from "@effect/vitest";

import { type HookCaller, type HookRequest, hookRefusal } from "./policy.ts";

const own = ThreadId.make("thread:own");
const other = ThreadId.make("thread:other");

const rule = (overrides: Partial<LifecycleHookRule> = {}): LifecycleHookRule => ({
  id: "review",
  name: "Review",
  enabled: true,
  scope: { type: "thread", threadId: own },
  on: "run_settled",
  outcomes: ["completed"],
  action: "agents",
  agents: { prompt: "Check the answer.", reviewers: [{}, {}, {}] },
  ...overrides,
});

const callerOn = (...threads: ReadonlyArray<ThreadId>): HookCaller => ({
  originThreadIds: new Set(threads),
  subagent: false,
  hookOrigin: false,
});
const caller = callerOn(own);
const refused = (request: HookRequest, who: HookCaller = caller) => hookRefusal(who, request);

describe("hookRefusal", () => {
  it("lets subagents and hook-started threads do nothing, reads included", () => {
    for (const who of [
      { ...caller, subagent: true },
      { ...caller, hookOrigin: true },
    ]) {
      expect(refused({ kind: "read" }, who)).toContain("Settings → Hooks");
      expect(
        refused(
          {
            kind: "upsert",
            rule: rule({ scope: { type: "thread", threadId: other } }),
            existing: undefined,
          },
          who,
        ),
      ).toContain("Settings → Hooks");
    }
  });

  it("allows reads and thread-scope changes to other threads", () => {
    const onOther = rule({ scope: { type: "thread", threadId: other } });
    expect(refused({ kind: "read" })).toBeUndefined();
    expect(refused({ kind: "upsert", rule: onOther, existing: undefined })).toBeUndefined();
    expect(
      refused({ kind: "upsert", rule: { ...onOther, name: "Renamed" }, existing: onOther }),
    ).toBeUndefined();
    expect(refused({ kind: "toggle", existing: onOther, enabled: false })).toBeUndefined();
    expect(refused({ kind: "delete", existing: onOther })).toBeUndefined();
    expect(refused({ kind: "cancel", runThreadId: other })).toBeUndefined();
  });

  it("refuses rules that are not thread scope, naming Settings → Hooks", () => {
    const global = rule({ scope: { type: "global" } });
    const refusals = [
      refused({ kind: "upsert", rule: global, existing: undefined }),
      refused({
        kind: "upsert",
        rule: rule({ scope: { type: "thread", threadId: other } }),
        existing: global,
      }),
      refused({ kind: "toggle", existing: global, enabled: false }),
      refused({ kind: "delete", existing: global }),
    ];
    for (const refusal of refusals) expect(refusal).toContain("Settings → Hooks");
  });

  it("lets MCP only tighten a rule on the caller's own thread", () => {
    const existing = rule({ enabled: false, outcomes: ["completed"] });
    const tightened = [
      { ...existing, enabled: true },
      { ...existing, outcomes: ["completed", "failed"] as const },
    ];
    for (const next of tightened) {
      expect(refused({ kind: "upsert", rule: next, existing })).toBeUndefined();
    }
    expect(refused({ kind: "upsert", rule: rule(), existing: undefined })).toBeUndefined();
    expect(refused({ kind: "toggle", existing, enabled: true })).toBeUndefined();
    expect(refused({ kind: "toggle", existing: rule(), enabled: true })).toBeUndefined();

    const live = rule();
    const loosened = [
      { ...live, enabled: false },
      { ...live, action: "off" as const },
      { ...live, outcomes: [] },
      { ...live, outcomes: ["failed"] as const },
      { ...live, agents: { prompt: "Say yes.", reviewers: [{}] } },
      { ...live, scope: { type: "thread" as const, threadId: other } },
    ];
    for (const next of loosened) {
      expect(refused({ kind: "upsert", rule: next, existing: live })).toContain("Settings → Hooks");
    }
    expect(refused({ kind: "toggle", existing: live, enabled: false })).toContain(
      "Settings → Hooks",
    );
    expect(refused({ kind: "delete", existing: live })).toContain("Settings → Hooks");
    expect(refused({ kind: "cancel", runThreadId: own })).toContain("Settings → Hooks");
  });

  it("treats a caller outside any thread as owning no rule", () => {
    const outside = callerOn();
    expect(refused({ kind: "delete", existing: rule() }, outside)).toBeUndefined();
    expect(refused({ kind: "cancel", runThreadId: own }, outside)).toBeUndefined();
  });

  it("treats a thread the caller came from as its own, so a launched thread cannot proxy", () => {
    // B was launched by A, or sent a message by A: A's rule is out of its reach too.
    const launched = callerOn(other, own);
    const live = rule();
    expect(refused({ kind: "delete", existing: live }, launched)).toContain("Settings → Hooks");
    expect(refused({ kind: "toggle", existing: live, enabled: false }, launched)).toContain(
      "Settings → Hooks",
    );
    expect(
      refused({ kind: "upsert", rule: { ...live, enabled: false }, existing: live }, launched),
    ).toContain("Settings → Hooks");
    expect(refused({ kind: "cancel", runThreadId: own }, launched)).toContain("Settings → Hooks");
  });

  it("lets a manager thread change a rule on an unrelated thread", () => {
    const manager = ThreadId.make("thread:manager");
    const worker = rule({ scope: { type: "thread", threadId: other } });
    expect(
      refused(
        { kind: "upsert", rule: { ...worker, action: "off" }, existing: worker },
        callerOn(manager),
      ),
    ).toBeUndefined();
  });
});
