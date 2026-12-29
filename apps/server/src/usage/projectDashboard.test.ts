import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { readProjectDashboard } from "./projectDashboard.ts";
import { UsageAggregator } from "./usageAggregation.ts";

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
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"tags":["Android"],"settledOverride":"settled"}' WHERE thread_id='one'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"tags":["topic:Old","release","topic:Android"]}' WHERE thread_id='two'`;
      yield* thread("foreign", "other", null);
      yield* thread("helper", projectId, null);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"lineage":{"relationshipToParent":"subagent"},"tags":["topic:Android"]}' WHERE thread_id='helper'`;
      yield* thread("settings", projectId, null);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"settingsThread":{},"tags":["topic:Android"]}' WHERE thread_id='settings'`;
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
      yield* sql`UPDATE orchestration_v2_projection_provider_turns SET started_at='2026-01-10T01:00:00Z', completed_at='2026-01-10T01:09:00Z',
        payload_json=json_set(payload_json,'$.nativeThreadRef.nativeId','session','$.nativeTurnRef.driver','codex') WHERE provider_turn_id='measured'`;
      yield* sql`UPDATE orchestration_v2_projection_provider_turns SET started_at='2026-01-10T01:07:00Z', completed_at='2026-01-10T01:10:00Z',
        payload_json=json_set(payload_json,'$.nativeThreadRef.nativeId','session','$.nativeTurnRef.driver','codex') WHERE provider_turn_id='elsewhere'`;
      const result = yield* readProjectDashboard(
        { projectId, timeZone: "UTC" },
        false,
        (_since, { accepts, visit }) =>
          Effect.sync(() => {
            const aggregator = new UsageAggregator({
              timeZone: "UTC",
              sinceDay: date,
              untilDay: date,
              rates: new Map(),
              onContribution: visit,
            });
            const record = {
              provider: "codex" as const,
              sessionId: "session",
              model: "model",
              timestampMs: Date.parse(date + "T01:05:00Z"),
              totals: {
                uncachedInputTokens: 80,
                cachedInputTokens: 20,
                cacheCreationTokens: 0,
                outputTokens: 60,
                reasoningTokens: 10,
              },
              speed: "fast" as const,
              reportedCostUsd: 0.75,
              dedupeKey: "response",
            };
            const records = [
              {
                ...record,
                timestampMs: Date.parse(date + "T01:08:00Z"),
                dedupeKey: "shared",
              },
              record,
              record,
              { ...record, sessionId: "elsewhere", dedupeKey: null },
              {
                ...record,
                timestampMs: Date.parse(date + "T02:00:00Z"),
                dedupeKey: null,
              },
            ];
            for (const owned of records.filter(accepts)) aggregator.add(owned);
            aggregator.finish();
          }),
      );
      assert.deepStrictEqual(
        result.threads.map((t) => t.threadId),
        ["one", "two"],
      );
      assert.strictEqual(result.threads[1]?.archivedAt, date);
      assert.deepStrictEqual(
        result.threads.map((t) => t.topic),
        [null, "Android"],
      );
      assert.deepStrictEqual(
        result.threads.map((t) => t.settled),
        [true, false],
      );
      assert.strictEqual(result.hours.messageCount, 1);
      assert.strictEqual(result.hours.sessionMs, 5 * 60_000);
      assert.strictEqual(result.usage.totalTokens, 160);
      assert.strictEqual(result.usage.cacheCreationTokens, 0);
      assert.strictEqual(result.usage.cachedInputTokens, 20);
      assert.strictEqual(result.usage.completeTurns, 1);
      assert.strictEqual(result.usage.totalTurns, 2);
      assert.strictEqual(result.usage.pricedTurns, 1);
      assert.strictEqual(result.usage.costUsd, 0.75);
      assert.strictEqual(result.threads[1]?.usage.costUsd, null);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
