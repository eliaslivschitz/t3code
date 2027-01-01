import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Fork-only migrations record their progress in their own table. Upstream's migrator skips every
 * id up to the highest id recorded in `effect_sql_migrations`, so sharing ids 126+ with upstream
 * would make one side silently skip the other's schema.
 */
export const FORK_MIGRATION_TABLE = "t3_fork_migrations";

// 126-131 were first recorded in effect_sql_migrations by fork builds, so live databases may hold them there.
export const FORK_MIGRATION_NAMES = [
  [126, "ProjectHistoryImport"],
  [127, "ContinuityMemory"],
  [128, "AndroidUpdateMailbox"],
  [129, "WorkItems"],
  [130, "WorkItemVerifications"],
  [131, "DropWorkItems"],
  [132, "BeadBranches"],
  [133, "StallWatchdogHistory"],
  [134, "BeadsThreadSync"],
  [135, "LifecycleHookRuns"],
  [136, "StudioChoices"],
  [137, "ResponseTimeChecks"],
  [138, "BeadsTurnJudge"],
  [139, "UserQuestions"],
  [140, "ProjectionProjectsDevAssistantThread"],
  [141, "SettingsThreadIndexes"],
  [142, "DecisionLog"],
] as const;

const FORK_MIGRATION_HEAD = Math.max(...FORK_MIGRATION_NAMES.map(([id]) => id));

const forkNamesById: ReadonlyMap<number, string> = new Map(FORK_MIGRATION_NAMES);

type MigrationRow = { readonly id: number; readonly name: string };

/** True for a row a fork build wrote into the shared ledger, matched by id and name. */
const isForkMigrationRow = (row: MigrationRow) => forkNamesById.get(row.id) === row.name;

/** The shared-ledger history as startup sees it once the fork rows have moved to their own table. */
export const withoutForkMigrationRows = <T extends MigrationRow>(
  history: ReadonlyArray<T>,
): ReadonlyArray<T> => history.filter((row) => !isForkMigrationRow(row));

const ledgerExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
  `.pipe(Effect.map((rows) => rows.length > 0));

/** Whether startup has fork-ledger work: rows to move out of the shared ledger or migrations to run. */
export const forkMigrationsPending = Effect.fn("forkMigrationsPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (yield* ledgerExists(sql, "effect_sql_migrations")) {
    const shared = yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= ${FORK_MIGRATION_NAMES[0][0]}
    `;
    if (shared.some((row) => isForkMigrationRow({ id: row.migration_id, name: row.name }))) {
      return true;
    }
  }
  if (!(yield* ledgerExists(sql, FORK_MIGRATION_TABLE))) return true;
  const [latest] = yield* sql<{
    readonly id: number | null;
  }>`SELECT MAX(migration_id) AS id FROM ${sql(FORK_MIGRATION_TABLE)}`;
  return (latest?.id ?? 0) < FORK_MIGRATION_HEAD;
});

/** Highest id recorded in the fork ledger, or 0 when it is absent. */
export const latestForkMigrationId = Effect.fn("latestForkMigrationId")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* ledgerExists(sql, FORK_MIGRATION_TABLE))) return 0;
  const [latest] = yield* sql<{
    readonly id: number | null;
  }>`SELECT MAX(migration_id) AS id FROM ${sql(FORK_MIGRATION_TABLE)}`;
  return latest?.id ?? 0;
});

/**
 * One-time move of the fork's already-applied rows out of `effect_sql_migrations`, so upstream's
 * migrator sees only ids it owns and runs its own 126+ normally. Idempotent and atomic.
 */
export const reconcileForkMigrations = Effect.fn("reconcileForkMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if (!(yield* ledgerExists(sql, "effect_sql_migrations"))) return [];
      // Early Studio builds claimed 137 before ResponseTimeChecks landed. Replay both
      // idempotent migrations without touching the judgments already stored on disk.
      if (yield* ledgerExists(sql, FORK_MIGRATION_TABLE)) {
        yield* sql`
          DELETE FROM ${sql(FORK_MIGRATION_TABLE)}
          WHERE migration_id = 137 AND name = 'BeadsTurnJudge'
        `;
      }
      const shared = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= ${FORK_MIGRATION_NAMES[0][0]}
      `;
      const moving = shared.filter((row) =>
        isForkMigrationRow({ id: row.migration_id, name: row.name }),
      );
      if (moving.length === 0) return [];
      yield* sql`
        CREATE TABLE IF NOT EXISTS ${sql(FORK_MIGRATION_TABLE)} (
          migration_id integer PRIMARY KEY NOT NULL,
          created_at datetime NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )
      `;
      for (const row of moving) {
        yield* sql`
          INSERT OR IGNORE INTO ${sql(FORK_MIGRATION_TABLE)} (migration_id, created_at, name)
          SELECT migration_id, created_at, name FROM effect_sql_migrations
          WHERE migration_id = ${row.migration_id} AND name = ${row.name}
        `;
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = ${row.migration_id} AND name = ${row.name}
        `;
      }
      return moving.map((row) => [row.migration_id, row.name] as const);
    }),
  );
});
