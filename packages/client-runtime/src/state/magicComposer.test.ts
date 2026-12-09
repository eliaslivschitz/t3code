import { assert, describe, it, vi } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type MagicComposerAssessInput,
  type MagicComposerDraftFill,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  createMagicLiveFillController,
  launchMagicSplitSegments,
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

  it("returns failed segments and preserves unsent text when a split launch fails", async () => {
    const startedTexts: string[] = [];
    const result = await launchMagicSplitSegments({
      environmentId: EnvironmentId.make("env-1"),
      creationSource: "web",
      projectId: ProjectId.make("proj-1"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      segments: [
        { id: "segment-1", title: "First", text: "Fix the login timeout bug" },
        { id: "segment-2", title: "Second", text: "Add dark mode toggle" },
        { id: "segment-3", title: "Third", text: "Update billing webhook retries" },
      ],
      startTurn: async ({ input }) => {
        startedTexts.push(input.message.text);
        assert.isDefined(input.bootstrap?.createThread);
        if (input.message.text === "Add dark mode toggle") {
          return AsyncResult.failure(Cause.fail("network error"));
        }
        return AsyncResult.success(undefined);
      },
    });

    assert.deepStrictEqual(startedTexts, [
      "Add dark mode toggle",
      "Update billing webhook retries",
    ]);
    assert.strictEqual(result.launchedCount, 1);
    assert.deepStrictEqual(result.failedSegments, [
      { id: "segment-2", title: "Second", text: "Add dark mode toggle" },
    ]);
    assert.strictEqual(
      result.remainingDraftText,
      "Fix the login timeout bug\n\nAdd dark mode toggle",
    );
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
