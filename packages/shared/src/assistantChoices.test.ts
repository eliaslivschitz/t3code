import { describe, expect, it } from "vite-plus/test";

import {
  formatAssistantChoiceReply,
  parseAssistantChoicesBlock,
  splitAssistantChoices,
} from "./assistantChoices.ts";

describe("parseAssistantChoicesBlock", () => {
  it("parses a valid single-select choice block like a follow-up prompt", () => {
    const block = parseAssistantChoicesBlock(
      JSON.stringify({
        id: "server-swap",
        prompt: "החלטה אחת מחכה לך: מתי להחליף שרתים?",
        options: [
          { id: "idle", label: "להחליף כשהשרת פנוי (מומלץ)" },
          { id: "later", label: "להשאיר לעדכון הבא" },
        ],
      }),
    );

    expect(block).toEqual({
      id: "server-swap",
      prompt: "החלטה אחת מחכה לך: מתי להחליף שרתים?",
      multiSelect: false,
      options: [
        {
          id: "idle",
          label: "להחליף כשהשרת פנוי (מומלץ)",
          value: "1. להחליף כשהשרת פנוי (מומלץ)",
        },
        {
          id: "later",
          label: "להשאיר לעדכון הבא",
          value: "2. להשאיר לעדכון הבא",
        },
      ],
    });
  });

  it("preserves explicit multiSelect and rejects duplicate ids or invalid shapes", () => {
    expect(
      parseAssistantChoicesBlock(
        JSON.stringify({
          id: "checks",
          multiSelect: true,
          options: [{ label: "Web" }, { label: "Mobile" }],
        }),
      )?.multiSelect,
    ).toBe(true);

    expect(
      parseAssistantChoicesBlock(
        JSON.stringify({
          id: "dup",
          options: [
            { id: "a", label: "First" },
            { id: "a", label: "Second" },
          ],
        }),
      ),
    ).toBeNull();
    expect(parseAssistantChoicesBlock("{not-json")).toBeNull();
    expect(parseAssistantChoicesBlock(JSON.stringify({ id: "empty", options: [] }))).toBeNull();
  });
});

describe("splitAssistantChoices", () => {
  it("leaves plain numbered lists and normal links completely untouched", () => {
    const prose = "Choose:\n\n1. First item\n2. Second item\n\nSee [docs](https://example.com).";
    expect(splitAssistantChoices(prose)).toEqual([
      { kind: "markdown", markdown: prose, sourceOffset: 0 },
    ]);
  });

  it("splits around valid t3-choices fences and hides unclosed streaming fences", () => {
    const markdown = [
      "Intro text.",
      "",
      "```t3-choices",
      '{"id":"pick","prompt":"Next?","options":[{"label":"Go"},{"label":"Wait"}]}',
      "```",
      "",
      "Trailing note.",
    ].join("\n");

    const parts = splitAssistantChoices(markdown);
    expect(parts.map((part) => part.kind)).toEqual(["markdown", "choices", "markdown"]);

    const streaming = 'Intro\n\n```t3-choices\n{"id":"pick","options":[{"label":"Go';
    expect(splitAssistantChoices(streaming)).toEqual([
      { kind: "markdown", markdown: "Intro\n\n", sourceOffset: 0 },
    ]);
  });

  it("formats unambiguous replies including the question prompt", () => {
    const block = parseAssistantChoicesBlock(
      JSON.stringify({
        id: "swap",
        prompt: "מתי להחליף?",
        options: [{ id: "now", label: "עכשיו", value: "1. עכשיו" }],
      }),
    )!;
    expect(formatAssistantChoiceReply(block, [block.options[0]!])).toBe("מתי להחליף?\n1. עכשיו");
  });
});
