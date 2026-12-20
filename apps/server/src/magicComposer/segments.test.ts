import { assert, describe, it } from "@effect/vitest";
import type { DecisionEngineDecideResult } from "@t3tools/contracts";

import { buildBoundaryPlan, readBoundaryPlan } from "./segments.ts";

function response(
  plan: ReturnType<typeof buildBoundaryPlan>,
  choices: Readonly<Record<string, string>>,
  confidence = 0.95,
): DecisionEngineDecideResult {
  return {
    engine: "jev",
    model: "jev-test",
    ms: 1,
    answers: Object.fromEntries(
      Object.entries(plan.request.questions).map(([key, question]) => {
        const choice = choices[key] ?? (key.startsWith("gap_") ? "same" : "none");
        const probability =
          question.type === "choice"
            ? Object.fromEntries(
                Object.keys(question.criteria).map((option) => [
                  option,
                  option === choice ? confidence : 0.01,
                ]),
              )
            : {};
        return [key, { type: "choice", choice, probabilities: probability, confidence }];
      }),
    ),
  } as DecisionEngineDecideResult;
}

function gapBefore(plan: ReturnType<typeof buildBoundaryPlan>, word: string): string {
  const wordStart = Array.from(plan.text.matchAll(/\S+/gu)).find(
    ([token]) => token === word,
  )?.index;
  return `gap_${plan.candidates.findIndex((option) => option.start === wordStart)}`;
}

