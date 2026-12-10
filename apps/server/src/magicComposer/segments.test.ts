import { assert, describe, it } from "@effect/vitest";

import { extractCandidateSegments, segmentsCoverPrompt } from "./segments.ts";

const covers = (text: string) => segmentsCoverPrompt(text, extractCandidateSegments(text));

describe("segmentsCoverPrompt", () => {
  it("accepts a bullet list and a marker split whose parts hold every word", () => {
    assert.isTrue(covers("- Fix the diff panel scrolling\n- Add CSV export to the clinic report"));
    assert.isTrue(
      covers("Fix the diff panel scrolling on mobile. Also, add CSV export to the clinic report."),
    );
  });

  it("rejects a split that would drop a preamble outside the bullets", () => {
    assert.isFalse(
      covers(
        "Use the staging database for both.\n- Fix the diff panel scrolling\n- Add CSV export to the clinic report",
      ),
    );
  });

  it("does not split more than four parts", () => {
    const text = [1, 2, 3, 4, 5].map((n) => `- Fix the issue number ${n} please`).join("\n");
    assert.deepStrictEqual(extractCandidateSegments(text), []);
  });
});
