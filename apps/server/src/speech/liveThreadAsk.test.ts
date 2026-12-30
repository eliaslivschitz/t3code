import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import * as GeminiKey from "./GeminiKey.ts";
import { LiveThreadAsk, layer, spokenThreadAnswer, threadAskLines } from "./liveThreadAsk.ts";

const threadId = ThreadId.make("thread-ask");

const schema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      deleted_at TEXT
    )
  `;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      search_text TEXT
    )
  `;
});

const insertThread = (id: ThreadId, deletedAt: string | null = null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (thread_id, deleted_at)
      VALUES (${id}, ${deletedAt})
    `;
  });

const insertMessage = (
  id: ThreadId,
  index: number,
  role: "user" | "assistant",
  text: string,
  createdBy = role === "user" ? "user" : "agent",
  creationSource = "mcp",
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, created_at, payload_json, search_text
      ) VALUES (
        ${`${id}-${index}`},
        ${id},
        ${role},
        ${String(index).padStart(6, "0")},
        ${JSON.stringify({ text, createdBy, creationSource })},
        ${null}
      )
    `;
  });

const promptOf = (request: HttpClientRequest.HttpClientRequest) => {
  if (request.body._tag !== "Uint8Array") return "";
  const parsed = JSON.parse(new TextDecoder().decode(request.body.body)) as {
    contents?: { parts?: { text?: string }[] }[];
  };
  return parsed.contents?.[0]?.parts?.[0]?.text ?? "";
};

const jsonReply = (request: HttpClientRequest.HttpClientRequest, text: string, status = 200) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      Response.json({ candidates: [{ content: { parts: [{ text }] } }] }, { status }),
    ),
  );

const provide =
  (http: HttpClient.HttpClient, env: Record<string, string>, savedKey = "") =>
  <A, E>(effect: Effect.Effect<A, E, LiveThreadAsk | SqlClient.SqlClient>) =>
    schema.pipe(
      Effect.andThen(() => effect),
      Effect.provide(
        layer.pipe(
          Layer.provide(GeminiKey.layer),
          Layer.provide(ServerSettings.layerTest({ decisionEngine: { geminiKey: savedKey } })),
          Layer.provide(
            Layer.succeed(SecretResolver.SecretResolver, {
              read: () => Effect.die("a saved literal needs no secret provider"),
              invalidate: () => Effect.void,
              label: (provider) => Effect.succeed(provider),
            }),
          ),
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, http)),
          Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    );

it("keeps the start and the end of a thread that does not fit in one answer", () => {
  const rows = [
    { role: "user", text: "keep the amber ledger" },
    ...Array.from({ length: 30 }, (_, index) => ({
      role: "assistant",
      text: `filler ${index} ${"x".repeat(4_000)}`,
    })),
    { role: "assistant", text: "ship on Friday" },
  ];
  const lines = threadAskLines(rows);
  assert.equal(lines[0], "user: keep the amber ledger");
  assert.equal(lines.at(-1), "assistant: ship on Friday");
  assert.ok(lines.includes("…"));
  assert.ok(lines.join("\n").length <= 80_000);
  assert.equal(spokenThreadAnswer("One. Two. Three."), "One. Two.");
  assert.equal(spokenThreadAnswer("   "), "The thread does not say.");
});

it.effect("answers from the thread and does not invent when the model is not needed", () => {
  const prompts: string[] = [];
  const http = HttpClient.make((request) => {
    prompts.push(promptOf(request));
    assert.equal(request.headers["x-goog-api-key"], "test-key");
    assert.ok(String(request.url).includes("gemini-3.5-flash-lite:generateContent"));
    return jsonReply(request, "We kept the amber ledger. The draft was dropped. Then we left.");
  });
  return Effect.gen(function* () {
    yield* insertThread(threadId);
    yield* insertMessage(threadId, 0, "user", "Decision: keep the amber ledger.");
    yield* insertMessage(threadId, 1, "user", ATTACHMENT_ONLY_BOOTSTRAP_PROMPT);
    yield* insertMessage(threadId, 2, "assistant", "Noted.");
    yield* insertMessage(threadId, 3, "user", "Rebase and report back.", "agent");
    yield* insertMessage(threadId, 4, "user", "Delegated task finished.", "agent", "server");
    const ask = yield* LiveThreadAsk;
    const answer = yield* ask.answer({
      threadId,
      question: "What did we decide about the ledger?",
      language: "en",
    });
    assert.equal(answer, "We kept the amber ledger. The draft was dropped.");
    assert.match(prompts[0] ?? "", /user: Decision: keep the amber ledger/);
    assert.match(prompts[0] ?? "", /another agent: Rebase and report back/);
    assert.match(prompts[0] ?? "", /t3code: Delegated task finished/);
    assert.match(prompts[0] ?? "", /Never invent/);
    assert.match(prompts[0] ?? "", /language of this code: en/);
    assert.notMatch(prompts[0] ?? "", /attached one or more files/);

    const emptyId = ThreadId.make("thread-empty");
    yield* insertThread(emptyId);
    assert.equal(
      yield* ask.answer({ threadId: emptyId, question: "What did we decide?" }),
      "The thread does not say.",
    );

    const missing = yield* ask
      .answer({ threadId: ThreadId.make("thread-missing"), question: "Anything?" })
      .pipe(Effect.flip);
    assert.equal(missing._tag, "LiveThreadAskNotFoundError");

    yield* insertThread(ThreadId.make("thread-deleted"), "2026-01-02T00:00:00.000Z");
    const deleted = yield* ask
      .answer({ threadId: ThreadId.make("thread-deleted"), question: "Anything?" })
      .pipe(Effect.flip);
    assert.equal(deleted._tag, "LiveThreadAskNotFoundError");
    assert.equal(prompts.length, 1);
  }).pipe(provide(http, { GEMINI_API_KEY: "environment-key" }, "test-key"));
});