describe("model-selected task boundaries", () => {
  it("preserves an exact Hebrew three-task prompt without punctuation", () => {
    const text = "תמשיך בתורים, תתקן את ההקלטה ב־T3 ותייצא את התורים לאקסל";
    const plan = buildBoundaryPlan(text);
    const result = readBoundaryPlan(
      plan,
      response(plan, {
        [gapBefore(plan, "תתקן")]: "independent",
        [gapBefore(plan, "ותייצא")]: "independent",
        shared: "none",
      }),
    );

    assert.deepStrictEqual(
      result.tasks.map((task) => task.text),
      ["תמשיך בתורים, ", "תתקן את ההקלטה ב־T3 ", "ותייצא את התורים לאקסל"],
    );
    assert.strictEqual(result.tasks.map((task) => task.text).join(""), text);
    assert.isFalse(result.needsConfirmation);
  });

  it("keeps a literal JSON body with its directive", () => {
    const text = [
      "For the account settings response, use this literal JSON body:",
      "{}",
      "Also, improve the billing history page so users can find recent invoices more quickly.",
    ].join("\n\n");
    const plan = buildBoundaryPlan(text);
    const result = readBoundaryPlan(
      plan,
      response(plan, {
        [gapBefore(plan, "Also,")]: "independent",
        shared: "none",
      }),
    );

    assert.strictEqual(result.tasks.length, 2);
    assert.include(result.tasks[0]?.text ?? "", "literal JSON body:\n\n{}");
    assert.strictEqual(result.tasks.map((task) => task.text).join(""), text);
    assert.isFalse(result.needsConfirmation);
  });

  it("keeps a bare URL together with its Hebrew instruction despite a requested cut", () => {
    const url = "https://example.com";
    const instruction = "בדוק את האתר ועדכן את סיכום התמחור לפי המידע שמופיע בו.";
    const text = `${url}\n${instruction}`;
    const plan = buildBoundaryPlan(text);
    const result = readBoundaryPlan(
      plan,
      response(plan, {
        [gapBefore(plan, "בדוק")]: "independent",
        shared: "none",
        relation_0: "independent",
      }),
    );

    assert.strictEqual(result.tasks.length, 2);
    assert.strictEqual(result.tasks.map((task) => task.text).join(""), text);
    assert.include(result.tasks[0]?.text ?? "", url);
    assert.include(result.tasks[1]?.text ?? "", instruction);
  });

  it("requires confirmation when a boundary choice is missing, uncertain, or over the candidate budget", () => {
    const text = "Please update the calendar and fix the audio export";
    const plan = buildBoundaryPlan(text);
    const missingAnswer = response(plan, { shared: "none" });
    delete (missingAnswer.answers as Record<string, unknown>).gap_1;
    assert.isTrue(readBoundaryPlan(plan, missingAnswer).needsConfirmation);

    const longPlan = buildBoundaryPlan(
      Array.from({ length: 110 }, (_, index) => `word${index}`).join(" "),
    );
    assert.isFalse(longPlan.overflow);
    assert.isFalse(
      readBoundaryPlan(longPlan, response(longPlan, { shared: "none" })).needsConfirmation,
    );
    const uncertainPlan = buildBoundaryPlan("Please update the calendar and fix the audio export");
    const uncertain = readBoundaryPlan(
      uncertainPlan,
      response(uncertainPlan, { [gapBefore(uncertainPlan, "and")]: "uncertain" }),
    );
    assert.strictEqual(uncertain.tasks.length, 2);
    assert.strictEqual(uncertain.tasks[1]?.relation, "uncertain");
    assert.isTrue(uncertain.needsConfirmation);
  });

  it("prunes adjacent cuts before the task limit and asks for review", () => {
    const text = "Fix recording and export appointments to Excel";
    const plan = buildBoundaryPlan(text);
    const result = readBoundaryPlan(
      plan,
      response(plan, {
        [gapBefore(plan, "and")]: "independent",
        [gapBefore(plan, "export")]: "independent",
      }),
    );

    assert.deepStrictEqual(
      result.tasks.map((task) => task.text),
      ["Fix recording ", "and ", "export appointments to Excel"],
    );
    assert.strictEqual(result.tasks.map((task) => task.text).join(""), text);
    assert.isFalse(result.needsConfirmation);
  });

  it("requires review for a low-confidence cut and shares only a structural preface line", () => {
    const ambiguous = "Fix the recording and export appointments to Excel";
    const plan = buildBoundaryPlan(ambiguous);
    const lowConfidence = readBoundaryPlan(
      plan,
      response(plan, { [gapBefore(plan, "export")]: "independent" }, 0.65),
    );
    assert.strictEqual(lowConfidence.tasks.length, 2);
    assert.isFalse(lowConfidence.needsConfirmation);
    assert.strictEqual(lowConfidence.confidence, 0.65);
    const moderateConfidence = readBoundaryPlan(
      plan,
      response(plan, { [gapBefore(plan, "export")]: "independent" }, 0.73),
    );
    assert.strictEqual(moderateConfidence.confidence, 0.73);

    const sharedText =
      "Use this context for every task.\n\nFix calendar slots and update the parser";
    const sharedPlan = buildBoundaryPlan(sharedText);
    const shared = readBoundaryPlan(
      sharedPlan,
      response(sharedPlan, {
        [gapBefore(sharedPlan, "Fix")]: "independent",
        [gapBefore(sharedPlan, "and")]: "independent",
        shared: "prefix",
      }),
    );
    assert.deepStrictEqual(
      shared.tasks.map((task) => task.text),
      ["Use this context for every task.\n\nFix calendar slots ", "and update the parser"],
    );
    assert.deepStrictEqual(shared.tasks[1]?.sharedRanges, [
      { start: 0, end: "Use this context for every task.\n\n".length },
    ]);
    assert.isTrue(shared.needsConfirmation);
  });

  it("binds URLs, multiline JSON, quotes, fenced and inline code to structural ranges", () => {
    const jsonText =
      'Use this JSON body:\n{\n  "name": "booking",\n  "active": true\n}\nThen update the calendar.';
    const jsonPlan = buildBoundaryPlan(jsonText);
    const json = readBoundaryPlan(
      jsonPlan,
      response(jsonPlan, {
        [gapBefore(jsonPlan, "{")]: "independent",
        [gapBefore(jsonPlan, "Then")]: "independent",
      }),
    );
    assert.strictEqual(json.tasks.length, 3);
    assert.strictEqual(json.tasks.map((task) => task.text).join(""), jsonText);
    assert.ok(json.tasks.some((task) => task.text.includes('"active": true')));
    assert.include(json.tasks.at(-1)?.text ?? "", "Then update");
    assert.isFalse(json.needsConfirmation);

    const urlText = "Use this link for the lookup:\nhttps://example.com";
    const urlPlan = buildBoundaryPlan(urlText);
    const url = readBoundaryPlan(
      urlPlan,
      response(urlPlan, { [gapBefore(urlPlan, "https://example.com")]: "independent" }),
    );
    assert.strictEqual(url.tasks.length, 2);
    assert.strictEqual(url.tasks.map((task) => task.text).join(""), urlText);
    assert.include(url.tasks[1]?.text ?? "", "https://example.com");
    assert.isFalse(url.needsConfirmation);

    const codeText = "Implement `export const value = 1` and update the tests";
    const codePlan = buildBoundaryPlan(codeText);
    const code = readBoundaryPlan(
      codePlan,
      response(codePlan, {
        [gapBefore(codePlan, "const")]: "independent",
        [gapBefore(codePlan, "and")]: "independent",
      }),
    );
    assert.strictEqual(code.tasks.length, 3);
    assert.strictEqual(code.tasks.map((task) => task.text).join(""), codeText);
    assert.ok(code.tasks.some((task) => task.text.includes("`export")));
    assert.isFalse(code.needsConfirmation);

    const fenceText = "Fix this snippet:\n```ts\nconst x = 1;\n```\nThen export it";
    const fencePlan = buildBoundaryPlan(fenceText);
    const fenced = readBoundaryPlan(
      fencePlan,
      response(fencePlan, {
        [gapBefore(fencePlan, "```ts")]: "independent",
        [gapBefore(fencePlan, "Then")]: "independent",
      }),
    );
    assert.strictEqual(fenced.tasks.length, 3);
    assert.strictEqual(fenced.tasks.map((task) => task.text).join(""), fenceText);
    assert.ok(fenced.tasks.some((task) => task.text.includes("```ts")));
    assert.isFalse(fenced.needsConfirmation);

    for (const [text, boundary] of [
      ["תרגם משפט כזה\n\n״שורה ראשונה\nשורה שנייה״\n\nתבדוק את היישום", "שורה"],
      [
        "Translate this sentence.\n\n“Please protect the first half\nand also protect the rest.”\n\nDo something else.",
        "and",
      ],
    ] as const) {
      const quotePlan = buildBoundaryPlan(text);
      const quote = readBoundaryPlan(
        quotePlan,
        response(quotePlan, { [gapBefore(quotePlan, boundary)]: "independent" }),
      );
      assert.strictEqual(quote.tasks.length, 2, text);
      assert.strictEqual(quote.tasks.map((task) => task.text).join(""), text);
      assert.isFalse(quote.needsConfirmation, text);
    }

    for (const [text, boundary] of [
      ['Continue work on the calendar. Also save {"a":2} in my settings', "Also"],
      [
        "Fix the file in the repo. Also check https://example.org/pricing for current prices.",
        "Also",
      ],
    ] as const) {
      const inlinePlan = buildBoundaryPlan(text);
      const inline = readBoundaryPlan(
        inlinePlan,
        response(inlinePlan, { [gapBefore(inlinePlan, boundary)]: "independent" }),
      );
      assert.strictEqual(inline.tasks.length, 2, text);
      assert.include(inline.tasks[1]?.text ?? "", boundary);
      assert.isFalse(inline.needsConfirmation, text);
    }

    const bracketText =
      "ALPHA [here] please test the thread BRAVO [another existing] please check voice CHARLIE [new] make a csv";
    const bracketPlan = buildBoundaryPlan(bracketText);
    const bracket = readBoundaryPlan(
      bracketPlan,
      response(bracketPlan, {
        [gapBefore(bracketPlan, "BRAVO")]: "independent",
        [gapBefore(bracketPlan, "CHARLIE")]: "independent",
      }),
    );
    assert.strictEqual(bracket.tasks.length, 3);
    assert.strictEqual(bracket.tasks.map((task) => task.text).join(""), bracketText);
    assert.isFalse(bracket.needsConfirmation);
  });

  it("allows real cuts outside inline quotes and apostrophes in Hebrew and English", () => {
    for (const text of [
      'Rename to "Save" and export everything',
      "Don’t break booking, and let’s fix T3",
      "Use the U.S. clinic's name and export the report",
      String.raw`Keep the escaped quote \" here and export the report`,
      "תתקן את הדו״ח ב־T3 ותייצא דו״ח",
      'Fix booking and export the "calendar view"',
    ]) {
      const plan = buildBoundaryPlan(text);
      const boundaryWord = text.includes("ותייצא") ? "ותייצא" : "and";
      const result = readBoundaryPlan(
        plan,
        response(plan, { [gapBefore(plan, boundaryWord)]: "independent" }),
      );
      assert.strictEqual(result.tasks.length, 2, text);
      assert.strictEqual(result.tasks.map((task) => task.text).join(""), text);
      assert.isFalse(result.needsConfirmation, text);
    }
    const titleText = 'Use this title:\r\n"Save"\r\nThen export the report';
    const titlePlan = buildBoundaryPlan(titleText);
    const title = readBoundaryPlan(
      titlePlan,
      response(titlePlan, {
        [gapBefore(titlePlan, '"Save"')]: "independent",
        [gapBefore(titlePlan, "Then")]: "independent",
      }),
    );
    assert.strictEqual(title.tasks.length, 3);
    assert.strictEqual(title.tasks.map((task) => task.text).join(""), titleText);
    assert.ok(title.tasks.some((task) => task.text.includes('"Save"')));
    assert.isFalse(title.needsConfirmation);

    const hebrewTitleText = "תשתמש בכותרת:\r\n״שמירה״\r\nואז ייצא את הדוח";
    const hebrewTitlePlan = buildBoundaryPlan(hebrewTitleText);
    const hebrewTitle = readBoundaryPlan(
      hebrewTitlePlan,
      response(hebrewTitlePlan, {
        [gapBefore(hebrewTitlePlan, "״שמירה״")]: "independent",
        [gapBefore(hebrewTitlePlan, "ואז")]: "independent",
      }),
    );
    assert.strictEqual(hebrewTitle.tasks.length, 3);
    assert.strictEqual(hebrewTitle.tasks.map((task) => task.text).join(""), hebrewTitleText);
    assert.ok(hebrewTitle.tasks.some((task) => task.text.includes("״שמירה״")));
    assert.isFalse(hebrewTitle.needsConfirmation);
  });

  it("keeps the full shared paragraph with CRLF and reviews uncertain shared scope", () => {
    const text =
      "Apply to all tasks:\r\nUse the same clinic and timezone.\r\n\r\nFix the calendar and export the report";
    const plan = buildBoundaryPlan(text);
    const confident = readBoundaryPlan(
      plan,
      response(plan, {
        [gapBefore(plan, "Fix")]: "independent",
        [gapBefore(plan, "export")]: "independent",
        shared: "prefix",
      }),
    );
    const prefixEnd = text.indexOf("Fix");
    assert.deepStrictEqual(confident.tasks[1]?.sharedRanges, [{ start: 0, end: prefixEnd }]);
    assert.strictEqual(confident.tasks.map((task) => task.text).join(""), text);

    const uncertain = readBoundaryPlan(
      plan,
      response(plan, { [gapBefore(plan, "Fix")]: "independent", shared: "prefix" }, 0.6),
    );
    assert.strictEqual(uncertain.tasks.length, 1);
    assert.isTrue(uncertain.needsConfirmation);
  });

  it("preserves the strongest dependent relation inside a span and samples the tail", () => {
    const mixed = "Plan booking, sequence the migration, and export the result";
    const mixedPlan = buildBoundaryPlan(mixed);
    const relations = readBoundaryPlan(
      mixedPlan,
      response(mixedPlan, {
        [gapBefore(mixedPlan, "sequence")]: "sequence",
        [gapBefore(mixedPlan, "and")]: "independent",
      }),
    );
    assert.ok(
      relations.tasks.some(
        (task) => task.relation === "sequence" && (task.dependsOn?.length ?? 0) > 0,
      ),
    );
    assert.strictEqual(relations.tasks.length, 3);
    assert.strictEqual(relations.tasks.map((task) => task.text).join(""), mixed);

    const longText = Array.from({ length: 100 }, (_, index) => `word${index}`).join(" ");
    const longPlan = buildBoundaryPlan(longText);
    assert.isFalse(longPlan.overflow);
    assert.strictEqual(longPlan.candidates.at(-1)?.start, longText.indexOf("word99"));
    const long = readBoundaryPlan(
      longPlan,
      response(longPlan, { [gapBefore(longPlan, "word99")]: "independent" }),
    );
    assert.strictEqual(long.tasks.length, 2);
    assert.isFalse(long.needsConfirmation);

    const oneHundredTwenty = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
    const sampled = buildBoundaryPlan(oneHundredTwenty);
    assert.strictEqual(sampled.candidates.length, 119);
    assert.strictEqual(sampled.candidates.at(-1)?.start, oneHundredTwenty.indexOf("word119"));
    assert.include(sampled.request.questions.gap_118?.instructions ?? "", "Boundary 119");
  });

  it("skips the boundary decision for a single long token and bounds local gap context", () => {
    const url = `https://${"a".repeat(4700)}.example`;
    assert.strictEqual(Object.keys(buildBoundaryPlan(url).request.questions).length, 0);
    const plan = buildBoundaryPlan(`Check ${url} and update the clinic summary`);
    assert.isTrue(
      Object.values(plan.request.questions).every((question) => question.instructions.length < 500),
    );
  });
});
