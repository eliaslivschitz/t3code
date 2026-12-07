// @effect-diagnostics nodeBuiltinImport:off - test exercises Top Git decision client and durable intake.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import {
  createTopGitDecisionClient,
  GEMINI_DECISION_URL,
  JEV_DECISION_URL,
  type DecisionAskFn,
} from "./topGitDecisionClient.ts";
import {
  clearTopGitIntakeHistory,
  dryRunTopGitIntake,
  extractCandidateSplitTopics,
  extractSourceEventIdFromPreviewId,
  listPendingTopGitIntake,
  listTopGitIntakeHistory,
  makeTopGitPreviewId,
  markTopGitIntakeEventDone,
  replayPendingTopGitIntake,
  restorePendingTopGitConfirmations,
  triageTopGitEvent,
} from "./topGitIntake.ts";
import { linkTopGitThreads, readTopGitThreadEdges } from "./topGitGraph.ts";
import {
  cancelActiveTopGitIntakePreview,
  claimPendingTopGitSplit,
  clearTopGitPreviewHubForTests,
  listActiveTopGitIntakePreviews,
  markTopGitIntakePreviewCancelled,
  publishTopGitIntakePreview,
  releasePendingTopGitSplit,
  subscribeTopGitIntakePreviews,
  unmarkTopGitIntakePreviewCancelled,
} from "./topGitPreviewHub.ts";
import { ensureTopGitRepository, readTopGitTaskBranches } from "./topGitRepository.ts";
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

  it("handles 4C multi-topic splits: silent auto-split >=0.85, quick-confirm 0.70-0.84, fail-closed <0.70, and ephemeral preview cleanup", async () => {
    clearTopGitPreviewHubForTests();
    const temp = makeTempRoot();
    const seenPhases: string[] = [];
    const unsubscribe = subscribeTopGitIntakePreviews((event) => {
      seenPhases.push(`${event.sourceEventId}:${event.phase}:${event.requiresConfirm}`);
    });
    try {
      const multiPrompt = [
        "1. לבנות גרף ת'רדים ב-WebGL עם אובסידיאן וקלסטרים של Louvain",
        "2. להוסיף פיצול אוטומטי בקומפוזר עם תצוגה מקדימה זמנית שנעלמת בסיום",
      ].join("\n");

      const extracted = extractCandidateSplitTopics(multiPrompt);
      assert.strictEqual(extracted.length, 2);
      assert.ok(extracted[0]?.title.includes("WebGL"));

      // A1. High confidence (>= 0.85) without launcher: creates 2 tasks, 0 phantom edges, clears preview.
      const autoSplitNoLauncher = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-split-high-nolaunch",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-split-0#m1",
          sourceThreadId: "t-split-0",
          now: "2026-12-07T10:09:00Z",
        },
        ask: async (req) => ({
          engine: "jev",
          model: "jev-latest",
          ms: 8,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.96, chat_only: 0.04 },
              confidence: 0.96,
            },
            kind: {
              type: "choice",
              choice: "product-decision",
              probabilities: { "product-decision": 0.9, technical: 0.1 },
              confidence: 0.9,
            },
            ...(req.questions.split
              ? {
                  split: {
                    type: "choice" as const,
                    choice: "multi_topic_split",
                    probabilities: { multi_topic_split: 0.92, single_topic: 0.08 },
                    confidence: 0.92,
                  },
                }
              : {}),
          },
        }),
      });
      assert.strictEqual(autoSplitNoLauncher.action, "split");
      if (autoSplitNoLauncher.action !== "split") throw new Error("expected split");
      assert.strictEqual(autoSplitNoLauncher.createdTaskIds.length, 2);
      assert.strictEqual(autoSplitNoLauncher.createdEdgeIds.length, 0);
      assert.strictEqual(readTopGitThreadEdges(temp.root).length, 0);
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-0").length, 0);

      // A2. High confidence (>= 0.85) with onAutoSplit launcher: creates real child thread & real split_from edge.
      const autoSplit = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-split-high",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-split-1#m1",
          sourceThreadId: "t-split-1",
          now: "2026-12-07T10:10:00Z",
        },
        ask: async (req) => ({
          engine: "jev",
          model: "jev-latest",
          ms: 8,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.96, chat_only: 0.04 },
              confidence: 0.96,
            },
            kind: {
              type: "choice",
              choice: "product-decision",
              probabilities: { "product-decision": 0.9, technical: 0.1 },
              confidence: 0.9,
            },
            ...(req.questions.split
              ? {
                  split: {
                    type: "choice" as const,
                    choice: "multi_topic_split",
                    probabilities: { multi_topic_split: 0.92, single_topic: 0.08 },
                    confidence: 0.92,
                  },
                }
              : {}),
          },
        }),
        onAutoSplit: async ({ root, event, decisionId, topics }) => {
          const edge = linkTopGitThreads({
            root,
            sourceThreadId: "t-split-child-1",
            targetThreadId: event.sourceThreadId!,
            kind: "split_from",
            decisionId,
            now: event.now,
          });
          return {
            createdThreadIds: ["t-split-child-1"],
            createdTaskIds: topics.map((t) => `task-${t.id}`),
            createdEdgeIds: [edge.id],
          };
        },
      });
      assert.strictEqual(autoSplit.action, "split");
      if (autoSplit.action !== "split") throw new Error("expected split");
      assert.strictEqual(autoSplit.createdThreadIds.length, 1);
      assert.strictEqual(autoSplit.createdTaskIds.length, 2);
      assert.strictEqual(autoSplit.createdEdgeIds.length, 1);
      const activeSplitPreviews = listActiveTopGitIntakePreviews("t-split-1");
      assert.strictEqual(activeSplitPreviews.length, 1);
      assert.strictEqual(activeSplitPreviews[0]?.phase, "done");
      assert.strictEqual(
        activeSplitPreviews[0]?.topics.find((t) => t.targetAction === "new-thread")?.targetThreadId,
        ThreadId.make("t-split-child-1"),
      );
      assert.ok(
        readTopGitThreadEdges(temp.root).some(
          (e) =>
            e.kind === "split_from" &&
            e.sourceThreadId === "t-split-child-1" &&
            e.targetThreadId === "t-split-1",
        ),
      );
      assert.ok(seenPhases.includes("evt-split-high:triaging:false"));
      assert.ok(seenPhases.includes("evt-split-high:routing:false"));
      assert.ok(seenPhases.includes("evt-split-high:done:false"));

      // A3. Throwing onAutoSplit clears the active preview so UI is never stranded in routing.
      let threwOnSplit = false;
      try {
        await triageTopGitEvent({
          root: temp.root,
          event: {
            sourceEventId: "evt-split-fail",
            origin: "thread-message",
            text: multiPrompt,
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://t-split-err#m1",
            sourceThreadId: "t-split-err",
            now: "2026-12-07T10:10:30Z",
          },
          ask: async () => ({
            engine: "jev",
            model: "jev-latest",
            ms: 5,
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { new_task: 0.95, chat_only: 0.05 },
                confidence: 0.95,
              },
              kind: {
                type: "choice",
                choice: "technical",
                probabilities: { technical: 0.95, "product-decision": 0.05 },
                confidence: 0.95,
              },
              split: {
                type: "choice",
                choice: "multi_topic_split",
                probabilities: { multi_topic_split: 0.95, single_topic: 0.05 },
                confidence: 0.95,
              },
            },
          }),
          onAutoSplit: async () => {
            throw new Error("simulated launcher failure");
          },
        });
      } catch {
        threwOnSplit = true;
      }
      assert.strictEqual(threwOnSplit, true);
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-err").length, 0);
      assert.ok(seenPhases.includes("evt-split-fail:dismissed:false"));

      // B. Mid confidence (0.70 - 0.84): holds ephemeral quick-confirm preview, is NOT re-decided on
      // post-message replay, survives restart via restorePendingTopGitConfirmations, and enforces CAS + ownership.
      let midAskCalls = 0;
      const midAsk: DecisionAskFn = async () => {
        midAskCalls += 1;
        return {
          engine: "jev",
          model: "jev-latest",
          ms: 9,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.9, chat_only: 0.1 },
              confidence: 0.9,
            },
            kind: {
              type: "choice",
              choice: "technical",
              probabilities: { technical: 0.88, "product-decision": 0.12 },
              confidence: 0.88,
            },
            split: {
              type: "choice",
              choice: "multi_topic_split",
              probabilities: { multi_topic_split: 0.78, single_topic: 0.22 },
              confidence: 0.78,
            },
          },
        };
      };
      const quickConfirm = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-split-mid",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-split-2#m1",
          sourceThreadId: "t-split-2",
          now: "2026-12-07T10:11:00Z",
        },
        ask: midAsk,
      });
      assert.strictEqual(quickConfirm.action, "awaiting-confirm");
      if (quickConfirm.action !== "awaiting-confirm") throw new Error("expected awaiting-confirm");
      assert.strictEqual(midAskCalls, 1);
      const active = listActiveTopGitIntakePreviews("t-split-2");
      assert.strictEqual(active.length, 1);
      assert.strictEqual(active[0]?.requiresConfirm, true);
      assert.strictEqual(active[0]?.questions.length, 3);
      // Not treated as pending-retry so post-message replay never re-asks the decision engine.
      assert.strictEqual(
        listPendingTopGitIntake(temp.root).some((e) => e.sourceEventId === "evt-split-mid"),
        false,
      );
      // Re-running triage for the same event returns stored awaiting-confirm without calling ask.
      const retried = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-split-mid",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-split-2#m1",
          sourceThreadId: "t-split-2",
          now: "2026-12-07T10:11:00Z",
        },
        ask: midAsk,
      });
      assert.strictEqual(retried.action, "awaiting-confirm");
      assert.strictEqual(midAskCalls, 1);
      // Simulating a server restart rehydrates the pending confirmation card without calling ask.
      clearTopGitPreviewHubForTests();
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-2").length, 0);
      assert.strictEqual(restorePendingTopGitConfirmations(temp.root), 1);
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-2").length, 1);
      // Cross-thread claim is refused; first matching claim succeeds; concurrent second claim gets busy.
      assert.strictEqual(
        claimPendingTopGitSplit(quickConfirm.previewId, "wrong-thread").status,
        "thread-mismatch",
      );
      assert.strictEqual(
        claimPendingTopGitSplit(quickConfirm.previewId, "t-split-2").status,
        "claimed",
      );
      assert.strictEqual(
        claimPendingTopGitSplit(quickConfirm.previewId, "t-split-2").status,
        "busy",
      );
      // Rehydrating while claimed/running must NOT overwrite the running claim or roll back a live routing preview.
      publishTopGitIntakePreview({
        previewId: quickConfirm.previewId,
        threadId: ThreadId.make("t-split-2"),
        sourceEventId: "evt-split-mid",
        phase: "routing",
        decisionId: quickConfirm.decisionId,
        requiresConfirm: false,
        questions: [],
        topics: quickConfirm.topics,
        summary: "Splitting confirmed topics into dedicated threads...",
        updatedAt: "2026-12-07T10:11:10Z",
      });
      assert.strictEqual(restorePendingTopGitConfirmations(temp.root), 0);
      assert.strictEqual(
        claimPendingTopGitSplit(quickConfirm.previewId, "t-split-2").status,
        "busy",
      );
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-2")[0]?.phase, "routing");
      releasePendingTopGitSplit(quickConfirm.previewId);
      assert.strictEqual(
        claimPendingTopGitSplit(quickConfirm.previewId, "t-split-2").status,
        "missing",
      );
      await markTopGitIntakeEventDone({
        root: temp.root,
        sourceEventId: "evt-split-mid",
        outcome: { action: "chat-only", confidence: 0 },
        now: "2026-12-07T10:11:30Z",
      });
      clearTopGitPreviewHubForTests();
      assert.strictEqual(restorePendingTopGitConfirmations(temp.root), 0);

      // B2. Dismissing while triaging (ask in flight) clears immediately and prevents resurrection.
      const dismissedInFlight = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-dismiss-triaging",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-dismiss#m1",
          sourceThreadId: "t-dismiss",
          now: "2026-12-07T10:11:45Z",
        },
        ask: async () => {
          const cancelled = cancelActiveTopGitIntakePreview(
            makeTopGitPreviewId(temp.root, "evt-dismiss-triaging"),
            "t-dismiss",
            "2026-12-07T10:11:46Z",
          );
          assert.strictEqual(cancelled.status, "cancelled");
          return {
            engine: "jev",
            model: "jev-latest",
            ms: 5,
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { new_task: 0.9, chat_only: 0.1 },
                confidence: 0.9,
              },
              kind: {
                type: "choice",
                choice: "technical",
                probabilities: { technical: 0.9, "product-decision": 0.1 },
                confidence: 0.9,
              },
              split: {
                type: "choice",
                choice: "multi_topic_split",
                probabilities: { multi_topic_split: 0.78, single_topic: 0.22 },
                confidence: 0.78,
              },
            },
          };
        },
      });
      assert.strictEqual(dismissedInFlight.action, "chat-only");
      assert.strictEqual(listActiveTopGitIntakePreviews("t-dismiss").length, 0);

      // C. Low confidence (< 0.70): fails closed without splitting and cleans up preview.
      const lowSplit = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-split-low",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://t-split-3#m1",
          sourceThreadId: "t-split-3",
          now: "2026-12-07T10:12:00Z",
        },
        ask: async () => ({
          engine: "jev",
          model: "jev-latest",
          ms: 7,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.9, chat_only: 0.1 },
              confidence: 0.9,
            },
            kind: {
              type: "choice",
              choice: "technical",
              probabilities: { technical: 0.9, "product-decision": 0.1 },
              confidence: 0.9,
            },
            split: {
              type: "choice",
              choice: "multi_topic_split",
              probabilities: { multi_topic_split: 0.55, single_topic: 0.45 },
              confidence: 0.55,
            },
          },
        }),
      });
      assert.strictEqual(lowSplit.action, "created");
      assert.strictEqual(listActiveTopGitIntakePreviews("t-split-3").length, 0);

      // D. Cancellation mid-auto-split stops before launching remaining topics or creating tasks.
      const cancelledCalls: string[] = [];
      const cancelledAutoSplit = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-cancel-mid-routing",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://v1/t-cancel-mid",
          sourceThreadId: "t-cancel-mid",
          now: "2026-12-07T10:13:00Z",
        },
        ask: async () => ({
          engine: "jev",
          model: "jev-latest",
          ms: 5,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.95, chat_only: 0.05 },
              confidence: 0.95,
            },
            kind: {
              type: "choice",
              choice: "technical",
              probabilities: { technical: 0.9, "product-decision": 0.1 },
              confidence: 0.9,
            },
            split: {
              type: "choice",
              choice: "multi_topic_split",
              probabilities: { multi_topic_split: 0.93, single_topic: 0.07 },
              confidence: 0.93,
            },
          },
        }),
        onAutoSplit: async ({ topics, isCancelled }) => {
          const createdTaskIds: string[] = [];
          for (const topic of topics) {
            if (isCancelled()) break;
            cancelledCalls.push(topic.id);
            cancelActiveTopGitIntakePreview(
              makeTopGitPreviewId(temp.root, "evt-cancel-mid-routing"),
              "t-cancel-mid",
              "2026-12-07T10:13:01Z",
            );
            if (isCancelled()) break;
            createdTaskIds.push(topic.id);
          }
          return { createdThreadIds: [], createdTaskIds, createdEdgeIds: [] };
        },
      });
      assert.deepStrictEqual(cancelledCalls, ["topic-1"]);
      assert.strictEqual(cancelledAutoSplit.action, "chat-only");

      // E. Two repositories produce distinct previewIds for the same sourceEventId (including 32-bit hash collisions) and extract sourceEventId cleanly.
      const otherTemp = makeTempRoot();
      try {
        const previewA = makeTopGitPreviewId(temp.root, "evt-shared-id");
        const previewB = makeTopGitPreviewId(otherTemp.root, "evt-shared-id");
        assert.notStrictEqual(previewA, previewB);
        assert.notStrictEqual(
          makeTopGitPreviewId("C:/repos/repo-96281", "evt-1"),
          makeTopGitPreviewId("C:/repos/repo-118076", "evt-1"),
        );
        assert.strictEqual(extractSourceEventIdFromPreviewId(previewA), "evt-shared-id");
        assert.strictEqual(
          extractSourceEventIdFromPreviewId("preview-12345678-1234-4123-8123-123456789abc"),
          "12345678-1234-4123-8123-123456789abc",
        );

        // Mid-routing dismissal followed by failure remembers only attempted topics so same-process
        // retry reconciles committed work without launching dismissed topics.
        const retryPreviewId = makeTopGitPreviewId(temp.root, "evt-retry-after-routing-fail");
        let failedOnce = false;
        try {
          await triageTopGitEvent({
            root: temp.root,
            event: {
              sourceEventId: "evt-retry-after-routing-fail",
              origin: "thread-message",
              text: multiPrompt,
              projectLabel: "t3code",
              owner: "elias",
              sourceMessageLink: "t3-thread://v1/t-retry-routing",
              sourceThreadId: "t-retry-routing",
              now: "2026-12-07T10:14:00Z",
            },
            ask: async () => ({
              engine: "jev",
              model: "jev-latest",
              ms: 5,
              answers: {
                routing: {
                  type: "choice",
                  choice: "new_task",
                  probabilities: { new_task: 0.95, chat_only: 0.05 },
                  confidence: 0.95,
                },
                kind: {
                  type: "choice",
                  choice: "technical",
                  probabilities: { technical: 0.9, "product-decision": 0.1 },
                  confidence: 0.9,
                },
                split: {
                  type: "choice",
                  choice: "multi_topic_split",
                  probabilities: { multi_topic_split: 0.93, single_topic: 0.07 },
                  confidence: 0.93,
                },
              },
            }),
            onAutoSplit: async ({ topics, markTopicAttempted }) => {
              markTopicAttempted(topics[0]!.id);
              cancelActiveTopGitIntakePreview(
                retryPreviewId,
                "t-retry-routing",
                "2026-12-07T10:14:01Z",
              );
              // Evict the hub flag BEFORE the launch rejects to prove sticky in-flight latching.
              for (let i = 0; i < 505; i += 1) {
                markTopGitIntakePreviewCancelled(`preview-evict-in-flight-${i}`);
              }
              throw new Error("simulated failure after child launch");
            },
          });
        } catch {
          failedOnce = true;
        }
        assert.strictEqual(failedOnce, true);
        // Seed 505 newer completed entries so queue compaction would prune an un-freshened older timestamp.
        const queueFilePath = NodePath.join(temp.root, ".git", "top-git-intake-queue.json");
        const seededQueue = JSON.parse(NodeFS.readFileSync(queueFilePath, "utf8")) as Record<
          string,
          unknown
        >;
        for (let i = 0; i < 505; i += 1) {
          seededQueue[`evt-newer-${i}`] = {
            status: "done",
            outcome: { action: "chat-only", confidence: 0.99 },
            updatedAt:
              i === 504
                ? "2026-12-08T10:00:00.500Z"
                : i === 503
                  ? "2026-12-08T10:00:00Z"
                  : `2026-12-08T09:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`,
          };
        }
        NodeFS.writeFileSync(queueFilePath, `${JSON.stringify(seededQueue, null, 2)}\n`);

        const replayPhases: string[] = [];
        const unsubReplay = subscribeTopGitIntakePreviews((ev) => {
          if (ev.previewId === retryPreviewId) replayPhases.push(ev.phase);
        });
        let replayAskedEngine = false;
        let seenPriorIds: readonly string[] = [];
        let seenCancelledOnReplay = false;
        const reconciled = await triageTopGitEvent({
          root: temp.root,
          event: {
            sourceEventId: "evt-retry-after-routing-fail",
            origin: "thread-message",
            text: multiPrompt,
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/t-retry-routing",
            sourceThreadId: "t-retry-routing",
            now: "2026-12-07T10:14:05Z",
          },
          ask: async () => {
            replayAskedEngine = true;
            return {
              engine: "jev",
              model: "jev-latest",
              ms: 5,
              answers: {
                routing: {
                  type: "choice",
                  choice: "chat_only",
                  probabilities: { chat_only: 0.99, new_task: 0.01 },
                  confidence: 0.99,
                },
                kind: {
                  type: "choice",
                  choice: "technical",
                  probabilities: { technical: 0.9, "product-decision": 0.1 },
                  confidence: 0.9,
                },
              },
            };
          },
          onAutoSplit: async ({ isCancelled, priorAttemptedTopicIds }) => {
            seenCancelledOnReplay = isCancelled();
            seenPriorIds = [...priorAttemptedTopicIds];
            return {
              createdThreadIds: ["child-reconciled"],
              createdTaskIds: ["T-reconciled"],
              createdEdgeIds: [],
            };
          },
        });
        unsubReplay();
        assert.strictEqual(replayAskedEngine, false);
        assert.strictEqual(seenCancelledOnReplay, true);
        assert.deepStrictEqual(replayPhases, []);
        assert.strictEqual(reconciled.action, "split");
        assert.deepStrictEqual(seenPriorIds, ["topic-1"]);
        // Verify the recovered outcome survived queue compaction despite 505 newer entries.
        const persistedQueue = JSON.parse(NodeFS.readFileSync(queueFilePath, "utf8")) as Record<
          string,
          {
            readonly status?: string;
            readonly updatedAt?: string;
            readonly outcome?: { readonly action?: string };
          }
        >;
        assert.strictEqual(persistedQueue["evt-retry-after-routing-fail"]?.status, "done");
        assert.strictEqual(
          persistedQueue["evt-retry-after-routing-fail"]?.outcome?.action,
          "split",
        );
        assert.strictEqual(
          persistedQueue["evt-retry-after-routing-fail"]?.updatedAt,
          "2026-12-08T10:00:00.500Z",
        );

        // Rolled-back pre-routing dismissal (mark + unmark during triaging) must NOT suppress routing.
        const rollbackPreviewId = makeTopGitPreviewId(temp.root, "evt-rollback-triage-dismiss");
        const rolledBackSplit = await triageTopGitEvent({
          root: temp.root,
          event: {
            sourceEventId: "evt-rollback-triage-dismiss",
            origin: "thread-message",
            text: multiPrompt,
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/t-rollback",
            sourceThreadId: "t-rollback",
            now: "2026-12-08T10:05:00Z",
          },
          ask: async () => {
            markTopGitIntakePreviewCancelled(rollbackPreviewId);
            unmarkTopGitIntakePreviewCancelled(rollbackPreviewId);
            return {
              engine: "jev",
              model: "jev-latest",
              ms: 5,
              answers: {
                routing: {
                  type: "choice",
                  choice: "new_task",
                  probabilities: { new_task: 0.95, chat_only: 0.05 },
                  confidence: 0.95,
                },
                kind: {
                  type: "choice",
                  choice: "technical",
                  probabilities: { technical: 0.9, "product-decision": 0.1 },
                  confidence: 0.9,
                },
                split: {
                  type: "choice",
                  choice: "multi_topic_split",
                  probabilities: { multi_topic_split: 0.94, single_topic: 0.06 },
                  confidence: 0.94,
                },
              },
            };
          },
          onAutoSplit: async ({ isCancelled }) => {
            assert.strictEqual(isCancelled(), false);
            return {
              createdThreadIds: ["child-rollback-ok"],
              createdTaskIds: ["T-rollback-ok"],
              createdEdgeIds: [],
            };
          },
        });
        assert.strictEqual(rolledBackSplit.action, "split");

        // Auto-split completion populates targetThreadId on split-out topics and retains the done card for "Take me to thread".
        const rollbackDoneCards = listActiveTopGitIntakePreviews("t-rollback");
        assert.strictEqual(rollbackDoneCards.length, 1);
        assert.strictEqual(rollbackDoneCards[0]?.phase, "done");
        assert.strictEqual(
          rollbackDoneCards[0]?.topics.find((t) => t.targetAction === "new-thread")?.targetThreadId,
          ThreadId.make("child-rollback-ok"),
        );

        // Cross-thread attach:<taskId> emits and retains a done card pointing to the task's executing thread.
        const seedTask = await triageTopGitEvent({
          root: temp.root,
          event: {
            sourceEventId: "evt-seed-attach-target",
            origin: "thread-message",
            text: "Build dedicated audio waveform scrubber",
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/t-target-thread",
            sourceThreadId: "t-target-thread",
            now: "2026-12-08T10:06:00Z",
          },
          ask: async () => ({
            engine: "jev",
            model: "jev-latest",
            ms: 5,
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { new_task: 0.95, chat_only: 0.05 },
                confidence: 0.95,
              },
              kind: {
                type: "choice",
                choice: "technical",
                probabilities: { technical: 0.92, "product-decision": 0.08 },
                confidence: 0.92,
              },
            },
          }),
        });
        assert.strictEqual(seedTask.action, "created");
        if (seedTask.action !== "created") throw new Error("expected created");

        const crossAttach = await triageTopGitEvent({
          root: temp.root,
          event: {
            sourceEventId: "evt-cross-attach",
            origin: "thread-message",
            text: "Also support pinch-to-zoom on that audio waveform scrubber",
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/t-other-thread",
            sourceThreadId: "t-other-thread",
            now: "2026-12-08T10:07:00Z",
          },
          ask: async () => ({
            engine: "jev",
            model: "jev-latest",
            ms: 5,
            answers: {
              routing: {
                type: "choice",
                choice: `attach:${seedTask.taskId}`,
                probabilities: { [`attach:${seedTask.taskId}`]: 0.93, new_task: 0.07 },
                confidence: 0.93,
              },
              kind: {
                type: "choice",
                choice: "technical",
                probabilities: { technical: 0.9, "product-decision": 0.1 },
                confidence: 0.9,
              },
            },
          }),
        });
        assert.strictEqual(crossAttach.action, "attached");
        const attachCards = listActiveTopGitIntakePreviews("t-other-thread");
        assert.strictEqual(attachCards.length, 1);
        assert.strictEqual(attachCards[0]?.phase, "done");
        assert.strictEqual(
          attachCards[0]?.topics[0]?.targetThreadId,
          ThreadId.make("t-target-thread"),
        );
      } finally {
        otherTemp.dispose();
      }
    } finally {
      unsubscribe();
      clearTopGitPreviewHubForTests();
      temp.dispose();
    }
  });

  it("records durable Magic Composer history, applies settings options, supports dry-run, and clears history without breaking deduplication", async () => {
    const temp = makeTempRoot();
    try {
      ensureTopGitRepository(temp.root);
      const multiPrompt =
        "1. Add Magic Composer settings screen across web and mobile\n2. Record durable routing history with clickable thread links";

      // 1. Custom instructions & splitMode="confirm" force awaiting-confirm even at 0.96 confidence.
      let seenState = "";
      const confirmOutcome = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-hist-confirm",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://v1/t-src-1",
          sourceThreadId: "t-src-1",
          now: "2026-12-07T15:00:00Z",
        },
        options: {
          splitMode: "confirm",
          minConfidence: 0.7,
          autoSplitConfidence: 0.85,
          instructions: "Prefer asking before splitting UI changes.",
        },
        ask: async (request) => {
          seenState = request.state;
          return {
            engine: "jev",
            model: "jev-latest",
            ms: 42,
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { new_task: 0.96, chat_only: 0.04 },
                confidence: 0.96,
              },
              kind: {
                type: "choice",
                choice: "product-decision",
                probabilities: { technical: 0.2, "product-decision": 0.8 },
                confidence: 0.8,
              },
              split: {
                type: "choice",
                choice: "multi_topic_split",
                probabilities: { multi_topic_split: 0.96, single_topic: 0.04 },
                confidence: 0.96,
              },
            },
          };
        },
      });
      if (confirmOutcome.action !== "awaiting-confirm") {
        throw new Error(`Expected awaiting-confirm, got ${confirmOutcome.action}`);
      }
      assert.ok(
        seenState.includes("Routing instructions:\nPrefer asking before splitting UI changes."),
      );

      // Confirming via markTopGitIntakeEventDone preserves history metadata and records userAction + topic threads.
      await markTopGitIntakeEventDone({
        root: temp.root,
        sourceEventId: "evt-hist-confirm",
        outcome: {
          action: "split",
          decisionId: confirmOutcome.decisionId,
          confidence: 0.96,
          createdThreadIds: ["t-child-1"],
          createdTaskIds: ["T-1", "T-2"],
          createdEdgeIds: ["edge-1"],
        },
        userAction: "confirmed",
        topics: confirmOutcome.topics.map((topic, idx) => ({
          ...topic,
          targetThreadId: ThreadId.make(idx === 0 ? "t-src-1" : "t-child-1"),
        })),
        now: "2026-12-07T15:00:10Z",
      });

      // 2. splitMode="off" skips split question and creates a single task.
      let sawSplitQuestion = true;
      const singleOutcome = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-hist-no-split",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://v1/t-src-2",
          sourceThreadId: "t-src-2",
          now: "2026-12-07T15:01:00Z",
        },
        options: { splitMode: "off" },
        ask: async (request) => {
          sawSplitQuestion = Object.hasOwn(request.questions, "split");
          return {
            engine: "gemini",
            model: "gemini-decision-1",
            ms: 88,
            answers: {
              routing: {
                type: "choice",
                choice: "new_task",
                probabilities: { new_task: 0.91, chat_only: 0.09 },
                confidence: 0.91,
              },
              kind: {
                type: "choice",
                choice: "technical",
                probabilities: { technical: 0.9, "product-decision": 0.1 },
                confidence: 0.9,
              },
            },
          };
        },
      });
      assert.strictEqual(sawSplitQuestion, false);
      assert.strictEqual(singleOutcome.action, "created");

      // 3. Dry-run evaluates rules without mutating queue or creating tasks.
      const beforeTasks = readTopGitTaskBranches(temp.root).length;
      const dryRun = await dryRunTopGitIntake({
        root: temp.root,
        text: multiPrompt,
        projectLabel: "t3code",
        options: { splitMode: "auto", minConfidence: 0.7, autoSplitConfidence: 0.85 },
        ask: async () => ({
          engine: "jev",
          model: "jev-latest",
          ms: 19,
          answers: {
            routing: {
              type: "choice",
              choice: "new_task",
              probabilities: { new_task: 0.92, chat_only: 0.08 },
              confidence: 0.92,
            },
            kind: {
              type: "choice",
              choice: "technical",
              probabilities: { technical: 0.91, "product-decision": 0.09 },
              confidence: 0.91,
            },
            split: {
              type: "choice",
              choice: "multi_topic_split",
              probabilities: { multi_topic_split: 0.9, single_topic: 0.1 },
              confidence: 0.9,
            },
          },
        }),
      });
      assert.strictEqual(dryRun.predictedAction, "split");
      assert.strictEqual(dryRun.engine, "jev");
      assert.strictEqual(dryRun.latencyMs, 19);
      assert.strictEqual(dryRun.topics.length, 2);
      assert.strictEqual(readTopGitTaskBranches(temp.root).length, beforeTasks);

      // 4. History queries return newest-first entries with rich metadata and filtering.
      const allHistory = listTopGitIntakeHistory(temp.root);
      assert.strictEqual(allHistory.totalCount, 2);
      assert.strictEqual(allHistory.entries[0]?.sourceEventId, "evt-hist-no-split");
      assert.strictEqual(allHistory.entries[0]?.engine, "gemini");
      assert.strictEqual(allHistory.entries[0]?.latencyMs, 88);

      const childThreadHistory = listTopGitIntakeHistory(temp.root, { threadId: "t-child-1" });
      assert.strictEqual(childThreadHistory.entries.length, 1);
      assert.strictEqual(childThreadHistory.entries[0]?.sourceEventId, "evt-hist-confirm");
      assert.strictEqual(childThreadHistory.entries[0]?.action, "split");
      assert.deepStrictEqual(childThreadHistory.entries[0]?.createdThreadIds, [
        ThreadId.make("t-child-1"),
      ]);
      assert.strictEqual(
        childThreadHistory.entries[0]?.topics[1]?.targetThreadId,
        ThreadId.make("t-child-1"),
      );

      const splitFilter = listTopGitIntakeHistory(temp.root, { action: "split", query: "durable" });
      assert.strictEqual(splitFilter.entries.length, 1);

      // 5. Clearing history hides completed rows while keeping idempotency deduplication intact.
      const cleared = await clearTopGitIntakeHistory(temp.root);
      assert.strictEqual(cleared, 2);
      assert.strictEqual(listTopGitIntakeHistory(temp.root).totalCount, 0);

      let askCalledOnReplay = false;
      const replayed = await triageTopGitEvent({
        root: temp.root,
        event: {
          sourceEventId: "evt-hist-no-split",
          origin: "thread-message",
          text: multiPrompt,
          projectLabel: "t3code",
          owner: "elias",
          sourceMessageLink: "t3-thread://v1/t-src-2",
          sourceThreadId: "t-src-2",
          now: "2026-12-07T15:02:00Z",
        },
        ask: async () => {
          askCalledOnReplay = true;
          throw new Error("should not be called");
        },
      });
      assert.strictEqual(askCalledOnReplay, false);
      assert.strictEqual(replayed.action, "created");
    } finally {
      clearTopGitPreviewHubForTests();
      temp.dispose();
    }
  });
});
