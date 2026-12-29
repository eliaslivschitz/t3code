import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DecisionEngineError } from "@t3tools/contracts/decisionEngine";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DecisionEngine from "../../../decisionEngine/DecisionEngine.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as DecisionHandlers from "./handlers.ts";
import { DecisionToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:decision");
const threadId = ThreadId.make("thread:decision");

const sampleInput = {
  state: "2 + 2 = 4",
  questions: { correct: { type: "noul" as const, instructions: "Correct?" } },
};

const baseScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider:decision",
  thread: {
    threadId,
    providerSessionId: "provider:decision",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  decisionEngine: true,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

it.effect(
  "returns DecisionEngine results and maps DecisionEngineError to OrchestratorMcpFailure",
  () =>
    Effect.gen(function* () {
      let shouldFail = false;
      const layerDependencies = Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, baseScope()),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
        }),
        Layer.mock(DecisionEngine.DecisionEngine)({
          decide: () =>
            shouldFail
              ? Effect.fail(new DecisionEngineError({ message: "engine down" }))
              : Effect.succeed({
                  engine: "jev",
                  model: "jev-latest",
                  answers: { correct: { type: "noul", noul: 0.99, confidence: 0.99 } },
                  ms: 12,
                }),
        }),
      );

      yield* Effect.gen(function* () {
        const toolkit = yield* DecisionToolkit;
        const call = (params: Parameters<typeof toolkit.handle<"t3_decide">>[1]) =>
          toolkit.handle("t3_decide", params).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((parts) => parts.at(-1)?.result),
          );

        expect(yield* call(sampleInput)).toMatchObject({ engine: "jev", model: "jev-latest" });
        shouldFail = true;
        expect(yield* call(sampleInput)).toMatchObject({
          code: "orchestration_error",
          message: "engine down",
        });
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(DecisionHandlers.layer).pipe(
            Layer.provideMerge(layerDependencies),
          ),
        ),
      );
    }),
);

it.effect("refuses linked callers", () =>
  Effect.gen(function* () {
    const linkedDependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, baseScope()),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () =>
          Effect.succeed({
            ...liveThreadShell(threadId),
            linkOrigin: {
              sessionId: "link-session-1",
              label: "Peer",
            },
          }),
      }),
      Layer.mock(DecisionEngine.DecisionEngine)({
        decide: () => Effect.die("should not be called"),
      }),
    );

    yield* Effect.gen(function* () {
      const toolkit = yield* DecisionToolkit;
      const result = yield* toolkit.handle("t3_decide", sampleInput).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((parts) => parts.at(-1)?.result),
      );
      expect(result).toMatchObject({ code: "capability_denied" });
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(DecisionHandlers.layer).pipe(
          Layer.provideMerge(linkedDependencies),
        ),
      ),
    );
  }),
);
