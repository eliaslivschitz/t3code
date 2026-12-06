import { expect, it } from "vite-plus/test";
import { buildGeminiLiveSetupMessage } from "./geminiLive.ts";
import { defaultLivePreferences } from "./geminiLiveHistory.ts";
import { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";

function setup(visibleThread: string[], language = "") {
  const options = {
    visibleThread,
    preferences: { ...defaultLivePreferences, language },
    onRecord() {},
  };
  const google = buildGeminiLiveSetupMessage(options).setup;
  return { google, openai: buildOpenAIRealtimeSetup(options, google).session };
}

it("uses recent caller language as a soft transcription and spoken reply hint", () => {
  const { google, openai } = setup(["user: מה הפעולה הבאה?", "assistant: Ready"]);
  expect(google.systemInstruction?.parts.map((p) => p.text).join(" ")).toContain(
    "natural spoken Hebrew",
  );
  expect(openai.instructions).toContain("natural spoken Hebrew");
  expect(openai.audio.input.transcription).toMatchObject({
    prompt: expect.stringContaining("עברית"),
  });
  expect(openai.audio.input.transcription).not.toHaveProperty("language");
  expect(
    setup(["user: בוא נמשיך", "user: Let's switch to English"]).openai.audio.input.transcription,
  ).not.toHaveProperty("prompt");
});
it("respects the selected spoken language even when the thread is in another language", () => {
  const { openai, google } = setup(["user: מה הפעולה הבאה?"], "en-US");
  expect(openai.instructions).toContain("en-US");
  expect(openai.audio.input.transcription).toMatchObject({ language: "en" });
  expect(openai.audio.input.transcription).not.toHaveProperty("prompt");
  expect(google.generationConfig.speechConfig?.languageCode).toBe("en-US");
});
