import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  MagicComposerAssessResult,
  MagicComposerRouteTask,
} from "@t3tools/contracts/magicComposer";

import { routedProjectsOf } from "./backtest.ts";

const CLINIC = ProjectId.make("clinic");
const T3 = ProjectId.make("t3");

const task = (destination: MagicComposerRouteTask["destination"]): MagicComposerRouteTask => ({
  id: "task-1",
  title: "t",
  text: "t",
  destination,
  confidence: 0.9,
});

const result = (
  outcome: MagicComposerAssessResult["outcome"],
  reason: string,
  tasks?: ReadonlyArray<MagicComposerRouteTask>,
): MagicComposerAssessResult => ({
  outcome,
  segments: [],
  latencyMs: 0,
  reason,
  ...(tasks !== undefined ? { tasks } : {}),
});

describe("routedProjectsOf", () => {
  it("reads applied plans, keeps plain sends where they were written, and has no answer without a plan", () => {
    const toT3 = [
      task({ _tag: "thread", threadId: ThreadId.make("x"), projectId: T3, title: "x" }),
      task({ _tag: "here" }),
    ];
    assert.deepStrictEqual(routedProjectsOf(result("propose", "route", toT3), CLINIC), [
      T3,
      CLINIC,
    ]);
    assert.deepStrictEqual(
      routedProjectsOf(
        result("send", "low_confidence", [task({ _tag: "new", projectId: T3 })]),
        CLINIC,
      ),
      [CLINIC],
    );
    assert.deepStrictEqual(
      routedProjectsOf(
        result("send", "draft_fill", [task({ _tag: "new", projectId: T3 })]),
        CLINIC,
      ),
      [T3],
    );
    assert.deepStrictEqual(routedProjectsOf(result("send", "timeout_or_error"), CLINIC), []);
  });
});
