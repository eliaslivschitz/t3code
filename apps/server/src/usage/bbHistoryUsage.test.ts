import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { readBbUsageTurns } from "./bbHistoryUsage.ts";

function fixture() {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE threads(id TEXT PRIMARY KEY, provider_id TEXT, origin_kind TEXT);
    CREATE TABLE events(thread_id TEXT,provider_thread_id TEXT,turn_id TEXT,type TEXT,created_at INTEGER,sequence INTEGER,data TEXT);
    INSERT INTO threads VALUES ('a','codex',NULL),('b','claude-code',NULL),('c','codex','fork');
  `);
  let sequence = 0;
  const insert = db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?)");
  return {
    db,
    event(thread: string, session: string, turn: string | null, type: string, data: object) {
      sequence++;
      insert.run(thread, session, turn, type, sequence, sequence, JSON.stringify(data));
    },
  };
}

function codex(input: number, output: number, cache: number) {
  return {
    totalTokens: input + output,
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cache,
  };
}

describe("BB project usage", () => {
  it("attributes only the observed part of resumed sessions and differences subsequent cumulative reports", async () => {
    const f = fixture();
    try {
      f.event("a", "s", null, "client/turn/requested", { execution: { model: "model-a" } });
      const first = { total: codex(100, 50, 30), last: codex(20, 10, 4) };
      f.event("a", "s", "one", "thread/tokenUsage/updated", { tokenUsage: first });
      f.event("a", "s", "one", "thread/tokenUsage/updated", { tokenUsage: first });
      f.event("a", "s", "two", "thread/tokenUsage/updated", {
        tokenUsage: { total: codex(140, 70, 33), last: codex(15, 10, 1) },
      });
      f.event("a", "s", "three", "thread/tokenUsage/updated", {
        tokenUsage: { total: codex(5, 2, 1), last: codex(5, 2, 1) },
      });
      f.event("c", "s", "two", "thread/tokenUsage/updated", { tokenUsage: first });
      const turns = await readBbUsageTurns(f.db, ["a", "c"]);
      expect(turns.map((t) => t.totalTokens)).toEqual([30, 60, 7]);
      expect(turns[0]).toMatchObject({
        inputTokens: 20,
        cachedInputTokens: 4,
        model: "model-a",
        complete: 1,
      });
      expect(turns[1]).toMatchObject({ inputTokens: 40, outputTokens: 20, cachedInputTokens: 3 });
    } finally {
      f.db.close();
    }
  });
  it("treats BB thread provisioning as insufficient proof of a zero provider baseline", async () => {
    const f = fixture();
    try {
      for (const thread of ["a", "c"]) {
        f.event(thread, thread, null, "client/thread/start", {});
        f.event(thread, thread, "one", "turn/started", {});
        f.event(thread, thread, "one", "thread/tokenUsage/updated", {
          tokenUsage: { total: codex(100, 50, 30), last: codex(20, 10, 4) },
        });
      }
      const turns = await readBbUsageTurns(f.db, ["a", "c"]);
      expect(turns.map((t) => t.totalTokens)).toEqual([30, 30]);
    } finally {
      f.db.close();
    }
  });
  it("includes Claude cache reads and writes in total input and distinguishes unknown usage from zero", async () => {
    const f = fixture();
    try {
      const counts = {
        totalTokens: 30,
        inputTokens: 4,
        cachedInputTokens: 20,
        cacheReadInputTokens: 13,
        cacheWriteInputTokens: 7,
        outputTokens: 6,
        reasoningOutputTokens: 3,
      };
      f.event("b", "s", "one", "thread/tokenUsage/updated", {
        tokenUsage: { total: counts, last: counts },
      });
      f.event("b", "s", "two", "turn/completed", {});
      f.event("b", "s", "two", "thread/contextWindowUsage/updated", {
        contextWindowUsage: { usedTokens: 10000 },
      });
      f.event("c", "other", "foreign", "turn/completed", {});
      const [measured, unknown] = await readBbUsageTurns(f.db, ["b"]);
      expect(measured).toMatchObject({
        totalTokens: 30,
        inputTokens: 24,
        outputTokens: 6,
        cachedInputTokens: 13,
        cacheCreationTokens: 7,
        reasoningTokens: 3,
      });
      expect(unknown).toMatchObject({ totalTokens: null, complete: 0 });
      expect(await readBbUsageTurns(f.db, [])).toEqual([]);
    } finally {
      f.db.close();
    }
  });
});
