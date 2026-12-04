// @effect-diagnostics nodeBuiltinImport:off -- The optional seed is a separate read-only SQLite database.
import * as NodeFSP from "node:fs/promises";
import * as NodeSqlite from "node:sqlite";
import { BbHistoryStatus, UsageReadError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { emptyBbHistory, readBbHistory } from "./bbHistory.ts";

const numberOrNull = Schema.NullOr(Schema.Number);
const stringOrNull = Schema.NullOr(Schema.String);
const archiveJson = Schema.fromJsonString(
  Schema.Struct({
    status: BbHistoryStatus,
    threads: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        provider: Schema.String,
        updated: Schema.Number,
        archived: numberOrNull,
      }),
    ),
    messages: Schema.Array(
      Schema.Struct({
        role: Schema.Literals(["user", "assistant"]),
        timestampMs: Schema.Number,
        threadId: Schema.String,
        nativeSessionId: stringOrNull,
        nativeTurnId: stringOrNull,
      }),
    ),
    turns: Schema.Array(
      Schema.Struct({
        threadId: Schema.String,
        providerId: Schema.String,
        providerThreadId: Schema.String,
        startedAt: Schema.optional(Schema.String),
        completedAt: Schema.optional(Schema.String),
        nativeSessionId: stringOrNull,
        nativeTurnId: Schema.String,
        model: stringOrNull,
        complete: Schema.Number,
        reportedUsd: Schema.Null,
        totalTokens: numberOrNull,
        inputTokens: numberOrNull,
        outputTokens: numberOrNull,
        cachedInputTokens: numberOrNull,
        cacheCreationTokens: numberOrNull,
        reasoningTokens: numberOrNull,
      }),
    ),
  }),
);
const decodeArchive = Schema.decodeUnknownEffect(archiveJson);
const encodeArchive = Schema.encodeEffect(archiveJson);

interface ArchiveRow {
  project_id: string;
  workspace_root: string;
  archive_json: string;
}

async function readSeed(path: string): Promise<ArchiveRow[] | undefined> {
  try {
    await NodeFSP.access(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    if (!db.prepare("SELECT 1 FROM project_history_imports WHERE source='bb'").get())
      throw new Error("Incomplete project history seed");
    return db
      .prepare("SELECT project_id, workspace_root, archive_json FROM project_history_archives")
      .all() as unknown as ArchiveRow[];
  } finally {
    db.close();
  }
}

export const importBbProjectHistory = Effect.fn("projectHistory.import")(function* (
  databasePath: string | undefined,
  seedPath?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const completed = yield* sql`SELECT 1 FROM project_history_imports WHERE source='bb'`;
  if (completed.length) return;
  const projects = yield* sql<
    Pick<ArchiveRow, "project_id" | "workspace_root">
  >`SELECT project_id, workspace_root FROM projection_projects WHERE deleted_at IS NULL`;
  if (!projects.length) return;
  const seed = seedPath
    ? yield* Effect.tryPromise({
        try: () => readSeed(seedPath),
        catch: (cause) =>
          new UsageReadError({
            reason: "scanFailed",
            detail: "Project history seed could not be read.",
            cause,
          }),
      })
    : undefined;
  if (!seed && !databasePath) return;
  const rows: ArchiveRow[] = [];
  for (const project of projects) {
    if (seed) {
      const row = seed.find(
        (r) => r.project_id === project.project_id && r.workspace_root === project.workspace_root,
      );
      if (row) {
        yield* decodeArchive(row.archive_json);
        rows.push(row);
      }
    } else if (databasePath) {
      const archive = yield* Effect.promise(() =>
        readBbHistory(databasePath, project.workspace_root),
      );
      if (archive.status === "notFound") return;
      if (archive.status === "unavailable")
        return yield* new UsageReadError({
          reason: "scanFailed",
          detail: "Project history archive unavailable.",
        });
      rows.push({ ...project, archive_json: yield* encodeArchive(archive) });
    }
  }
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const claimed =
        yield* sql`INSERT INTO project_history_imports(source) VALUES ('bb') ON CONFLICT DO NOTHING RETURNING source`;
      if (!claimed.length) return;
      for (const row of rows) {
        yield* sql`INSERT INTO project_history_archives ${sql.insert({ ...row })}`;
      }
    }),
  );
});

export const readImportedProjectHistory = Effect.fn("projectHistory.read")(function* (
  projectId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    archive_json: string;
  }>`SELECT archive_json FROM project_history_archives WHERE project_id=${projectId}`;
  if (rows[0]) {
    const payload = rows[0].archive_json;
    return yield* decodeArchive(payload);
  }
  const completed = yield* sql`SELECT 1 FROM project_history_imports WHERE source='bb'`;
  return emptyBbHistory(completed.length ? "unmatched" : "notFound");
});
