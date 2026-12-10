import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type MagicComposerAssessInput,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as MagicComposerHandlers from "./handlers.ts";
import { MagicComposerToolkit } from "./tools.ts";

const callerId = ThreadId.make("thread:caller");
const siblingId = ThreadId.make("thread:sibling");
const elsewhereId = ThreadId.make("thread:elsewhere");
const callerProject = liveThreadShell(callerId).projectId;

it.effect("dry-runs from the caller's project and backtests the caller's project", () =>
  Effect.gen(function* () {
    const assessed: MagicComposerAssessInput[] = [];
    const backtested: ProjectId[] = [];
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:magic"),
        requestNamespace: "provider:magic",
        thread: {
          threadId: callerId,
          providerSessionId: "provider:magic",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        magicComposer: true,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed(
            threadId === elsewhereId
              ? { ...liveThreadShell(threadId), projectId: ProjectId.make("project:other") }
              : liveThreadShell(threadId),
          ),
      }),
      Layer.mock(MagicComposer.MagicComposer)({
        assess: (input) => {
          assessed.push(input);
          return Effect.succeed({
            outcome: "send",
            segments: [],
            latencyMs: 1,
            reason: "stays_here",
          });
        },
        backtest: (input) => {
          backtested.push(input.projectId);
          return Effect.succeed({ replayed: 0, matched: 0, answered: 0, samples: [] });
        },
      }),
    );

    yield* Effect.gen(function* () {
      const toolkit = yield* MagicComposerToolkit;
      const call = <K extends "t3_magic_route" | "t3_magic_backtest">(
        name: K,
        params: Parameters<typeof toolkit.handle<K>>[1],
      ) =>
        toolkit.handle(name, params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );

      yield* call("t3_magic_route", { text: "Fix the composer" });
      yield* call("t3_magic_route", { text: "Fix the composer", threadId: siblingId });
      expect(
        yield* call("t3_magic_route", { text: "Fix the composer", threadId: elsewhereId }),
      ).toMatchObject({ code: "thread_not_found" });
      yield* call("t3_magic_route", { text: "Fix the composer", asNewThread: true });
      yield* call("t3_magic_backtest", { limit: 3 });

      expect(assessed).toEqual([
        {
          text: "Fix the composer",
          target: { kind: "existing", threadId: callerId },
          dryRun: true,
        },
        {
          text: "Fix the composer",
          target: { kind: "existing", threadId: siblingId },
          dryRun: true,
        },
        {
          text: "Fix the composer",
          target: { kind: "new", projectId: callerProject },
          dryRun: true,
        },
      ]);
      expect(backtested).toEqual([callerProject]);
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
          Layer.provideMerge(dependencies),
        ),
      ),
    );
  }),
);
