import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  DECISION_ENGINE_LIMITS,
  DecisionEngineDecideInput,
  DEFAULT_DECISION_ENGINE_SETTINGS,
  decisionEngineTestInput,
} from "./decisionEngine.ts";
import { ServerSettings } from "./settings.ts";

const decodeInput = Schema.decodeUnknownSync(DecisionEngineDecideInput);
const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

describe("DecisionEngineDecideInput", () => {
  it("decodes valid noul, choice, and score questions", () => {
    const decoded = decodeInput({
      state: "The pull request adds unit tests.",
      engine: "jev",
      questions: {
        ready: {
          type: "noul",
          instructions: "Is this ready to merge?",
          criteria: { true: "Tests pass", false: "Broken" },
        },
        kind: {
          type: "choice",
          instructions: "Classify the change.",
          criteria: { feat: "New feature", fix: "Bug fix" },
        },
        quality: {
          type: "score",
          instructions: "Rate quality.",
          criteria: ["Poor", "Fair", "Good"],
        },
      },
    });
    expect(decoded.engine).toBe("jev");
    expect(Object.keys(decoded.questions)).toEqual(["ready", "kind", "quality"]);
  });

  it("decodes the Settings test input helper", () => {
    expect(decodeInput(decisionEngineTestInput("gemini")).engine).toBe("gemini");
  });

  it("rejects out-of-range option, level, and question counts", () => {
    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          c: { type: "choice", instructions: "pick", criteria: { only: "one" } },
        },
      }),
    ).toThrow();

    const tooManyOptions: Record<string, string> = {};
    for (let i = 0; i <= DECISION_ENGINE_LIMITS.choiceOptions; i++) {
      tooManyOptions[`o${i}`] = "desc";
    }
    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          c: { type: "choice", instructions: "pick", criteria: tooManyOptions },
        },
      }),
    ).toThrow();

    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          s: { type: "score", instructions: "rate", criteria: ["only"] },
        },
      }),
    ).toThrow();

    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          s: {
            type: "score",
            instructions: "rate",
            criteria: Array.from(
              { length: DECISION_ENGINE_LIMITS.scoreLevels + 1 },
              (_, i) => `${i}`,
            ),
          },
        },
      }),
    ).toThrow();

    expect(() => decodeInput({ state: "x", questions: {} })).toThrow();

    const tooManyQuestions: Record<string, { type: "noul"; instructions: string }> = {};
    for (let i = 0; i <= DECISION_ENGINE_LIMITS.questions; i++) {
      tooManyQuestions[`q${i}`] = { type: "noul", instructions: "ok?" };
    }
    expect(() => decodeInput({ state: "x", questions: tooManyQuestions })).toThrow();
  });

  it("decodes multimodal media and usage-ready score answers", () => {
    const decoded = decodeInput({
      media: [
        { type: "text", text: "Invoice photo" },
        {
          type: "image",
          uri: "https://example.com/invoice.jpg",
          mime_type: "image/jpeg",
          resolution: "low",
        },
      ],
      questions: { signed: { type: "noul", instructions: "Is it signed?" } },
    });
    expect(decoded.media).toHaveLength(2);
  });

  it("rejects requests with neither state nor media, insecure uris, and missing media sources", () => {
    expect(() =>
      decodeInput({
        questions: { q: { type: "noul", instructions: "ok?" } },
      }),
    ).toThrow();
    expect(() =>
      decodeInput({
        media: [{ type: "image", uri: "http://example.com/a.jpg", mime_type: "image/jpeg" }],
        questions: { q: { type: "noul", instructions: "ok?" } },
      }),
    ).toThrow();
    expect(() =>
      decodeInput({
        media: [{ type: "audio", mime_type: "audio/wav" }],
        questions: { q: { type: "noul", instructions: "ok?" } },
      }),
    ).toThrow();
  });

  it("decodes video processing and rejects empty score levels", () => {
    const decoded = decodeInput({
      media: [
        {
          type: "video",
          uri: "https://www.youtube.com/watch?v=9hE5-98ZeCg",
          mime_type: "video/mp4",
          resolution: "low",
          processing: {
            type: "static",
            start_offset: "1s",
            end_offset: "8s",
            fps: 1,
            content_layers: ["frames", "audio"],
          },
        },
      ],
      questions: { fire: { type: "noul", instructions: "Does it show fire?" } },
    });
    expect(decoded.media?.[0]).toMatchObject({ type: "video", processing: { type: "static" } });
    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          s: { type: "score", instructions: "rate", criteria: ["", "Good"] },
        },
      }),
    ).toThrow();
  });

  it("rejects strings exceeding length limits", () => {
    expect(() =>
      decodeInput({
        state: "a".repeat(DECISION_ENGINE_LIMITS.stateChars + 1),
        questions: { q: { type: "noul", instructions: "ok?" } },
      }),
    ).toThrow();

    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          q: {
            type: "noul",
            instructions: "a".repeat(DECISION_ENGINE_LIMITS.instructionsChars + 1),
          },
        },
      }),
    ).toThrow();

    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          q: {
            type: "score",
            instructions: "rate",
            criteria: ["ok", "a".repeat(DECISION_ENGINE_LIMITS.criterionChars + 1)],
          },
        },
      }),
    ).toThrow();

    expect(() =>
      decodeInput({
        state: "x",
        questions: {
          ["a".repeat(DECISION_ENGINE_LIMITS.nameChars + 1)]: {
            type: "noul",
            instructions: "ok?",
          },
        },
      }),
    ).toThrow();
  });

  it("rejects forbidden prototype-pollution keys as question names and choice keys", () => {
    for (const forbidden of ["__proto__", "constructor", "prototype"]) {
      const asQuestion = JSON.parse(
        `{"state":"x","questions":{"${forbidden}":{"type":"noul","instructions":"ok?"}}}`,
      );
      expect(() => decodeInput(asQuestion)).toThrow();

      const asChoice = JSON.parse(
        `{"state":"x","questions":{"q":{"type":"choice","instructions":"pick","criteria":{"${forbidden}":"a","other":"b"}}}}`,
      );
      expect(() => decodeInput(asChoice)).toThrow();
    }
  });

  it("defaults to Gemini with or without stored keys and respects an explicit Jev preference", () => {
    const settings = decodeSettings({});
    expect(settings.decisionEngine).toEqual(DEFAULT_DECISION_ENGINE_SETTINGS);
    expect(settings.decisionEngine.engine).toBe("gemini");
    const keys = { geminiKey: "gem-key", jevKey: "jev-key" };
    expect(decodeSettings({ decisionEngine: keys }).decisionEngine.engine).toBe("gemini");
    expect(
      decodeSettings({ decisionEngine: { ...keys, engine: "jev" } }).decisionEngine.engine,
    ).toBe("jev");
  });
});
