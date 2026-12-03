import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { readProjectDashboard } from "./projectDashboard.ts";
import { createOverrideRateTable } from "./usagePricing.ts";

it.effect(
  "attributes only owned turns and human activity, including archived threads and attachment prompts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("selected");
      const date = "2026-01-10";
      yield* sql`INSERT INTO projection_projects
      (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId},'Selected','/selected','[]',${date},${date})`;
      const thread = (id: string, project: string, archived: string | null) => sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,archived_at,payload_json)
      VALUES (${id},${project},${id},'codex','default','default',${date},${date},${archived},'{}')`;
      yield* thread("one", projectId, null);
      yield* thread("two", projectId, date);
      yield* thread("foreign", "other", null);
      const message = (
        id: string,
        thread: string,
        role: string,
        minute: number,
        body: string,
        streaming = 0,
      ) => {
        const at = date + "T01:" + String(minute).padStart(2, "0") + ":00Z";
        return sql`INSERT INTO orchestration_v2_projection_messages
        (message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
        VALUES (${id},${thread},${role},${streaming},${at},${at},${body})`;
      };
      yield* message(
        "attachment",
        "one",
        "user",
        2,
        '{"createdBy":"user","text":"","attachments":[{}]}',
      );
      yield* message("reply", "one", "assistant", 7, '{"text":"Done"}');
      yield* message("timer", "one", "user", 25, '{"createdBy":"user","scheduledTaskId":"timer"}');
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES ('automated','one',1,'codex','completed',${date},'{"userMessageId":"timer"}')`;
      yield* message("automatedReply", "one", "assistant", 29, '{"text":"Timer complete"}');
      yield* sql`UPDATE orchestration_v2_projection_messages SET run_id='automated' WHERE message_id='automatedReply'`;
      yield* message("notification", "one", "assistant", 30, '{"notification":{}}');
      yield* message("stream", "one", "assistant", 35, "{}", 1);
      yield* message("agent", "two", "user", 40, '{"createdBy":"agent"}');
      yield* message("other", "foreign", "user", 55, '{"createdBy":"user"}');
      const turn = (id: string, thread: string, ordinal: number, usage: string) => sql`
      INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,payload_json)
      VALUES (${id},${thread},${thread},'node',${ordinal},'completed',${usage})`;
      const full =
        '{"model":"model","turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"cachedInputTokens":20,"outputTokens":50,"reasoningTokens":10}}';
      yield* turn("measured", "one", 1, full);
      yield* turn("unknown", "two", 1, '{"tokenUsage":{"usedTokens":9999}}');
      yield* turn("elsewhere", "foreign", 1, full);
      yield* turn("local", "one", 2, '{"turnTokenUsage":{"localCommand":true}}');
      const rates = createOverrideRateTable({
        model: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 },
      });
      const result = yield* readProjectDashboard(
        { projectId, timeZone: "UTC" },
        new Map(),
        rates,
        new Map(),
      );
      assert.deepStrictEqual(
        result.threads.map((t) => t.threadId),
        ["one", "two"],
      );
      assert.strictEqual(result.threads[1]?.archivedAt, date);
      assert.strictEqual(result.hours.messageCount, 1);
      assert.strictEqual(result.hours.sessionMs, 5 * 60_000);
      assert.strictEqual(result.usage.totalTokens, 150);
      assert.strictEqual(result.usage.cacheCreationTokens, null);
      assert.strictEqual(result.usage.cachedInputTokens, 20);
      assert.strictEqual(result.usage.completeTurns, 1);
      assert.strictEqual(result.usage.totalTurns, 2);
      assert.strictEqual(result.usage.pricedTurns, 1);
      assert.approximately(result.usage.costUsd ?? 0, 0.0002, 1e-10);
      assert.strictEqual(result.threads[1]?.usage.costUsd, null);
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id,thread_id,provider,provider_session_id,status,updated_at,payload_json)
        VALUES ('two','two','acp','native-session','idle',${date},
          '{"contextUsage":{"cost":{"amount":0.5,"currency":"USD"}},"nativeThreadRef":{"nativeId":"session"}}')`;
      yield* turn("second", "two", 2, "{}");
      const read = readProjectDashboard(
        { projectId, timeZone: "UTC" },
        new Map(),
        rates,
        new Map(),
      );
      const mixed = yield* read;
      assert.strictEqual(mixed.usage.reportedCostUsd, 0.5);
      assert.approximately(mixed.usage.costUsd ?? 0, 0.5002, 1e-10);
      assert.strictEqual(mixed.usage.estimatedCostUsd, result.usage.costUsd);
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id,thread_id,provider,provider_session_id,status,updated_at,payload_json)
        VALUES ('elsewhere','foreign','acp','native-session','idle',${date},
          '{"nativeThreadRef":{"nativeId":"session"}}')`;
      assert.strictEqual((yield* read).usage.reportedCostUsd, null);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
