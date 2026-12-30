import { expect, it } from "vite-plus/test";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { buildGeminiLiveSetupMessage } from "./geminiLive.ts";
import { defaultLivePreferences } from "./geminiLiveHistory.ts";
import { liveThreadFeed } from "./liveThreadFeed.ts";
import { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";

function setup(visibleThread: readonly string[], language = "", thread?: string) {
  const options = {
    visibleThread,
    ...(thread && { thread }),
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
  expect(openai.audio.input.transcription).toMatchObject({ languages: ["he", "en"] });
  expect(
    setup(["user: בוא נמשיך", "user: Let's switch to English"]).openai.audio.input.transcription,
  ).not.toHaveProperty("prompt");
});
it("does not take another agent's request for the caller's words", () => {
  const message = (role: "user" | "assistant", createdBy: "user" | "agent", text: string) =>
    ({ role, createdBy, text }) as OrchestrationV2ConversationMessage;
  const messages = [
    message("user", "user", "בוא נמשיך"),
    message("user", "agent", "Rebase and report back."),
    message("assistant", "agent", "Rebased."),
  ];
  const thread = Atom.make({
    projection: { runs: [], turnItems: [], runtimeRequests: [], messages },
  });
  const { google, openai } = setup(liveThreadFeed(AtomRegistry.make(), thread).rows());
  const parts = google.systemInstruction!.parts.map((part) => part.text);
  expect(parts.join(" ")).toContain("natural spoken Hebrew");
  expect(openai.audio.input.transcription).toMatchObject({
    prompt: expect.stringContaining("עברית"),
  });
  expect(JSON.parse(parts.at(-1)!).recent).toEqual([
    "another agent: Rebase and report back.",
    "assistant: Rebased.",
  ]);
});
it("respects the selected spoken language even when the thread is in another language", () => {
  const { openai, google } = setup(["user: מה הפעולה הבאה?"], "en-US");
  expect(openai.instructions).toContain("en-US");
  expect(openai.audio.input.transcription).toMatchObject({ languages: ["en"] });
  expect(openai.audio.input.transcription).not.toHaveProperty("prompt");
  expect(google.generationConfig.speechConfig?.languageCode).toBe("en-US");
});
it("gives the transcript the thread's name without what makes OpenAI refuse the session", () => {
  const keywords = (thread: string) =>
    setup(["user: hi"], "", thread).openai.audio.input.transcription?.keywords;
  expect(keywords("Magic <b>Composer</b>\n🚀")).toEqual(["Magic b Composer /b 🚀"]);
  expect(keywords("🚀".repeat(200))).toEqual(["🚀".repeat(120)]);
  expect(setup(["user: hi"]).openai.audio.input.transcription).not.toHaveProperty("keywords");
});
