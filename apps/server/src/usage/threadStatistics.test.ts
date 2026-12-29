import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { EMPTY_TOTALS } from "@t3tools/provider-core/server/usage";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import type { ScanUsage } from "./projectDashboard.ts";
import { readThreadStatistics } from "./threadStatistics.ts";

const minutes = (count: number) => count * 60_000;
const at = (minute: number) => `2026-01-10T10:${String(minute).padStart(2, "0")}:00.000Z`;

it.effect("takes the waits off the agent's time and keeps its helpers apart", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const thread = (id: string) => sql`
      INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: id,
        project_id: "project",
        title: id,
        default_provider: "claudeAgent",
        runtime_mode: "default",
        interaction_mode: "default",
        created_at: at(0),
        updated_at: at(0),
        payload_json: "{}",
      })}`;
    /** The thread's session has the thread's name. `to` is null while the turn runs. */
    const turn = (threadId: string, ordinal: number, from: number, to: number | null) => sql`
      INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
        provider_turn_id: `${threadId}:${ordinal}`,
        thread_id: threadId,
        provider_thread_id: threadId,
        node_id: "node",
        ordinal,
        status: to === null ? "running" : "completed",
        started_at: at(from),
        completed_at: to === null ? null : at(to),
        payload_json: `{"nativeTurnRef":{"driver":"claudeAgent"},"nativeThreadRef":{"nativeId":"${threadId}"}}`,
      })}`;
    let items = 0;
    /** `to` is null while it is open. */
    const item = (turnId: string, type: string, from: number, to: number | null) => sql`
      INSERT INTO orchestration_v2_projection_turn_items ${sql.insert({
        turn_item_id: `item:${++items}`,
        thread_id: "main",
        run_id: "run",
        provider_turn_id: turnId,
        ordinal: items,
        type,
        status: to === null ? "waiting" : "completed",
        updated_at: at(0),
        payload_json: JSON.stringify({
          startedAt: at(from),
          completedAt: to === null ? null : at(to),
        }),
      })}`;
    const helper = (
      id: string,
      parent: string,
      child:
        | { readonly threadId: string }
        | { readonly remote: string; readonly from: number; readonly to: number },
    ) => sql`
      INSERT INTO orchestration_v2_projection_subagents ${sql.insert({
        subagent_id: id,
        thread_id: parent,
        parent_node_id: "node",
        provider: "claudeAgent",
        driver: "threadId" in child ? "claudeAgent" : "remote",
        child_thread_id: "threadId" in child ? child.threadId : null,
        origin: "app_owned",
        status: "completed",
        started_at: "threadId" in child ? null : at(child.from),
        completed_at: "threadId" in child ? null : at(child.to),
        updated_at: at(0),
        payload_json: JSON.stringify(
          "remote" in child ? { remoteChild: { threadId: child.remote } } : {},
        ),
      })}`;

    yield* thread("main");
    yield* turn("main", 1, 0, 10);
    // Two questions at once are one wait, from 2 to 6, whatever else is reported meanwhile.
    yield* item("main:1", "user_input_request", 2, 5);
    yield* item("main:1", "notification", 3, 3);
    yield* item("main:1", "user_input_request", 4, 6);
    // Nobody ever answered this card. The agent went on a minute later.
    yield* item("main:1", "handoff_request", 7, null);
    yield* item("main:1", "command_execution", 8, 9);
    yield* thread("helper");
    yield* helper("helper", "main", { threadId: "helper" });
    yield* turn("helper", 1, 3, 8);
    yield* thread("helper's helper");
    yield* helper("helper's helper", "helper", { threadId: "helper's helper" });
    yield* turn("helper's helper", 1, 4, 5);
    yield* helper("on another machine", "main", { remote: "remote", from: 10, to: 12 });
    yield* helper("its second message", "main", { remote: "remote", from: 14, to: 15 });

    const scan: ScanUsage = (_since, { accepts, visit }) =>
      Effect.sync(() => {
        const records = [
          ["main", 100],
          ["helper", 30],
          ["helper's helper", 5],
          ["unrelated", 1000],
        ] as const;
        for (const [sessionId, outputTokens] of records) {
          const record = {
            provider: "claude" as const,
            sessionId,
            model: "model",
            timestampMs: Date.parse(at(5)),
            totals: { ...EMPTY_TOTALS, outputTokens },
            speed: "standard" as const,
            reportedCostUsd: null,
            dedupeKey: null,
          };
          if (!accepts(record)) continue;
          visit(record, {
            costUsd: outputTokens / 100,
            costSource: "modelPriced",
            categoryCostUsd: null,
            speedPremiumUsd: 0,
            cacheSavingsUsd: null,
          });
        }
      });
    const read = readThreadStatistics({ threadId: ThreadId.make("main"), timeZone: "UTC" }, scan);

    yield* TestClock.setTime(Date.parse(at(20)));
    const finished = yield* read;
    assert.strictEqual(finished.startedAt, at(0));
    assert.strictEqual(finished.workedMs, minutes(10 - 4 - 1));
    assert.strictEqual(finished.workingAt, null);
    assert.deepStrictEqual(finished.helpers, { count: 3, workedMs: minutes(5 + 1 + 2 + 1) });
    assert.strictEqual(finished.usage?.thread.totalTokens, 100);
    assert.strictEqual(finished.usage?.helpers.totalTokens, 35);
    assert.strictEqual(finished.usage?.helpers.costUsd, 0.35);
    // Nothing here says what the one on another machine used.
    assert.strictEqual(finished.usage?.helpers.totalTurns, 4);
    assert.strictEqual(finished.usage?.helpers.measuredTurns, 2);

    yield* turn("main", 2, 20, null);
    yield* item("main:2", "user_input_request", 25, null);
    yield* TestClock.setTime(Date.parse(at(30)));
    const asking = yield* read;
    assert.strictEqual(asking.workedMs, minutes(5 + 5));
    assert.strictEqual(asking.workingAt, null);

    yield* sql`UPDATE orchestration_v2_projection_turn_items
      SET payload_json = ${JSON.stringify({ startedAt: at(25), completedAt: at(28) })}
      WHERE provider_turn_id = 'main:2'`;
    const working = yield* read;
    assert.strictEqual(working.workedMs, minutes(5 + 7));
    assert.strictEqual(working.workingAt, at(30));
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
