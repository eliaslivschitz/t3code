import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as GeminiKey from "../../apps/server/src/speech/GeminiKey.ts";
import * as LiveThreadAsk from "../../apps/server/src/speech/liveThreadAsk.ts";

const threadId = ThreadId.make("thread-live-voice-eval");

/** Answers from the fixture lines through the same server model a call uses. */
export async function answerEvalThread(lines: readonly string[], question: string) {
  const messages = lines.map((line, index) => {
    const role = line.startsWith("assistant:") ? "assistant" : "user";
    const text = line.replace(/^(?:user|assistant|guest|another agent):\s*/u, "");
    const createdBy = line.startsWith("another agent:") ? "agent" : "user";
    return {
      index,
      role,
      payload: JSON.stringify({ text, createdBy }),
    };
  });
  return Effect.runPromise(
    Effect.gen(function* () {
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
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (thread_id, deleted_at)
        VALUES (${threadId}, ${null})
      `;
      for (const message of messages) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, created_at, payload_json, search_text
          ) VALUES (
            ${"eval-" + message.index},
            ${threadId},
            ${message.role},
            ${String(message.index).padStart(6, "0")},
            ${message.payload},
            ${null}
          )
        `;
      }
      const ask = yield* LiveThreadAsk.LiveThreadAsk;
      const started = yield* Clock.currentTimeMillis;
      const answer = yield* ask.answer({ threadId, question });
      const ended = yield* Clock.currentTimeMillis;
      return { answer, milliseconds: ended - started };
    }).pipe(
      Effect.provide(
        LiveThreadAsk.layer.pipe(
          Layer.provide(GeminiKey.layerEnvironment),
          Layer.provideMerge(FetchHttpClient.layer),
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    ),
  );
}