it.effect(
  "finds old content in a long thread, widens the search once, and reports a model failure",
  () => {
    const prompts: string[] = [];
    let calls = 0;
    const http = HttpClient.make((request) => {
      calls += 1;
      prompts.push(promptOf(request));
      if (calls === 1) return jsonReply(request, "On Tuesday, after NOT_FOUND.");
      if (calls === 2) return jsonReply(request, " NOT_FOUND.\n");
      if (calls === 3) return jsonReply(request, "Keep the amber ledger.");
      return jsonReply(request, "no", 500);
    });
    return Effect.gen(function* () {
      yield* insertThread(threadId);
      yield* insertMessage(threadId, 0, "user", "Decision: keep the amber ledger.");
      yield* Effect.forEach(
        Array.from({ length: 698 }, (_, index) => index),
        (index) =>
          insertMessage(
            threadId,
            index + 1,
            "assistant",
            index === 249
              ? `${"x ".repeat(900)} The invoices go out on Tuesday. ${"y ".repeat(900)}`
              : `note ${index} ${"z ".repeat(40)}`,
          ),
        { discard: true },
      );
      yield* insertMessage(threadId, 699, "assistant", "Ship on Friday.");
      const ask = yield* LiveThreadAsk;
      assert.equal(
        yield* ask.answer({ threadId, question: "When is the invoice sent?" }),
        "On Tuesday, after NOT_FOUND.",
      );
      const excerpt = prompts[0] ?? "";
      assert.match(excerpt, /amber ledger/);
      assert.match(excerpt, /assistant: … .*invoices go out on Tuesday/);
      assert.match(excerpt, /Ship on Friday/);
      assert.ok(excerpt.length < 25_000);
      // What the excerpt lacks is looked up in the wider thread before the caller hears an answer.
      assert.equal(
        yield* ask.answer({ threadId, question: "What did we decide?" }),
        "Keep the amber ledger.",
      );
      assert.ok((prompts[2] ?? "").length > 50_000);
      assert.notMatch(prompts[2] ?? "", /NOT_FOUND/);
      const pending = yield* ask
        .answer({ threadId, question: "Again?" })
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("3 seconds");
      const failed = yield* Fiber.join(pending);
      assert.equal(failed._tag, "LiveThreadAskError");
      if (failed._tag === "LiveThreadAskError") assert.equal(failed.reason, "model");
      assert.equal(calls, 5);
    }).pipe(provide(http, { GEMINI_API_KEY: "test-key" }));
  },
);

it.effect("hedges a stalled answer and never reads an empty reply as a missing answer", () => {
  let calls = 0;
  const http = HttpClient.make((request) => {
    calls += 1;
    if (calls === 1) return Effect.never;
    if (calls === 2) return jsonReply(request, "Keep the amber ledger.");
    return jsonReply(request, "");
  });
  return Effect.gen(function* () {
    yield* insertThread(threadId);
    yield* insertMessage(threadId, 0, "user", "Decision: keep the amber ledger.");
    const ask = yield* LiveThreadAsk;
    const stalled = yield* ask
      .answer({ threadId, question: "What did we decide?" })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    assert.equal(yield* Fiber.join(stalled), "Keep the amber ledger.");
    const empty = yield* ask
      .answer({ threadId, question: "What did we decide?" })
      .pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    assert.equal((yield* Fiber.join(empty))._tag, "LiveThreadAskError");
  }).pipe(provide(http, { GEMINI_API_KEY: "test-key" }));
});

const withoutKey: ReadonlyArray<Record<string, string>> = [{}, { GEMINI_API_KEY: " \n" }];

it.effect.each(withoutKey)("does not call the model without a Gemini key: %j", (env) => {
  let calls = 0;
  const http = HttpClient.make(() => {
    calls += 1;
    return Effect.die("the model must not be called");
  });
  return Effect.gen(function* () {
    yield* insertThread(threadId);
    yield* insertMessage(threadId, 0, "user", "Decision: keep the amber ledger.");
    const failed = yield* (yield* LiveThreadAsk)
      .answer({ threadId, question: "What did we decide?" })
      .pipe(Effect.flip);
    assert.equal(failed._tag, "LiveThreadAskError");
    if (failed._tag === "LiveThreadAskError") assert.equal(failed.reason, "unavailable");
    assert.equal(calls, 0);
  }).pipe(provide(http, env, "  "));
});
