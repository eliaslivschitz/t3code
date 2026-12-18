import { describe, expect, it } from "vite-plus/test";

import {
  createTopGitDecisionClient,
  GEMINI_DECISION_MODEL,
  GEMINI_DECISION_URL,
  JEV_DECISION_URL,
  type DecisionFetchLike,
} from "./topGitDecisionClient.ts";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("topGitDecisionClient", () => {
  it("sends score questions to Jev and Gemini and parses score answers", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl: DecisionFetchLike = async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return jsonResponse({
        model: url === JEV_DECISION_URL ? "jev-latest" : GEMINI_DECISION_MODEL,
        answers: {
          quality: {
            type: "score",
            score: 2,
            probabilities: { "0": 0.05, "1": 0.15, "2": 0.8 },
            confidence: 0.8,
            legend: { "0": "Low", "1": "Med", "2": "High" },
          },
        },
        usage: { total_input_tokens: 12, total_output_tokens: 0, total_tokens: 12 },
      });
    };

    const ask = createTopGitDecisionClient({
      jevKey: "jev-secret",
      geminiKey: "gem-secret",
      fetchImpl,
    });
    const req = {
      state: "Clean PR with tests.",
      questions: {
        quality: {
          type: "score" as const,
          instructions: "Rate it.",
          criteria: ["Low", "Med", "High"],
        },
      },
    };

    const jevResult = await ask(req, new AbortController().signal, { engine: "jev" });
    expect(jevResult.engine).toBe("jev");
    expect(jevResult.answers.quality).toEqual({
      type: "score",
      score: 2,
      probabilities: { "0": 0.05, "1": 0.15, "2": 0.8 },
      confidence: 0.8,
      legend: { "0": "Low", "1": "Med", "2": "High" },
    });
    expect(jevResult.usage).toEqual({
      totalInputTokens: 12,
      totalOutputTokens: 0,
      totalTokens: 12,
    });
    expect(calls[0]?.url).toBe(JEV_DECISION_URL);
    expect(calls[0]?.body.questions).toEqual(req.questions);

    const gemResult = await ask(req, new AbortController().signal);
    expect(gemResult.engine).toBe("gemini");
    expect(calls[1]?.url).toBe(GEMINI_DECISION_URL);
    expect(calls[1]?.body.model).toBe("gemini-decision-2");
    expect(calls[1]?.body.questions).toEqual({
      quality: { type: "score", instructions: "Rate it.", criteria: ["Low", "Med", "High"] },
    });
  });

  it("sends media to Gemini Decision 2 and skips Jev for multimodal requests", async () => {
    const urls: Array<string> = [];
    const bodies: Array<Record<string, unknown>> = [];
    const ask = createTopGitDecisionClient({
      engine: "jev",
      jevKey: "jev-k",
      geminiKey: "gem-k",
      fetchImpl: async (url, init) => {
        urls.push(url);
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonResponse({
          answers: { fire: { type: "noul", noul: 0.99, confidence: 0.99 } },
        });
      },
    });
    const result = await ask(
      {
        state: "Clip A",
        media: [
          {
            type: "video",
            uri: "https://storage.googleapis.com/generativeai-downloads/videos/ForBiggerBlazes.mp4",
            mime_type: "video/mp4",
            resolution: "low",
          },
        ],
        questions: { fire: { type: "noul", instructions: "Does it show fire?" } },
      },
      new AbortController().signal,
    );
    expect(result.engine).toBe("gemini");
    expect(urls).toEqual([GEMINI_DECISION_URL]);
    expect(bodies[0]?.model).toBe(GEMINI_DECISION_MODEL);
    expect(bodies[0]?.input).toEqual([
      { type: "text", text: "Clip A" },
      {
        type: "video",
        uri: "https://storage.googleapis.com/generativeai-downloads/videos/ForBiggerBlazes.mp4",
        mime_type: "video/mp4",
        resolution: "low",
      },
    ]);
  });

  it("accepts Decision 2 noul probabilities at 0 and 1", async () => {
    const ask = createTopGitDecisionClient({
      engine: "gemini",
      geminiKey: "gem-k",
      fetchImpl: async () =>
        jsonResponse({
          answers: {
            yes: { type: "noul", noul: 1, confidence: 1 },
            no: { type: "noul", noul: 0, confidence: 1 },
          },
        }),
    });
    const result = await ask(
      {
        state: "x",
        questions: {
          yes: { type: "noul", instructions: "yes?" },
          no: { type: "noul", instructions: "no?" },
        },
      },
      new AbortController().signal,
    );
    expect(result.answers.yes).toEqual({ type: "noul", noul: 1, confidence: 1 });
    expect(result.answers.no).toEqual({ type: "noul", noul: 0, confidence: 1 });
  });

  it("rejects out-of-range score, unknown probability level, and empty probabilities", async () => {
    const req = {
      state: "x",
      questions: { q: { type: "score" as const, instructions: "rate", criteria: ["A", "B"] } },
    };

    for (const badAnswer of [
      { type: "score", score: 2, probabilities: { "0": 0.5, "1": 0.5 }, confidence: 0.5 },
      { type: "score", score: 1, probabilities: { "0": 0.5, "2": 0.5 }, confidence: 0.5 },
      { type: "score", score: 1, probabilities: {}, confidence: 0.5 },
    ]) {
      const ask = createTopGitDecisionClient({
        engine: "jev",
        jevKey: "jev-k",
        fetchImpl: async () => jsonResponse({ answers: { q: badAnswer } }),
      });
      await expect(ask(req, new AbortController().signal)).rejects.toThrow();
    }
  });

  it("respects forced engine, 60s Jev quota fallback window, non-quota 403, and preferred gemini", async () => {
    let clock = 1_000;
    const urls: Array<string> = [];
    let jevStatus = 429;
    let jevText = "quota exceeded";

    const fetchImpl: DecisionFetchLike = async (url) => {
      urls.push(url);
      if (url === JEV_DECISION_URL) {
        if (jevStatus !== 200) {
          return new Response(`${jevText} jev-super-secret`, { status: jevStatus });
        }
        return jsonResponse({ answers: { ok: { type: "noul", noul: 0.9, confidence: 0.9 } } });
      }
      return jsonResponse({ answers: { ok: { type: "noul", noul: 0.8, confidence: 0.8 } } });
    };

    const req = {
      state: "2+2=4",
      questions: { ok: { type: "noul" as const, instructions: "ok?" } },
    };
    const ask = createTopGitDecisionClient({
      engine: "jev",
      jevKey: "jev-super-secret",
      geminiKey: "gem-super-secret",
      fetchImpl,
      now: () => clock,
    });

    // Forced Jev on 429 errors with scrubbed key and no Gemini call.
    await expect(ask(req, new AbortController().signal, { engine: "jev" })).rejects.toThrow(
      /returned 429.*\[key\]/,
    );
    expect(urls).toEqual([JEV_DECISION_URL]);

    // Unforced Jev on 429 falls back to Gemini and blocks Jev for 60s.
    const fb = await ask(req, new AbortController().signal);
    expect(fb.engine).toBe("gemini");
    expect(urls).toEqual([JEV_DECISION_URL, JEV_DECISION_URL, GEMINI_DECISION_URL]);

    // Inside 60s window: goes straight to Gemini.
    clock += 30_000;
    await ask(req, new AbortController().signal);
    expect(urls).toEqual([
      JEV_DECISION_URL,
      JEV_DECISION_URL,
      GEMINI_DECISION_URL,
      GEMINI_DECISION_URL,
    ]);

    // After 60s window: tries Jev again.
    clock += 31_000;
    jevStatus = 200;
    const recovered = await ask(req, new AbortController().signal);
    expect(recovered.engine).toBe("jev");

    // Non-quota 403 does not fall back.
    jevStatus = 403;
    jevText = "invalid api key";
    await expect(ask(req, new AbortController().signal)).rejects.toThrow(/returned 403/);

    // Preferred gemini on 429 does not fall back to Jev.
    const gemUrls: Array<string> = [];
    const gemAsk = createTopGitDecisionClient({
      engine: "gemini",
      jevKey: "jev-k",
      geminiKey: "gem-k",
      fetchImpl: async (url) => {
        gemUrls.push(url);
        return new Response("rate limit", { status: 429 });
      },
    });
    await expect(gemAsk(req, new AbortController().signal)).rejects.toThrow(/429/);
    expect(gemUrls).toEqual([GEMINI_DECISION_URL]);
  });

  it("rejects over-limit requests before calling fetch", async () => {
    let called = false;
    const ask = createTopGitDecisionClient({
      jevKey: "k",
      fetchImpl: async () => {
        called = true;
        return jsonResponse({});
      },
    });
    await expect(
      ask(
        { state: "a".repeat(1_000_001), questions: { ok: { type: "noul", instructions: "ok?" } } },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/1000000/);
    expect(called).toBe(false);
  });
});
