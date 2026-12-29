import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import StallWatchdogHistoryMigration from "./Migrations/133_StallWatchdogHistory.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import * as StallWatchdogHistory from "./StallWatchdogHistory.ts";

const layer = StallWatchdogHistory.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const threadId = ThreadId.make("thread:history");
const row = (minute: number, kind: "judge" | "nudge" | "skip") => ({
  at: DateTime.formatIso(DateTime.makeUnsafe(minute * 60_000)),
  kind,
  threadId: kind === "skip" ? null : threadId,
  threadTitle: kind === "skip" ? null : "Queue the release",
  trigger: kind === "skip" ? null : ("failed_run" as const),
  stalled: kind === "judge" ? 0.8 : null,
  action: kind === "judge" ? "nudge" : null,
  confidence: kind === "judge" ? 0.9 : null,
  outcome: kind,
  detail: `minute ${minute}`,
});

it.layer(layer)("StallWatchdogHistoryRepository", (it) => {
  it.effect("pages newest first, filters, prunes to the kept count, and clears", () =>
    Effect.gen(function* () {
      yield* StallWatchdogHistoryMigration;
      const history = yield* StallWatchdogHistory.StallWatchdogHistoryRepository;
      for (const [minute, kind] of [
        [1, "judge"],
        [2, "nudge"],
        [3, "skip"],
        [4, "judge"],
      ] as const) {
        yield* history.append(row(minute, kind), 3);
      }
      const all = yield* history.list({ limit: 10, before: null, kind: null, threadId: null });
      assert.deepStrictEqual(
        all.map((entry) => entry.detail),
        ["minute 4", "minute 3", "minute 2"],
      );
      const older = yield* history.list({
        limit: 10,
        before: Number(all[0]!.id),
        kind: null,
        threadId,
      });
      assert.deepStrictEqual(
        older.map((entry) => entry.detail),
        ["minute 2"],
      );
      assert.deepStrictEqual(yield* history.countsSince(row(3, "skip").at), {
        judgeCalls: 1,
        nudges: 0,
        beadsFiled: 0,
        skipped: 1,
        errors: 0,
      });
      yield* history.clear;
      yield* history.append(row(5, "nudge"), 3);
      const [fresh] = yield* history.list({
        limit: 1,
        before: null,
        kind: "nudge",
        threadId: null,
      });
      assert.isTrue(Number(fresh!.id) > Number(all[0]!.id));
    }),
  );
});
