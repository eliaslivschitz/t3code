import { describe, expect, it } from "@effect/vitest";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import {
  GEMINI_DECISION_URL,
  JEV_DECISION_URL,
  type DecisionFetchLike,
} from "../topGit/topGitDecisionClient.ts";
import * as DecisionEngine from "./DecisionEngine.ts";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const testInput = {
  state: "2 + 2 = 4",
  questions: { ok: { type: "noul" as const, instructions: "Correct?" } },
};

const makeResolverLayer = (secrets: Readonly<Record<string, string>> = {}) =>
  Layer.succeed(SecretResolver.SecretResolver, {
    read: (refs) => Effect.succeed(refs.map((ref) => secrets[ref.reference])),
    invalidate: () => Effect.void,
    label: (provider) => Effect.succeed(provider),
  });

describe("DecisionEngine", () => {
  it.effect("fails cleanly when the active engine key is empty", () => {
    const layer = DecisionEngine.makeLayer().pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(makeResolverLayer()),
    );
    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const result = yield* Effect.flip(engine.decide(testInput));
      expect(result._tag).toBe("DecisionEngineError");
      expect(result.engine).toBe("gemini");
      expect(result.reason).toBe("not_configured");
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "uses settings engine, allows explicit engine override, and resets block on key change",
    () => {
      const clock = 10_000;
      const urls: Array<string> = [];
      let failJev = true;
      const fetchImpl: DecisionFetchLike = async (url) => {
        urls.push(url);
        if (url === JEV_DECISION_URL && failJev) {
          return new Response("quota exceeded secret-jev-1", { status: 429 });
        }
        return jsonResponse({ answers: { ok: { type: "noul", noul: 0.95, confidence: 0.95 } } });
      };

      const settingsLayer = ServerSettings.layerTest({
        decisionEngine: { engine: "jev", jevKey: "secret-jev-1", geminiKey: "secret-gem-1" },
      });
      const layer = Layer.merge(
        settingsLayer,
        DecisionEngine.makeLayer({ fetchImpl, now: () => clock }).pipe(
          Layer.provide(settingsLayer),
          Layer.provide(makeResolverLayer()),
        ),
      );

      return Effect.gen(function* () {
        const engine = yield* DecisionEngine.DecisionEngine;
        const settings = yield* ServerSettings.ServerSettingsService;

        // 429 triggers Gemini fallback & blocks Jev for 60s.
        const first = yield* engine.decide(testInput);
        expect(first.engine).toBe("gemini");

        // Explicit engine override calls Gemini directly.
        const forced = yield* engine.decide({ ...testInput, engine: "gemini" });
        expect(forced.engine).toBe("gemini");

        // Rotating Jev key rebuilds client and resets the 60s block immediately.
        failJev = false;
        yield* settings.updateSettings({ decisionEngine: { jevKey: "secret-jev-2" } });
        const afterRotate = yield* engine.decide(testInput);
        expect(afterRotate.engine).toBe("jev");
        expect(urls).toEqual([
          JEV_DECISION_URL,
          GEMINI_DECISION_URL,
          GEMINI_DECISION_URL,
          JEV_DECISION_URL,
        ]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("resolves secret references through SecretResolver", () => {
    let seenAuth = "";
    const fetchImpl: DecisionFetchLike = async (_url, init) => {
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return jsonResponse({ answers: { ok: { type: "noul", noul: 1, confidence: 1 } } });
    };
    const settingsLayer = ServerSettings.layerTest({
      decisionEngine: {
        engine: "jev",
        jevKey: { provider: SecretProviderId.make("1password"), reference: "op://vault/jev/key" },
        geminiKey: "",
      },
    });
    const layer = DecisionEngine.makeLayer({ fetchImpl }).pipe(
      Layer.provide(settingsLayer),
      Layer.provide(makeResolverLayer({ "op://vault/jev/key": "resolved-jev-token" })),
    );

    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const res = yield* engine.decide(testInput);
      expect(res.engine).toBe("jev");
      expect(seenAuth).toBe("Bearer resolved-jev-token");
    }).pipe(Effect.provide(layer));
  });

  it.effect("still answers on Jev when an unused Gemini secret reference cannot be read", () => {
    const fetchImpl: DecisionFetchLike = async () =>
      jsonResponse({ answers: { ok: { type: "noul", noul: 0.9, confidence: 0.9 } } });
    const settingsLayer = ServerSettings.layerTest({
      decisionEngine: {
        engine: "jev",
        jevKey: "literal-jev-key",
        geminiKey: {
          provider: SecretProviderId.make("1password"),
          reference: "op://vault/locked/gemini",
        },
      },
    });
    const layer = DecisionEngine.makeLayer({ fetchImpl }).pipe(
      Layer.provide(settingsLayer),
      Layer.provide(makeResolverLayer({})),
    );

    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const res = yield* engine.decide(testInput);
      expect(res.engine).toBe("jev");
      const forced = yield* engine.decide({ ...testInput, engine: "jev" });
      expect(forced.engine).toBe("jev");
    }).pipe(Effect.provide(layer));
  });

  it.effect("answers multimodal requests with the Gemini key while Jev is primary", () => {
    const urls: Array<string> = [];
    const fetchImpl: DecisionFetchLike = async (url) => {
      urls.push(url);
      return jsonResponse({ answers: { ok: { type: "noul", noul: 0.9, confidence: 0.9 } } });
    };
    const settingsLayer = ServerSettings.layerTest({
      decisionEngine: { engine: "jev", jevKey: "", geminiKey: "gem-k" },
    });
    const layer = DecisionEngine.makeLayer({ fetchImpl }).pipe(
      Layer.provide(settingsLayer),
      Layer.provide(makeResolverLayer()),
    );
    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const res = yield* engine.decide({
        media: [
          {
            type: "image",
            uri: "https://example.com/screen.png",
            mime_type: "image/png",
          },
        ],
        questions: { ok: { type: "noul", instructions: "Is the screen showing an error?" } },
      });
      expect(res.engine).toBe("gemini");
      expect(urls).toEqual([GEMINI_DECISION_URL]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("uses Decision 2 for text when both keys are configured without a preference", () => {
    const urls: Array<string> = [];
    const fetchImpl: DecisionFetchLike = async (url) => {
      urls.push(url);
      return jsonResponse({ answers: { ok: { type: "noul", noul: 0.9, confidence: 0.9 } } });
    };
    const settingsLayer = ServerSettings.layerTest({
      decisionEngine: { jevKey: "jev-k", geminiKey: "gem-k" },
    });
    const layer = DecisionEngine.makeLayer({ fetchImpl }).pipe(
      Layer.provide(settingsLayer),
      Layer.provide(makeResolverLayer()),
    );
    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const res = yield* engine.decide(testInput);
      expect(res.engine).toBe("gemini");
      expect(res.model).toBe("gemini-decision-2");
      expect(urls).toEqual([GEMINI_DECISION_URL]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("aborts the underlying fetch signal when the fiber is interrupted", () => {
    let aborted = false;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });

    const fetchImpl: DecisionFetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        startedResolve();
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });

    const settingsLayer = ServerSettings.layerTest({
      decisionEngine: { engine: "jev", jevKey: "jev-k", geminiKey: "" },
    });
    const layer = DecisionEngine.makeLayer({ fetchImpl }).pipe(
      Layer.provide(settingsLayer),
      Layer.provide(makeResolverLayer()),
    );

    return Effect.gen(function* () {
      const engine = yield* DecisionEngine.DecisionEngine;
      const fiber = yield* Effect.forkChild(engine.decide(testInput));
      yield* Effect.promise(() => started);
      yield* Fiber.interrupt(fiber);
      expect(aborted).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});
