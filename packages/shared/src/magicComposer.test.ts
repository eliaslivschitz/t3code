import { assert, describe, it } from "@effect/vitest";

import { shouldSkipMagicAssess } from "./magicComposer.ts";

describe("shouldSkipMagicAssess", () => {
  it("skips short, slash, bang, and control-only drafts in Hebrew and English", () => {
    assert.isTrue(shouldSkipMagicAssess("המשך", "existing"));
    assert.isTrue(shouldSkipMagicAssess("מאשר", "new"));
    assert.isTrue(shouldSkipMagicAssess("continue", "existing"));
    assert.isTrue(shouldSkipMagicAssess("/compact", "existing"));
    assert.isTrue(shouldSkipMagicAssess("!git status", "new"));
    assert.isTrue(shouldSkipMagicAssess("Fix typo", "existing"));
    assert.isTrue(shouldSkipMagicAssess("Short prompt 25 chars!!", "existing"));
    assert.isFalse(shouldSkipMagicAssess("Short prompt 25 chars!!", "new"));
    assert.isFalse(
      shouldSkipMagicAssess(
        "1. Fix the login timeout bug\n2. Add dark mode to the billing page",
        "existing",
      ),
    );
    assert.isFalse(shouldSkipMagicAssess("Refactor the Postgres connection pool", "new"));
  });
});
