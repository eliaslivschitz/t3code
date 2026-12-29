import {
  AdaptiveDevelopmentPipeline,
  adaptiveDevelopmentWorkflowAction,
  advanceAdaptiveDevelopmentRun,
  startAdaptiveDevelopmentRun,
} from "@t3tools/contracts/adaptiveDevelopment";
import * as Schema from "effect/Schema";
import type { StudioDevelopmentOps } from "./developmentProtocol.ts";
import { StudioError, type OpHandlers } from "./host.ts";

export const developmentOps: OpHandlers<StudioDevelopmentOps> = {
  "development.try": {
    local: true,
    input: Schema.Struct({
      pipeline: AdaptiveDevelopmentPipeline,
      outcomes: Schema.Array(Schema.Literals(["next", "revise"])).check(Schema.isMaxLength(256)),
    }),
    run: async (_, { pipeline, outcomes }) => {
      let run = startAdaptiveDevelopmentRun([pipeline], { explicit: pipeline });
      for (const outcome of outcomes) {
        if (!run) break;
        run = advanceAdaptiveDevelopmentRun(run, outcome);
      }
      if (!run) throw new StudioError("unsupported", "The draft has no such route");
      return adaptiveDevelopmentWorkflowAction(run)?.step ?? null;
    },
  },
};
