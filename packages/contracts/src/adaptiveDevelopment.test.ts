import * as Schema from "effect/Schema";
import { assert, expect, it } from "vite-plus/test";

import {
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentRun,
  DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE as original,
  adaptiveDevelopmentSkill,
  adaptiveDevelopmentWorkflowAction,
  advanceAdaptiveDevelopmentRun,
  reviseAdaptiveDevelopmentPipeline,
  startAdaptiveDevelopmentRun,
} from "./adaptiveDevelopment.ts";

const resume = Schema.decodeSync(Schema.fromJsonString(AdaptiveDevelopmentRun));
const valid = Schema.is(AdaptiveDevelopmentPipeline);

const edited: AdaptiveDevelopmentPipeline = {
  ...original,
  version: 2,
  description: "Verification only",
  steps: [{ id: "plan", title: "Check acceptance", action: "verify", next: null }],
};

it("honors an explicit version and never substitutes a description match for a missing one", () => {
  const catalog = [edited, original, { ...original, id: "other" }];
  const matchesDescription = (description: string) => description === original.description;
  const start = (version: number) =>
    startAdaptiveDevelopmentRun(catalog, {
      explicit: { id: original.id, version },
      matchesDescription,
    });
  expect(start(1)?.pipeline).toEqual(original);
  expect(start(3)).toBeUndefined();
  expect(startAdaptiveDevelopmentRun(catalog, { matchesDescription })?.pipeline.id).toBe("other");
  expect(startAdaptiveDevelopmentRun(catalog, { matchesDescription: () => true })).toBeUndefined();
});

it("resumes the saved branch after a catalog edit and gives repeated work a fresh checkpoint", () => {
  const selection = { explicit: { id: original.id } };
  const run = startAdaptiveDevelopmentRun([original], selection);
  assert.isDefined(run);
  const work = advanceAdaptiveDevelopmentRun(run, "next");
  assert.isDefined(work);
  const review = advanceAdaptiveDevelopmentRun(work, "next");
  assert.isDefined(review);
  const saved = JSON.stringify(review);

  const draft = { ...edited, version: original.version };
  const published = reviseAdaptiveDevelopmentPipeline(original, draft);
  assert.isDefined(published);
  expect(reviseAdaptiveDevelopmentPipeline(published, draft)).toBeUndefined();
  const fresh = startAdaptiveDevelopmentRun([published, original], selection);
  assert.isDefined(fresh);
  expect(adaptiveDevelopmentSkill(fresh.pipeline).steps).toEqual(edited.steps);
  expect(adaptiveDevelopmentWorkflowAction(fresh)?.step.action).toBe("verify");
  expect(advanceAdaptiveDevelopmentRun(fresh, "next")?.stepId).toBeNull();

  const resumed = resume(saved);
  const revised = advanceAdaptiveDevelopmentRun(resumed, "revise");
  assert.isDefined(revised);
  expect(revised.pipeline.version).toBe(1);
  expect(adaptiveDevelopmentWorkflowAction(revised)?.step.action).toBe("plan");
  expect(adaptiveDevelopmentWorkflowAction(revised)?.name).not.toBe(
    adaptiveDevelopmentWorkflowAction(run)?.name,
  );
});

it("rejects paths that would strand a run or repeat work without an explicit revision", () => {
  for (const next of ["missing", "plan"]) {
    expect(valid({ ...edited, steps: edited.steps.map((step) => ({ ...step, next })) })).toBe(
      false,
    );
  }
});
