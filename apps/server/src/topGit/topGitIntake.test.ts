// @effect-diagnostics nodeBuiltinImport:off - test exercises Top Git decision client and durable intake.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  createTopGitDecisionClient,
  GEMINI_DECISION_URL,
  JEV_DECISION_URL,
  type DecisionAskFn,
} from "./topGitDecisionClient.ts";
import {
  listPendingTopGitIntake,
  replayPendingTopGitIntake,
  triageTopGitEvent,
} from "./topGitIntake.ts";
import { loadAllTopGitTasks } from "./topGitTasks.ts";

function makeTempRoot() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-topgit-intake-"));
  return {
    root,
    dispose: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

describe("topGitDecisionClient", () => {
  it("falls back from Jev to Gemini on quota errors and validates choices strictly", async () => {
    const urls: string[] = [];
    let currentTime = 1_000;
    const ask = createTopGitDecisionClient({
      jevKey: "jev-secret-key",
      geminiKey: "gemini-secret-key",
      now: () => currentTime,
      fetchImpl: async (url) => {
        urls.push(url);
        if (url === JEV_DECISION_URL) {
          return new Response("quota exceeded jev-secret-key", { status: 429 });
        }
        return new Response(
          JSON.stringify({
            model: "gemini-decision-1",
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { chat_only: 0.1, new_task: 0.9 },
                confidence: 0.9,
              },
            },
          }),
          { status: 200 },
        );
      },
    });

    const req = {
      state: "Fix crash on startup",
      questions: {
        routing: {
          type: "choice" as const,
          instructions: "Route message",
          criteria: { chat_only: "Chat", new_task: "Task" },
        },
      },
    };
    const first = await ask(req, new AbortController().signal);
    assert.strictEqual(first.engine, "gemini");
    assert.deepStrictEqual(urls, [JEV_DECISION_URL, GEMINI_DECISION_URL]);

    // Within 60s window, Jev is skipped directly to Gemini.
    currentTime += 10_000;
    const second = await ask(req, new AbortController().signal);
    assert.strictEqual(second.engine, "gemini");
    assert.deepStrictEqual(urls, [JEV_DECISION_URL, GEMINI_DECISION_URL, GEMINI_DECISION_URL]);
  });
});

