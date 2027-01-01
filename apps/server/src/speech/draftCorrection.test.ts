import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  DecisionEngineError,
} from "@t3tools/contracts/decisionEngine";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as SpeechDraftCorrection from "./draftCorrection.ts";

const cleanupSelection = {
  instanceId: ProviderInstanceId.make("fakeapi"),
  model: "claude-haiku-4-5",
};

function makeTestLayer(options: {
  readonly decide: (
    input: DecisionEngineDecideInput,
  ) => Effect.Effect<DecisionEngineDecideResult, DecisionEngineError>;
  readonly onRunnerCall: () => Effect.Effect<void>;
  readonly edits?: ReadonlyArray<{ readonly old: string; readonly new: string }>;
  readonly threshold?: number;
}) {
  return SpeechDraftCorrection.makeLayer().pipe(
    Layer.provide(Layer.mock(DecisionEngine.DecisionEngine)({ decide: options.decide })),
    Layer.provide(
      Layer.succeed(TextGeneration.TextGeneration, {
        generateTranscriptionPostProcessing: () => Effect.die("unused"),
      } as unknown as TextGeneration.TextGeneration["Service"]),
    ),
    Layer.provide(
      Layer.succeed(TextGenerators.TextGenerators, {
        runner: () =>
          Effect.succeed(() =>
            options.onRunnerCall().pipe(
              Effect.as({
                edits: options.edits ?? [{ old: "נשלוח", new: "נשלח" }],
              }),
            ),
          ),
      } as unknown as TextGenerators.TextGenerators["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    ),
    Layer.provide(
      ServerSettings.layerTest({
        textGenerators: {
          [cleanupSelection.instanceId]: {
            kind: "openaiCompatible",
            baseUrl: "http://127.0.0.1:18999/v1",
            enabled: true,
          },
        },
        textGenerationModelSelection: cleanupSelection,
        speechPostProcessingModelSelection: cleanupSelection,
        ...(options.threshold === undefined
          ? {}
          : { speechCorrectionThreshold: options.threshold }),
      }),
    ),
    Layer.provide(NodeServices.layer),
  );
}

it("shouldSkipDraftCorrection skips empty, punctuation-only, commands, URLs, paths, and code tokens", () => {
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection(""));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("   \n\t "));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("12345..."));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("/compact"));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("https://example.com/foo"));
  assert.isTrue(
    SpeechDraftCorrection.shouldSkipDraftCorrection("apps/server/src/speech/draftCorrection.ts"),
  );
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("C:\\Users\\elias\\file.ts"));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("draft_correction"));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("useState()"));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("`const x = 1`"));
  assert.isTrue(SpeechDraftCorrection.shouldSkipDraftCorrection("```ts\nconst x = 1\n```"));
});

it("shouldSkipDraftCorrection keeps natural language in Hebrew, English, and mixed sentences", () => {
  assert.isFalse(SpeechDraftCorrection.shouldSkipDraftCorrection("נשלוח אותו להייקו"));
  assert.isFalse(SpeechDraftCorrection.shouldSkipDraftCorrection("Fix the typo in this line"));
  assert.isFalse(
    SpeechDraftCorrection.shouldSkipDraftCorrection("תוסיף gate ב-draftCorrection לפני Haiku"),
  );
  assert.isFalse(SpeechDraftCorrection.shouldSkipDraftCorrection("אצ"));
});

