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

  it("defaults ServerSettings.decisionEngine when omitted", () => {
    const settings = decodeSettings({});
    expect(settings.decisionEngine).toEqual(DEFAULT_DECISION_ENGINE_SETTINGS);
  });
});
