import { describe, expect, it } from "vite-plus/test";

import { deriveThreadTitleSeed } from "./threadTitle.ts";

const recordingM4a = {
  type: "file" as const,
  name: "recording-1798522502421-41300ms.m4a",
  mimeType: "audio/mp4",
  sizeBytes: 436_537,
};

const recordingWav = {
  type: "file" as const,
  name: "recording-1734300000000.wav",
  mimeType: "audio/wav",
  sizeBytes: 32_044,
};

const documentFile = {
  type: "file" as const,
  name: "spec.pdf",
  mimeType: "application/pdf",
  sizeBytes: 2_048,
};

describe("deriveThreadTitleSeed", () => {
  it("uses Loading… for voice-only recordings", () => {
    expect(deriveThreadTitleSeed({ text: "", attachments: [recordingM4a] })).toBe("Loading…");
    expect(deriveThreadTitleSeed({ text: "   ", attachments: [recordingWav] })).toBe("Loading…");
    expect(deriveThreadTitleSeed({ text: "", attachments: [recordingM4a, recordingWav] })).toBe(
      "Loading…",
    );
  });

  it("keeps Voice when a recording is mixed with another file", () => {
    expect(deriveThreadTitleSeed({ text: "", attachments: [recordingM4a, documentFile] })).toBe(
      "Voice",
    );
  });

  it("prefers message text over voice placeholder", () => {
    expect(
      deriveThreadTitleSeed({ text: "Summarize this memo", attachments: [recordingM4a] }),
    ).toBe("Summarize this memo");
  });

  it("ignores inline voice chips when computing Loading… seed", () => {
    const context = {
      records: [
        {
          kind: "file" as const,
          contextId: "file_voice_1",
          attachmentId: "att-voice-1",
        },
        {
          kind: "file" as const,
          contextId: "file_doc_1",
          attachmentId: "att-doc-1",
        },
      ],
    };
    const voiceWithId = { ...recordingM4a, id: "att-voice-1" };
    const docWithId = { ...documentFile, id: "att-doc-1" };
    expect(
      deriveThreadTitleSeed({
        text: "[Voice](t3-context://v1/file/file_voice_1)",
        attachments: [voiceWithId],
        context,
      }),
    ).toBe("Loading…");
    expect(
      deriveThreadTitleSeed({
        text: "[Voice](t3-context://v1/file/file_voice_1) please summarize",
        attachments: [voiceWithId],
        context,
      }),
    ).toBe("please summarize");
    expect(
      deriveThreadTitleSeed({
        text: "[spec.pdf](t3-context://v1/file/file_doc_1)",
        attachments: [voiceWithId, docWithId],
        context,
      }),
    ).toBe("spec.pdf");
  });
});
