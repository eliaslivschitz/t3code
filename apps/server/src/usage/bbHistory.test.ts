// oxlint-disable effecttsgo/node-builtin-import -- The fixture exercises a real SQLite writer and its WAL file.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { ProjectId } from "@t3tools/contracts";
import { EMPTY_TOTALS } from "@t3tools/provider-core/server/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { readProjectDashboard } from "./projectDashboard.ts";
import { expect, it } from "@effect/vitest";
import { readBbHistory } from "./bbHistory.ts";
import { importBbProjectHistory } from "./bbProjectImport.ts";

it.effect(
  "imports matched projects once and retains their activity when the BB database changes or is removed",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bb-history-")),
      );
      const file = NodePath.join(folder, "bb.db");
      const read = (workspace: string) => Effect.promise(() => readBbHistory(file, workspace));
      expect((yield* read("/repo")).status).toBe("notFound");
      const writer = new NodeSqlite.DatabaseSync(file);
      try {
        writer.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA wal_autocheckpoint=0;
      CREATE TABLE host_daemon_sessions(host_id TEXT, host_name TEXT);
      CREATE TABLE projects(id TEXT, deleted_at INTEGER, kind TEXT);
      CREATE TABLE project_sources(project_id TEXT, path TEXT, type TEXT, host_id TEXT);
      CREATE TABLE environments(project_id TEXT, path TEXT, host_id TEXT, environment_provider_plugin_id TEXT, provider_owns_path INTEGER);
      CREATE TABLE threads(id TEXT PRIMARY KEY, project_id TEXT, provider_id TEXT, title TEXT,
        title_fallback TEXT, updated_at INTEGER, archived_at INTEGER, deleted_at INTEGER, origin_kind TEXT);
      CREATE TABLE events(thread_id TEXT, sequence INTEGER, created_at INTEGER, type TEXT,
        item_kind TEXT, data TEXT, provider_thread_id TEXT, turn_id TEXT);
      CREATE TABLE thread_search_segments(thread_id TEXT, source_seq INTEGER, source_kind TEXT);
      INSERT INTO projects VALUES ('owned',NULL,'standard'),('other',NULL,'personal'),('foreign',NULL,'standard');
      INSERT INTO host_daemon_sessions VALUES ('remote','other-device');
      INSERT INTO project_sources VALUES ('owned','/repo','local_path','local'),
        ('foreign','/repo','local_path','remote');
      INSERT INTO environments VALUES ('other','/repo','local',NULL,0),('other','/personal-workspaces/child','local','environment-personal-workspace',1);
      INSERT INTO threads VALUES ('old','owned','codex',NULL,'Earlier work',240000,240000,NULL,NULL),
        ('other-thread','other','codex','Foreign','',1000,NULL,NULL,NULL),
        ('removed','owned','codex','Deleted','',1000,NULL,1000,NULL);
      INSERT INTO events VALUES
        ('old',1,60000,'client/turn/requested',NULL,'{"initiator":"user"}',NULL,NULL),
        ('old',2,61000,'turn/started',NULL,'{}','native','turn'),
        ('old',3,180000,'item/completed','agentMessage','{}','native','turn'),
        ('old',4,240000,'client/turn/requested',NULL,'{"initiator":"automation"}',NULL,NULL),
        ('other-thread',1,60000,'turn/started',NULL,'{}','only-in-bb','turn'),
        ('other-thread',2,120000,'turn/completed',NULL,'{}','only-in-bb','turn');
      INSERT INTO thread_search_segments VALUES ('old',3,'assistant_message');
    `);
        writer
          .prepare("INSERT INTO host_daemon_sessions VALUES ('local',?)")
          .run(NodeOS.hostname());
        expect((yield* read("/different/checkout")).status).toBe("unmatched");
        expect((yield* read("/personal-workspaces")).threads.map((t) => t.id)).toEqual([
          "other-thread",
        ]);
        const result = yield* read("/repo");
        expect(result.status).toBe("included");
        expect(result.threads.map((t) => [t.id, t.title, t.archived])).toEqual([
          ["old", "Earlier work", 240000],
        ]);
        expect(
          result.messages.map((m) => [m.role, m.timestampMs, m.nativeSessionId, m.nativeTurnId]),
        ).toEqual([
          ["user", 60000, "native", "turn"],
          ["assistant", 180000, "native", "turn"],
        ]);
        expect(result.turns).toHaveLength(1);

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
          insert.run(projectId, "/repo", JSON.stringify(result));
          insert.run(
            "personal",
            "/personal-workspaces",
            JSON.stringify(yield* read("/personal-workspaces")),
          );
        } finally {
          seed.close();
        }
        yield* importBbProjectHistory(frozen);
        const dashboard = (id = projectId, allowed = true) =>
          readProjectDashboard({ projectId: id, timeZone: "UTC" }, allowed, (_start, _end, visit) =>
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
        writer.exec("INSERT INTO project_sources VALUES ('other','/repo','local_path','local')");
        expect((yield* read("/repo")).status).toBe("ambiguous");
        yield* Effect.promise(() => NodeFSP.unlink(frozen));
        yield* importBbProjectHistory(frozen);
        expect(yield* dashboard()).toEqual(combined);
        writer.close();
        yield* Effect.promise(() => NodeFSP.unlink(file));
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
        if (writer.isOpen) writer.close();
        yield* Effect.promise(() => NodeFSP.rm(folder, { recursive: true, force: true }));
      }
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
