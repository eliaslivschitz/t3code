import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { launchMagicSplitSegments, mergeDraftFillWithExplicitChoices } from "./magicComposer.ts";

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
});