it.effect("skips both Decision Engine and cleanup model for code-only spans", () =>
  Effect.gen(function* () {
    let decisionCalls = 0;
    const runnerCalls = yield* Ref.make(0);
    const layer = makeTestLayer({
      decide: () =>
        Effect.sync(() => {
          decisionCalls += 1;
          return {
            engine: "jev",
            model: "jev-latest",
            answers: { needs_correction: { type: "noul", noul: 0.99, confidence: 0.99 } },
            ms: 10,
          };
        }),
      onRunnerCall: () => Ref.update(runnerCalls, (n) => n + 1),
    });

    const result = yield* Effect.gen(function* () {
      const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
      return yield* service.correct({
        span: "https://example.com/docs",
        before: "",
        after: "",
        terms: [],
      });
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(result, { edits: [] });
    assert.strictEqual(decisionCalls, 0);
    assert.strictEqual(yield* Ref.get(runnerCalls), 0);
  }),
);

it.effect("skips cleanup model when Decision Engine reports no correction needed", () =>
  Effect.gen(function* () {
    let seenState = "";
    const runnerCalls = yield* Ref.make(0);
    const layer = makeTestLayer({
      decide: (request) =>
        Effect.sync(() => {
          seenState = request.state ?? "";
          return {
            engine: "jev",
            model: "jev-latest",
            answers: { needs_correction: { type: "noul", noul: 0.12, confidence: 0.88 } },
            ms: 25,
          };
        }),
      onRunnerCall: () => Ref.update(runnerCalls, (n) => n + 1),
    });

    const result = yield* Effect.gen(function* () {
      const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
      return yield* service.correct({
        span: "הטקסט הזה תקין לגמרי",
        before: "שלום ",
        after: "",
        terms: ["Haiku"],
      });
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(result, { edits: [] });
    assert.isTrue(seenState.includes("SPAN:\nהטקסט הזה תקין לגמרי"));
    assert.isTrue(seenState.includes("Terms:\nHaiku"));
    assert.strictEqual(yield* Ref.get(runnerCalls), 0);
  }),
);

it.effect("calls cleanup model when Decision Engine flags a correction", () =>
  Effect.gen(function* () {
    const runnerCalls = yield* Ref.make(0);
    const layer = makeTestLayer({
      decide: () =>
        Effect.succeed({
          engine: "jev",
          model: "jev-latest",
          answers: { needs_correction: { type: "noul", noul: 0.85, confidence: 0.85 } },
          ms: 20,
        }),
      onRunnerCall: () => Ref.update(runnerCalls, (n) => n + 1),
      edits: [{ old: "נשלוח", new: "נשלח" }],
    });

    const result = yield* Effect.gen(function* () {
      const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
      return yield* service.correct({
        span: "רק אם הוא צריך תיקון נשלוח אותו",
        before: "",
        after: "",
        terms: [],
      });
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(result, { edits: [{ old: "נשלוח", new: "נשלח" }] });
    assert.strictEqual(yield* Ref.get(runnerCalls), 1);
  }),
);

it.effect("corrects from the saved threshold up, and at 0 without asking Decision Engine", () =>
  Effect.gen(function* () {
    const correctAt = Effect.fn("correctAt")(function* (threshold: number) {
      const asked = yield* Ref.make(0);
      const corrected = yield* Ref.make(0);
      const layer = makeTestLayer({
        threshold,
        decide: () =>
          Ref.update(asked, (n) => n + 1).pipe(
            Effect.as({
              engine: "jev",
              model: "jev-latest",
              answers: { needs_correction: { type: "noul", noul: 0.6, confidence: 0.6 } },
              ms: 20,
            }),
          ),
        onRunnerCall: () => Ref.update(corrected, (n) => n + 1),
      });
      yield* Effect.gen(function* () {
        const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
        const { decision } = yield* service.correct({
          span: "נשלוח אותו להייקו",
          before: "",
          after: "",
          terms: [],
          explain: true,
        });
        assert.deepStrictEqual(
          decision,
          threshold === 0
            ? { kind: "always" }
            : { kind: "scored", score: 0.6, threshold, model: "jev-latest" },
        );
      }).pipe(Effect.provide(layer));
      return { asked: yield* Ref.get(asked), corrected: yield* Ref.get(corrected) };
    });

    assert.deepStrictEqual(yield* correctAt(0), { asked: 0, corrected: 1 });
    assert.deepStrictEqual(yield* correctAt(0.6), { asked: 1, corrected: 1 });
    assert.deepStrictEqual(yield* correctAt(0.75), { asked: 1, corrected: 0 });
  }),
);

it.effect("falls back to cleanup model when Decision Engine fails", () =>
  Effect.gen(function* () {
    const runnerCalls = yield* Ref.make(0);
    const layer = makeTestLayer({
      decide: () => Effect.fail(new DecisionEngineError({ message: "decision engine timed out" })),
      onRunnerCall: () => Ref.update(runnerCalls, (n) => n + 1),
      edits: [{ old: "נשלוח", new: "נשלח" }],
    });

    const result = yield* Effect.gen(function* () {
      const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
      return yield* service.correct({
        span: "נשלוח אותו להייקו",
        before: "",
        after: "",
        terms: [],
      });
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(result, { edits: [{ old: "נשלוח", new: "נשלח" }] });
    assert.strictEqual(yield* Ref.get(runnerCalls), 1);
  }),
);

it.effect("falls through to cleanup model when Decision Engine is not configured", () =>
  Effect.gen(function* () {
    const runnerCalls = yield* Ref.make(0);
    const layer = makeTestLayer({
      decide: () =>
        Effect.fail(
          new DecisionEngineError({
            engine: "jev",
            message: "Set the jev key in Settings -> Decision Engine",
          }),
        ),
      onRunnerCall: () => Ref.update(runnerCalls, (n) => n + 1),
      edits: [{ old: "teh", new: "the" }],
    });

    const result = yield* Effect.gen(function* () {
      const service = yield* SpeechDraftCorrection.SpeechDraftCorrection;
      return yield* service.correct({
        span: "fix teh bug",
        before: "",
        after: "",
        terms: [],
      });
    }).pipe(Effect.provide(layer));

    assert.deepStrictEqual(result, { edits: [{ old: "teh", new: "the" }] });
    assert.strictEqual(yield* Ref.get(runnerCalls), 1);
  }),
);
