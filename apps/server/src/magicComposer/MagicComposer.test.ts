import { assert, describe, it } from "@effect/vitest";
import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MagicComposer from "./MagicComposer.ts";
import { extractCandidateSegments } from "./segments.ts";

function makeTestLayer(options: {
  readonly enabled?: boolean;
  readonly newThreadEnabled?: boolean;
  readonly splitMode?: "confirm" | "off";
  readonly minConfidence?: number;
  readonly ask:
    | ((
        request: DecisionEngineDecideInput,
        signal: AbortSignal,
      ) => Promise<DecisionEngineDecideResult>)
    | null;
}) {
  return MagicComposer.layer.pipe(
    Layer.provide(
      Layer.succeed(
        DecisionEngine.DecisionEngine,
        DecisionEngine.DecisionEngine.of({
          decide: (request) => {
            if (!options.ask) {
              return Effect.fail(
                new DecisionEngineError({
                  engine: "jev",
                  reason: "not_configured",
                  message: "Set the jev key in Settings -> Decision Engine",
                }),
              );
            }
            const ask = options.ask;
            return Effect.tryPromise({
              try: (signal) => ask(request, signal),
              catch: (error) =>
                new DecisionEngineError({
                  message: error instanceof Error ? error.message : String(error),
                }),
            });
          },
        }),
      ),
    ),
    Layer.provide(
      ServerSettings.layerTest({
        magicComposer: {
          enabled: options.enabled ?? true,
          newThreadEnabled: options.newThreadEnabled ?? true,
          splitMode: options.splitMode ?? "confirm",
          minConfidence: options.minConfidence ?? 0.7,
          instructions: "",
        },
      }),
    ),
    Layer.provide(
      Layer.succeed(ProjectStore.ProjectStoreV2, {
        list: () =>
          Effect.succeed([
            {
              projectId: ProjectId.make("proj-web"),
              title: "Web App",
              workspaceRoot: "/repos/web-app",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              deletedAt: null,
            },
            {
              projectId: ProjectId.make("proj-api"),
              title: "API Server",
              workspaceRoot: "/repos/api-server",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              deletedAt: null,
            },
          ]),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: "claudeAgent",
            displayName: "Claude",
            enabled: true,
            status: "ready",
            installed: true,
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [
              {
                slug: "claude-opus-5-5",
                name: "Claude Opus 5.5",
                isCustom: false,
                capabilities: {
                  reasoningEffortLevels: [],
                  supportsFastMode: false,
                  supportsThinkingToggle: false,
                  contextWindowOptions: [],
                  promptInjectedEffortLevels: [],
                },
              },
              {
                slug: "claude-haiku-5-5",
                name: "Claude Haiku 5.5",
                isCustom: false,
                capabilities: {
                  reasoningEffortLevels: [],
                  supportsFastMode: false,
                  supportsThinkingToggle: false,
                  contextWindowOptions: [],
                  promptInjectedEffortLevels: [],
                },
              },
            ],
          },
        ]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    ),
  );
}

describe("segments", () => {
  it("returns empty for short single-topic messages", () => {
    assert.deepStrictEqual(extractCandidateSegments("Fix the button color"), []);
  });

  it("extracts numbered bullet segments", () => {
    const segments = extractCandidateSegments(
      "1. Fix the login timeout bug on slow networks\n2. Add dark mode toggle to the billing page",
    );
    assert.strictEqual(segments.length, 2);
    assert.strictEqual(segments[0]?.text, "Fix the login timeout bug on slow networks");
    assert.strictEqual(segments[1]?.text, "Add dark mode toggle to the billing page");
  });
});

describe("MagicComposer.assess", () => {
  it.effect("fast-paths short messages without calling DecisionEngine", () =>
    Effect.gen(function* () {
      let calls = 0;
      const layer = makeTestLayer({
        ask: async () => {
          calls += 1;
          throw new Error("should not be called");
        },
      });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "המשך",
          target: { kind: "existing", threadId: ThreadId.make("t-1") },
        });
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "short_or_single");
      assert.strictEqual(calls, 0);
    }),
  );

  it.effect("proposes split when DecisionEngine returns multi_topic_split above threshold", () =>
    Effect.gen(function* () {
      const layer = makeTestLayer({
        ask: async () => ({
          engine: "jev",
          model: "jev-latest",
          answers: {
            split: {
              type: "choice",
              choice: "multi_topic_split",
              probabilities: { multi_topic_split: 0.91, single_topic: 0.09 },
              confidence: 0.91,
            },
          },
          ms: 42,
        }),
      });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "1. Fix the login timeout bug on slow networks\n2. Add dark mode toggle to the billing page",
          target: { kind: "existing", threadId: ThreadId.make("t-1") },
        });
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.segments.length, 2);
      assert.strictEqual(result.confidence, 0.91);
    }),
  );

  it.effect("fails open to send when DecisionEngine errors or times out", () =>
    Effect.gen(function* () {
      const layer = makeTestLayer({
        ask: async () => {
          throw new Error("timed out");
        },
      });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "1. Fix the login timeout bug on slow networks\n2. Add dark mode toggle to the billing page",
          target: { kind: "existing", threadId: ThreadId.make("t-1") },
        });
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "timeout_or_error");
    }),
  );

  it.effect("respects explicitModel in new-thread live-fill", () =>
    Effect.gen(function* () {
      let askedQuestions: ReadonlyArray<string> = [];
      const layer = makeTestLayer({
        ask: async (req) => {
          askedQuestions = Object.keys(req.questions);
          return {
            engine: "jev",
            model: "jev-latest",
            answers: {
              project: {
                type: "choice",
                choice: "proj-api",
                probabilities: { "proj-api": 0.88, "proj-web": 0.12 },
                confidence: 0.88,
              },
            },
            ms: 20,
          };
        },
      });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "Refactor the PostgreSQL connection pool in the API server",
          target: {
            kind: "new",
            projectId: ProjectId.make("proj-web"),
            explicitModel: true,
          },
        });
      }).pipe(Effect.provide(layer));

      assert.deepStrictEqual(askedQuestions, ["project"]);
      assert.strictEqual(result.outcome, "propose");
      assert.strictEqual(result.fill?.projectId, "proj-api");
      assert.strictEqual(result.fill?.modelSelection, undefined);
    }),
  );

  it.effect("reports not_configured for existing thread when DecisionEngine has no key", () =>
    Effect.gen(function* () {
      const layer = makeTestLayer({ ask: null });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "1. Fix the login timeout bug on slow networks\n2. Add dark mode toggle to the billing page",
          target: { kind: "existing", threadId: ThreadId.make("t-1") },
        });
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "not_configured");
    }),
  );

  it.effect("reports not_configured for new thread when DecisionEngine has no key", () =>
    Effect.gen(function* () {
      const layer = makeTestLayer({ ask: null });
      const result = yield* Effect.gen(function* () {
        const mc = yield* MagicComposer.MagicComposer;
        return yield* mc.assess({
          text: "Refactor the PostgreSQL connection pool in the API server",
          target: { kind: "new", projectId: ProjectId.make("proj-web") },
        });
      }).pipe(Effect.provide(layer));

      assert.strictEqual(result.outcome, "send");
      assert.strictEqual(result.reason, "not_configured");
    }),
  );
});