describe("topGitIntake", () => {
  it("triages chat, technical tasks, low-confidence fail-closed, cross-thread attachment, anti-loop, and offline replay", async () => {
    const temp = makeTempRoot();
    try {
      let callCount = 0;
      const makeAsk = (
        handler: (state: string) => {
          readonly routing: string;
          readonly routingConfidence: number;
          readonly kind: string;
          readonly kindConfidence: number;
        },
      ): DecisionAskFn => {
        return async (req) => {
          callCount += 1;
          const pick = handler(req.state);
          const routingCriteria =
            req.questions.routing?.type === "choice" ? req.questions.routing.criteria : {};
          const routingProbs: Record<string, number> = {};
          for (const key of Object.keys(routingCriteria)) {
            routingProbs[key] = key === pick.routing ? pick.routingConfidence : 0.05;
          }
          return {
            engine: "jev",
            model: "jev-latest",
            ms: 12,
            answers: {
              routing: {
                type: "choice",
                choice: pick.routing,
                probabilities: routingProbs,
                confidence: pick.routingConfidence,
              },
              kind: {
                type: "choice",
                choice: pick.kind,
                probabilities: {
                  technical:
                    pick.kind === "technical" ? pick.kindConfidence : 1 - pick.kindConfidence,
                  "product-decision":
                    pick.kind === "product-decision"
                      ? pick.kindConfidence
                      : 1 - pick.kindConfidence,
                },
                confidence: pick.kindConfidence,
              },
            },
          };
        };
      };

      // 1. Verifier/bookkeeping turn is ignored without calling Decision Engine (anti-loop).
      const ignored = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-verifier",
          origin: "thread-message",
          text: "Neutral verification passed for T-1.",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://judge#1",
          sourceThreadId: "judge",
          isVerifierOrBookkeeping: true,
          now: "2026-12-07T09:20:00Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.99,
          kind: "technical",
          kindConfidence: 0.99,
        })),
      });
      assert.deepStrictEqual(ignored, { action: "ignored", reason: "verifier-or-bookkeeping" });
      assert.strictEqual(callCount, 0);

      // 2. Casual chat stays out of Top Git.
      const chatOnly = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-chat",
          origin: "thread-message",
          text: "Thanks!",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t1#1",
          sourceThreadId: "t1",
          now: "2026-12-07T09:21:00Z",
        },
        ask: makeAsk(() => ({
          routing: "chat_only",
          routingConfidence: 0.95,
          kind: "product-decision",
          kindConfidence: 0.5,
        })),
      });
      assert.strictEqual(chatOnly.action, "chat-only");
      assert.strictEqual(loadAllTopGitTasks(temp.root).length, 0);

      // 3. New technical task opens T-1.
      const createdTech = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-tech",
          origin: "thread-message",
          text: "Fix retry timeout in queue worker",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t1#2",
          sourceThreadId: "t1",
          touchedPaths: ["apps/server/src/queue.ts"],
          now: "2026-12-07T09:22:00Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.92,
          kind: "technical",
          kindConfidence: 0.91,
        })),
      });
      assert.strictEqual(createdTech.action, "created");
      if (createdTech.action !== "created") throw new Error("expected created");
      assert.strictEqual(createdTech.kind, "technical");

      // Idempotent duplicate event returns same outcome without calling Decision Engine again.
      const callsBeforeDup = callCount;
      const dup = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-tech",
          origin: "thread-message",
          text: "Fix retry timeout in queue worker",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t1#2",
          sourceThreadId: "t1",
          now: "2026-12-07T09:22:05Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.92,
          kind: "technical",
          kindConfidence: 0.91,
        })),
      });
      assert.deepStrictEqual(dup, createdTech);
      assert.strictEqual(callCount, callsBeforeDup);

      // 4. Another thread converges onto T-1 via `attach:T-1`.
      const attached = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-converge",
          origin: "thread-message",
          text: "Also log queue depth when retry fires",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t2#1",
          sourceThreadId: "t2",
          touchedPaths: ["apps/server/src/queue.ts"],
          now: "2026-12-07T09:23:00Z",
        },
        ask: makeAsk(() => ({
          routing: `attach:${createdTech.taskId}`,
          routingConfidence: 0.88,
          kind: "technical",
          kindConfidence: 0.85,
        })),
      });
      assert.strictEqual(attached.action, "attached");
      const reloadedTech = loadAllTopGitTasks(temp.root).find(
        (item) => item.task.id === createdTech.taskId,
      )!;
      assert.deepStrictEqual(reloadedTech.task.executingThreadIds, ["t1", "t2"]);

      // 5. Low confidence technical classification fails closed to `product-decision` (owner approval).
      const lowConf = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-lowconf",
          origin: "user-feedback",
          text: "Make the PR screen feel cleaner on mobile",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "feedback://user-42",
          sourceThreadId: null,
          now: "2026-12-07T09:24:00Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.8,
          kind: "technical",
          kindConfidence: 0.55,
        })),
      });
      assert.strictEqual(lowConf.action, "created");
      if (lowConf.action !== "created") throw new Error("expected created");
      assert.strictEqual(lowConf.kind, "product-decision");

      // 6. Decision Engine outage defers durably and replays cleanly when engine recovers.
      const deferred = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-offline",
          origin: "external-task",
          text: "Audit mobile offline cache",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "external://task-99",
          sourceThreadId: null,
          now: "2026-12-07T09:25:00Z",
        },
        ask: async () => {
          throw new Error("network down");
        },
      });
      assert.strictEqual(deferred.action, "deferred");
      assert.strictEqual(listPendingTopGitIntake(temp.root).length, 1);

      const replayed = await replayPendingTopGitIntake({
        root: temp.root,
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.9,
          kind: "technical",
          kindConfidence: 0.85,
        })),
      });
      assert.strictEqual(replayed.length, 1);
      assert.strictEqual(replayed[0]?.outcome.action, "created");
      assert.strictEqual(listPendingTopGitIntake(temp.root).length, 0);

      // 7. Attach targeting a missing/closed task fails closed to a new product-decision task instead of throwing.
      const staleAttach = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-stale-attach",
          origin: "thread-message",
          text: "Follow up on already closed item",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t3#1",
          sourceThreadId: "t3",
          now: "2026-12-07T09:26:00Z",
        },
        ask: makeAsk(() => ({
          routing: "attach:T-999",
          routingConfidence: 0.95,
          kind: "technical",
          kindConfidence: 0.95,
        })),
      });
      assert.strictEqual(staleAttach.action, "created");
      if (staleAttach.action !== "created") throw new Error("expected created");
      assert.strictEqual(staleAttach.kind, "product-decision");

      // 8. Low routing confidence fails closed to product-decision even if kind confidence is high.
      const lowRouting = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-low-routing",
          origin: "thread-message",
          text: "Maybe tweak the parser",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t4#1",
          sourceThreadId: "t4",
          now: "2026-12-07T09:27:00Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.4,
          kind: "technical",
          kindConfidence: 0.99,
        })),
      });
      assert.strictEqual(lowRouting.action, "created");
      if (lowRouting.action !== "created") throw new Error("expected created");
      assert.strictEqual(lowRouting.kind, "product-decision");

      // 9. Automated delegated-task thread is ignored without banning interactive user threads.
      const delegatedIgnored = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-delegated",
          origin: "thread-message",
          text: "Judge pass",
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://delegated#1",
          sourceThreadId: "thread:delegated-task:judge-1",
          now: "2026-12-07T09:28:00Z",
        },
        ask: makeAsk(() => ({
          routing: "new_task",
          routingConfidence: 0.99,
          kind: "technical",
          kindConfidence: 0.99,
        })),
      });
      assert.deepStrictEqual(delegatedIgnored, {
        action: "ignored",
        reason: "verifier-or-bookkeeping",
      });
    } finally {
      temp.dispose();
    }
  });
});
