import { assert, describe, it } from "@effect/vitest";
import type {
  DecisionEngineDecideInput,
  DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";

import { buildStartsRequest, readStarts } from "./segments.ts";

/** An engine that chose these words and relations, and "none" where they are not offered. */
function answersOf(
  request: DecisionEngineDecideInput,
  words: ReadonlyArray<number>,
  relations: Readonly<Record<number, string>> = {},
): DecisionEngineDecideResult {
  const confidence = 0.95;
  const answers = Object.entries(request.questions).map(([key, question]) => {
    const [kind, task] = key.split("_");
    const wanted =
      kind === "relation"
        ? (relations[Number(task)] ?? "independent")
        : String(words[Number(task) - 1]);
    const offered = question.type === "choice" && Object.hasOwn(question.criteria, wanted);
    const choice = offered ? wanted : "none";
    return [key, { type: "choice", choice, probabilities: { [choice]: confidence }, confidence }];
  });
  return {
    engine: "gemini",
    model: "test",
    ms: 1,
    answers: Object.fromEntries(answers),
  } as DecisionEngineDecideResult;
}
function splitAt(
  text: string,
  words: ReadonlyArray<number>,
  relations?: Readonly<Record<number, string>>,
) {
  const request = buildStartsRequest(text, words.length, "")!;
  return readStarts(text, words.length, request, answersOf(request, words, relations));
}

describe("splitting a message where its tasks start", () => {
  it("cuts the exact text, whatever stands between the words", () => {
    for (const [text, words, parts] of [
      [
        "תמשיך בתורים, תתקן את ההקלטה ב־T3 ותייצא את התורים לאקסל",
        [1, 3, 7],
        ["תמשיך בתורים, ", "תתקן את ההקלטה ב־T3 ", "ותייצא את התורים לאקסל"],
      ],
      [
        '\n Use this body:\r\n{ "a": 1 }\r\n\r\nThen  update the calendar 🎉\n',
        [1, 8],
        ['\n Use this body:\r\n{ "a": 1 }\r\n\r\n', "Then  update the calendar 🎉\n"],
      ],
    ] as const) {
      const split = splitAt(text, words);
      assert.deepStrictEqual(
        split?.tasks.map((task) => task.text),
        [...parts],
      );
      assert.isAtLeast(split?.certainty ?? 0, 0.95);
    }
  });

  it("gives every task the opening that all of them share, and links the ones that wait", () => {
    const text = "In the shop project fix the menu and then test it and add a page";
    const split = splitAt(text, [5, 8, 12], { 2: "result" });
    assert.deepStrictEqual(
      split?.tasks.map(({ text: slice, relation, dependsOn, sharedRanges }) => ({
        slice,
        relation,
        dependsOn,
        sharedRanges,
      })),
      [
        {
          slice: "In the shop project fix the menu ",
          relation: "independent",
          dependsOn: undefined,
          sharedRanges: undefined,
        },
        {
          slice: "and then test it ",
          relation: "result",
          dependsOn: ["task-1"],
          sharedRanges: [{ start: 0, end: "In the shop project ".length }],
        },
        {
          slice: "and add a page",
          relation: "independent",
          dependsOn: undefined,
          sharedRanges: [{ start: 0, end: "In the shop project ".length }],
        },
      ],
    );
  });

  it("divides the words of a long message between questions that both engines can take", () => {
    const text = Array.from({ length: 420 }, (_, index) => `word${index + 1}`).join(" ");
    const request = buildStartsRequest(text, 3, "")!;
    for (const question of Object.values(request.questions)) {
      assert.isTrue(
        question.type === "choice" && Object.keys(question.criteria).length <= 100,
        question.instructions,
      );
    }
    assert.deepStrictEqual(splitAt(text, [1, 100, 420])?.words, [1, 100, 420]);
  });

  it("does not split where the answers contradict each other", () => {
    const text = "fix the menu and test the page and write to them";
    assert.isUndefined(splitAt(text, [1, 8, 4]));
    assert.isUndefined(splitAt(text, [1, 4, 4]));
    // Named by no question at all.
    assert.isUndefined(splitAt(text, [1, 4, 99]));
  });
});
