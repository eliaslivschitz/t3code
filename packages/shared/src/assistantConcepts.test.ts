import { describe, expect, it } from "vite-plus/test";

import {
  buildExplainPrompt,
  formatConceptHref,
  linkifyAssistantConceptsMarkdown,
  parseConceptHref,
} from "./assistantConcepts.ts";

describe("assistantConcepts", () => {
  it("round-trips concept links cleanly", () => {
    const href = formatConceptHref("Side Chat");
    expect(href).toBe("t3-concept://Side%20Chat");
    expect(parseConceptHref(href)).toBe("Side Chat");
    expect(parseConceptHref("https://example.com")).toBeNull();
    expect(parseConceptHref("t3-concept://")).toBeNull();
  });

  it("linkifies known terms in plain prose without touching code, headings, or existing links", () => {
    const input = [
      "# Fold update",
      "Running on Legion7i and synced to Fold via OTA.",
      "Keep `WebSocket` and [PR](https://example.com/pr/1) untouched.",
      "```ts",
      "const target = 'SQLite';",
      "```",
    ].join("\n");

    const output = linkifyAssistantConceptsMarkdown(input);
    expect(output).toContain("# Fold update");
    expect(output).toContain("[Legion7i](t3-concept://Legion7i)");
    expect(output).toContain("[Fold](t3-concept://Fold)");
    expect(output).toContain("[OTA](t3-concept://OTA)");
    expect(output).toContain("`WebSocket`");
    expect(output).toContain("[PR](https://example.com/pr/1)");
    expect(output).toContain("const target = 'SQLite';");
  });

  it("builds a concise read-only explain prompt", () => {
    const prompt = buildExplainPrompt({
      text: "LegendList",
      contextSnippet: "Both clients scroll inside LegendList.",
    });
    expect(prompt).toContain('Explain "LegendList"');
    expect(prompt).toContain("Do not edit files");
    expect(prompt).toContain("Both clients scroll inside LegendList.");
  });
});
