import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as DecisionEngine from "../../../decisionEngine/DecisionEngine.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { DecisionToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(DecisionToolkit, {
  t3_decide: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      yield* assertLiveCaller(caller);
      yield* assertNotLinked(caller, "spend this environment's Decision Engine key");
      const engine = yield* DecisionEngine.DecisionEngine;
      return yield* engine.decide(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: error.message,
            }),
        ),
      );
    }),
  ),
});
