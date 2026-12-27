import { expect, it } from "vite-plus/test";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { attachmentRouteMetadata } from "./attachmentDocumentPresentation";

it("opens ID-only attachment links and recovers missing preview metadata from a draft", () => {
  const file = attachmentRouteMetadata({});
  expect(file.name).toBeTruthy();
  expect(file.mimeType).toBe("application/octet-stream");
  expect(filePreviewKind(file)).toBe("text");
  expect(filePreviewKind(attachmentRouteMetadata({ mimeType: "application/pdf" }))).toBe("pdf");
  expect(filePreviewKind(attachmentRouteMetadata({ name: "photo.png" }))).toBe("image");

  const draft = { name: "recording.m4a", mimeType: "audio/mp4", sizeBytes: 1234 };
  const restored = attachmentRouteMetadata({}, draft);
  expect(restored).toEqual(draft);
  expect(filePreviewKind(restored)).toBe("audio");
});

it.each([
  [
    "report.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "unsupported",
  ],
  ["analysis.ipynb", "application/x-ipynb+json", "text"],
  ["chart.mmd", "text/vnd.mermaid", "text"],
  ["chart.mermaid", "text/plain", "text"],
  ["font.ttf", "font/ttf", "unsupported"],
] as const)("preserves mobile's existing path for %s (%s)", (name, mimeType, expected) => {
  expect(filePreviewKind({ name, mimeType }, { richDocuments: false })).toBe(expected);
});
