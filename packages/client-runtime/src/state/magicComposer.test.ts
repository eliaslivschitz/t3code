import { assert, describe, it, vi } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type MagicComposerAssessInput,
  type MagicComposerDraftFill,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  applyMagicRoutePlan,
  createMagicLiveFillController,
  mergeDraftFillWithExplicitChoices,
} from "./magicComposer.ts";

describe("magicComposer client helpers", () => {
  it("preserves explicit user selections when merging draft fill", () => {
    const fill = {
      projectId: ProjectId.make("proj-api"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      },
      effort: "high",
    };

    const merged = mergeDraftFillWithExplicitChoices(fill, { model: true, effort: true });
    assert.deepStrictEqual(merged, { projectId: ProjectId.make("proj-api") });

    const allExplicit = mergeDraftFillWithExplicitChoices(fill, {
      project: true,
      model: true,
      effort: true,
    });
    assert.isNull(allExplicit);
  });

  it("sends each routed task to its destination", async () => {
    const calls: string[] = [];
    let id = 0;
    const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };
    const result = await applyMagicRoutePlan({
      environmentId: EnvironmentId.make("env-1"),
      creationSource: "web",
      source: {
        threadId: ThreadId.make("clinic"),
        modelSelection: opus,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      tasks: [
        {
          id: "1",
          title: "Slots",
          text: "Add booking slots",
          destination: { _tag: "here" },
          confidence: 0.9,
        },
        {
          id: "2",
          title: "Drafts",
          text: "Composer drops drafts",
          destination: {
            _tag: "thread",
            threadId: ThreadId.make("t3-drafts"),
            projectId: ProjectId.make("t3"),
            title: "Drafts",
          },
          confidence: 0.9,
        },
        {
          id: "3",
          title: "Export",
          text: "Export bookings to CSV",
          destination: { _tag: "fork", projectId: ProjectId.make("clinic") },
          confidence: 0.9,
        },
        {
          id: "4",
          title: "Voice",
          text: "Voice notes crash",
          destination: { _tag: "new", projectId: ProjectId.make("t3") },
          modelSelection: opus,
          confidence: 0.9,
        },
      ],
      newId: () => `id-${++id}`,
      startTurn: async ({ input }) => {
        calls.push(
          `turn ${input.threadId} ${input.message.text}${input.bootstrap?.createThread ? ` new:${input.bootstrap.createThread.projectId}` : ""}`,
        );
        return input.message.text === "Voice notes crash"
          ? AsyncResult.failure(Cause.fail("offline"))
          : AsyncResult.success(undefined);
      },
      forkThread: async ({ input }) => {
        calls.push(`fork ${input.sourceThreadId}->${input.targetThreadId}`);
        return AsyncResult.success(undefined);
      },
    });

    assert.deepStrictEqual(calls.toSorted(), [
      "fork clinic->id-2",
      "turn id-2 Export bookings to CSV",
      "turn id-3 Voice notes crash new:t3",
      "turn t3-drafts Composer drops drafts",
    ]);
    assert.strictEqual(result.hereText, "Add booking slots");
    assert.strictEqual(result.launchedCount, 2);
    assert.deepStrictEqual(
      result.failedTasks.map((task) => task.id),
      ["4"],
    );
    assert.strictEqual(result.soleDestinationThreadId, null);
  });

  it("names the one thread that got the whole prompt", async () => {
    const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };
    const drafts = ThreadId.make("t3-drafts");
    const destination = {
      _tag: "thread" as const,
      threadId: drafts,
      projectId: ProjectId.make("t3"),
      title: "Drafts",
    };
    const result = await applyMagicRoutePlan({
      environmentId: EnvironmentId.make("env-1"),
      creationSource: "web",
      source: {
        threadId: ThreadId.make("clinic"),
        modelSelection: opus,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      tasks: [
        { id: "1", title: "A", text: "Composer drops drafts", destination, confidence: 0.9 },
        { id: "2", title: "B", text: "Drafts lose images", destination, confidence: 0.9 },
      ],
      startTurn: async () => AsyncResult.success(undefined),
      forkThread: async () => AsyncResult.success(undefined),
    });
    assert.strictEqual(result.soleDestinationThreadId, drafts);
  });

  it("debounces live-fill, drops stale responses, and respects explicit picks", async () => {
    vi.useFakeTimers();
    try {
      const calls: MagicComposerAssessInput[] = [];
      const applied: MagicComposerDraftFill[] = [];
      const assess = async ({ input }: { readonly input: MagicComposerAssessInput }) => {
        calls.push(input);
        return AsyncResult.success({
          outcome: "propose" as const,
          segments: [],
          fill: {
            projectId: ProjectId.make("proj-api"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-opus-5-5",
            },
          },
          latencyMs: 12,
        });
      };
      const controller = createMagicLiveFillController({ delayMs: 900 });

      // Short prompt is skipped in 0ms without scheduling.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "hi",
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });

      // Rapid updates coalesce into the second prompt.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "First draft prompt that gets replaced",
        projectId: ProjectId.make("proj-web"),
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "Refactor the Postgres connection pool in API server",
        projectId: ProjectId.make("proj-web"),
        explicit: { model: true },
        assess,
        onApply: (fill) => applied.push(fill),
      });

      await vi.advanceTimersByTimeAsync(900);

      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0]?.text, "Refactor the Postgres connection pool in API server");
      assert.deepStrictEqual(applied, [{ projectId: ProjectId.make("proj-api") }]);

      // Cancelling before debounce fires prevents any request.
      controller.schedule({
        environmentId: EnvironmentId.make("env-1"),
        text: "Another long prompt that gets cancelled immediately",
        explicit: {},
        assess,
        onApply: (fill) => applied.push(fill),
      });
      controller.cancel();
      await vi.advanceTimersByTimeAsync(900);
      assert.strictEqual(calls.length, 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
