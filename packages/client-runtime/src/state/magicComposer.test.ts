import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";

import { mergeDraftFillWithExplicitChoices, shouldSkipClientMagicAssess } from "./magicComposer.ts";

describe("magicComposer client helpers", () => {
  it("skips short, slash, bang, and control-only drafts in 0ms", () => {
    assert.isTrue(shouldSkipClientMagicAssess("המשך", "existing"));
    assert.isTrue(shouldSkipClientMagicAssess("מאשר", "new"));
    assert.isTrue(shouldSkipClientMagicAssess("/compact", "existing"));
    assert.isTrue(shouldSkipClientMagicAssess("!git status", "new"));
    assert.isTrue(shouldSkipClientMagicAssess("Fix typo", "existing"));
    assert.isFalse(
      shouldSkipClientMagicAssess(
        "1. Fix the login timeout bug\n2. Add dark mode to the billing page",
        "existing",
      ),
    );
    assert.isFalse(shouldSkipClientMagicAssess("Refactor the Postgres connection pool", "new"));
  });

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
});
