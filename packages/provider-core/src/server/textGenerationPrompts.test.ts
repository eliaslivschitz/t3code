import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import { VOICE_MESSAGE } from "./threadTitleContext.ts";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

describe("buildThreadTitlePrompt", () => {
  it("omits raw recording filenames and byte counts from attachment metadata", () => {
    const { prompt } = buildThreadTitlePrompt({
      message: `USER:\n[Attachments: ${VOICE_MESSAGE}]\n\nASSISTANT:\nFixed login.`,
      previousTitle: "Loading…",
      attachments: [
        {
          type: "file",
          id: ChatAttachmentId.make("voice-1"),
          name: "recording-1798522502421-41300ms.m4a",
          mimeType: "audio/mp4",
          sizeBytes: 436_537,
        },
        {
          type: "file",
          id: ChatAttachmentId.make("doc-1"),
          name: "spec.pdf",
          mimeType: "application/pdf",
          sizeBytes: 2_048,
        },
      ],
    });
    expect(prompt).toContain(`- ${VOICE_MESSAGE}`);
    expect(prompt).not.toContain("recording-1798522502421-41300ms.m4a");
    expect(prompt).toContain("- spec.pdf (application/pdf, 2048 bytes)");
  });
});
