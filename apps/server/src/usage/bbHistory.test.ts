// oxlint-disable effecttsgo/node-builtin-import -- The fixture exercises a real SQLite seed file.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { EMPTY_TOTALS } from "@t3tools/provider-core/server/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { readProjectDashboard } from "./projectDashboard.ts";
import { expect, it } from "@effect/vitest";
import { importBbProjectHistory } from "./bbProjectImport.ts";

const turn = {
  providerId: "codex",
  nativeTurnId: "turn",
  model: null,
  totalTokens: null,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  reportedUsd: null,
  complete: 0,
};
const message = { threadId: "old", nativeSessionId: "native", nativeTurnId: "turn" };
const currentArchive = {
  status: "included",
  threads: [
    { id: "old", title: "Earlier work", provider: "codex", updated: 240000, archived: 240000 },
  ],
  messages: [
    { ...message, role: "user", timestampMs: 60000 },
    { ...message, role: "assistant", timestampMs: 180000 },
  ],
  turns: [
    {
      ...turn,
      threadId: "old",
      providerThreadId: "native",
      nativeSessionId: "native",
      startedAt: "1970-01-01T00:01:01.000Z",
    },
  ],
};
const personalArchive = {
  status: "included",
  threads: [
    { id: "other-thread", title: "Foreign", provider: "codex", updated: 1000, archived: null },
  ],
  messages: [],
  turns: [
    {
      ...turn,
      threadId: "other-thread",
      providerThreadId: "only-in-bb",
      nativeSessionId: "only-in-bb",
      startedAt: "1970-01-01T00:01:00.000Z",
      completedAt: "1970-01-01T00:02:00.000Z",
    },
  ],
};

it.effect("imports matched projects once and retains their activity when the seed is removed", () =>
  Effect.gen(function* () {
    const folder = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bb-history-")),
    );
    try {
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("current");
      const date = "2026-01-01";
      yield* sql`INSERT INTO projection_projects
        (project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${projectId},'Current','/repo','[]',${date},${date}),
          ('personal','Personal','/personal-workspaces','[]',${date},${date})`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads
        (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES ('live',${projectId},'Live','codex','default','default',${date},${date},'{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id,thread_id,provider_thread_id,node_id,ordinal,status,payload_json)
        VALUES ('replayed','live','provider','node',1,'completed',
          '{"nativeThreadRef":{"nativeId":"native"},"nativeTurnRef":{"driver":"codex","nativeId":"turn"},"turnTokenUsage":{"inputTokens":100,"outputTokens":30,"usageStatus":"complete"}}')`;
      const frozen = NodePath.join(folder, "frozen.sqlite");
      const seed = new NodeSqlite.DatabaseSync(frozen);
      try {
        seed.exec(
          "CREATE TABLE project_history_imports(source TEXT); INSERT INTO project_history_imports VALUES ('bb'); CREATE TABLE project_history_archives(project_id TEXT,workspace_root TEXT,archive_json TEXT)",
        );
        const insert = seed.prepare("INSERT INTO project_history_archives VALUES (?,?,?)");
        insert.run(projectId, "/repo", JSON.stringify(currentArchive));
        insert.run("personal", "/personal-workspaces", JSON.stringify(personalArchive));
      } finally {
        seed.close();
      }
      yield* importBbProjectHistory(frozen);
      const dashboard = (id = projectId, allowed = true) =>
        readProjectDashboard({ projectId: id, timeZone: "UTC" }, allowed, (_since, { visit }) =>
          Effect.sync(() =>
            visit(
              {
                provider: "codex",
                sessionId: "only-in-bb",
                model: "model",
                timestampMs: 90_000,
                totals: { ...EMPTY_TOTALS, uncachedInputTokens: 100, outputTokens: 50 },
                speed: "standard",
                reportedCostUsd: null,
                dedupeKey: null,
              },
              {
                costUsd: 0.5,
                costSource: "modelPriced",
                categoryCostUsd: null,
                speedPremiumUsd: 0,
                cacheSavingsUsd: null,
              },
            ),
          ),
        );
      const combined = yield* dashboard();

      expect(combined.usage.totalTurns).toBe(1);
      expect(combined.usage.totalTokens).toBe(0);
      expect(combined.hours.messageCount).toBe(1);
      expect(combined.history.bbThreads).toBe(1);
      expect(combined.threads.map((thread) => thread.title)).toEqual(["Live"]);
      yield* Effect.promise(() => NodeFSP.unlink(frozen));
      yield* importBbProjectHistory(frozen);
      expect(yield* dashboard()).toEqual(combined);
      expect((yield* dashboard(projectId, false)).history.bbThreads).toBe(0);
      const personal = yield* dashboard(ProjectId.make("personal"));
      expect(personal.history.bbThreads).toBe(1);
      // The archive adds to the totals without a row of its own.
      expect(personal.usage).toMatchObject({ totalTokens: 150, estimatedCostUsd: 0.5 });
      expect(personal.threads).toEqual([]);
      const saved = NodePath.join(folder, "statev2.sqlite");
      yield* sql`VACUUM INTO ${saved}`;
      expect(
        yield* dashboard().pipe(Effect.provide(NodeSqliteClient.layer({ filename: saved }))),
      ).toEqual(combined);
      yield* Effect.gen(function* () {
        const target = yield* SqlClient.SqlClient;
        yield* target`INSERT INTO projection_projects
            (project_id,title,workspace_root,scripts_json,created_at,updated_at) VALUES
            ('personal','Personal','/personal-workspaces','[]',${date},${date}),
            ('current','Relocated','/somewhere-else','[]',${date},${date})`;
        yield* importBbProjectHistory(saved);
        expect(yield* dashboard(ProjectId.make("personal"))).toEqual(personal);
        expect((yield* dashboard()).history.bbStatus).toBe("unmatched");
      }).pipe(Effect.provide(Layer.fresh(Sqlite.layerMemory)));
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true }));
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
