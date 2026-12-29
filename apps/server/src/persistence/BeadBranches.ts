import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { IsoDateTime, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type BeadBranchesRepositoryError,
} from "./Errors.ts";

const BeadBranchRow = Schema.Struct({
  projectId: ProjectId,
  beadId: Schema.String,
  branch: Schema.String,
  linkedAt: IsoDateTime,
  linkedByThreadId: Schema.NullOr(ThreadId),
  /** Where the branch left the default branch when it was linked. */
  forkPoint: Schema.String,
  abandonedAt: Schema.NullOr(IsoDateTime),
  abandonReason: Schema.NullOr(Schema.String),
  /** When its merge did what the owner chose for a merge. */
  mergeHandledAt: Schema.NullOr(IsoDateTime),
});
export type BeadBranchRow = typeof BeadBranchRow.Type;

const MergedPullRequestRow = Schema.Struct({
  headBranch: Schema.String,
  baseBranch: Schema.String,
  headSha: Schema.NullOr(Schema.String),
  mergedAt: Schema.NullOr(Schema.String),
});
export type MergedPullRequestRow = typeof MergedPullRequestRow.Type;

export interface BeadBranchKey {
  readonly projectId: ProjectId;
  readonly beadId: string;
  readonly branch: string;
}

/** Which branches each Beads issue was claimed from, by project and branch name. */
export class BeadBranchesRepository extends Context.Service<
  BeadBranchesRepository,
  {
    /** Keeps an existing link as it is, so linking again never takes back an abandon. */
    readonly link: (
      input: BeadBranchKey & {
        readonly linkedAt: string;
        readonly linkedByThreadId: ThreadId | null;
        readonly forkPoint: string;
      },
    ) => Effect.Effect<void, BeadBranchesRepositoryError>;
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<BeadBranchRow>, BeadBranchesRepositoryError>;
    /** Projects with a branch linked since then whose merge is still to come. */
    readonly awaitingMerge: (
      since: string,
    ) => Effect.Effect<ReadonlyArray<ProjectId>, BeadBranchesRepositoryError>;
    readonly markMergeHandled: (
      input: BeadBranchKey & { readonly at: string },
    ) => Effect.Effect<void, BeadBranchesRepositoryError>;
    /** False when there is no such link. */
    readonly abandon: (
      input: BeadBranchKey & { readonly reason: string; readonly at: string },
    ) => Effect.Effect<boolean, BeadBranchesRepositoryError>;
    /** False when there is no such link. */
    readonly restore: (input: BeadBranchKey) => Effect.Effect<boolean, BeadBranchesRepositoryError>;
    /**
     * Merged pull requests from `branches`, as linked to the project's threads. Deleted threads
     * count: the merge they recorded still happened.
     */
    readonly mergedPullRequests: (input: {
      readonly projectId: ProjectId;
      readonly branches: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<MergedPullRequestRow>, BeadBranchesRepositoryError>;
  }
>()("t3/persistence/BeadBranches/BeadBranchesRepository") {}

function toSqlOrDecodeError(sqlOperation: string, decodeOperation: string) {
  return (cause: unknown): BeadBranchesRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(decodeOperation, cause)
      : new PersistenceSqlError({ operation: sqlOperation, cause });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listRows = SqlSchema.findAll({
    Request: ProjectId,
    Result: BeadBranchRow,
    execute: (projectId) => sql`
      SELECT project_id AS "projectId", bead_id AS "beadId", branch AS "branch",
        linked_at AS "linkedAt", linked_by_thread_id AS "linkedByThreadId",
        fork_point AS "forkPoint", abandoned_at AS "abandonedAt",
        abandon_reason AS "abandonReason", merge_handled_at AS "mergeHandledAt"
      FROM bead_branches
      WHERE project_id = ${projectId}
      ORDER BY linked_at, bead_id, branch
    `,
  });

  // Walks the project's threads by (project_id, updated_at); migration 124's partial index leaves
  // out deleted threads, so its pull-request test only screens rows here before json_each parses.
  const listMergedPullRequests = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: ProjectId, branches: Schema.Array(Schema.String) }),
    Result: MergedPullRequestRow,
    execute: ({ projectId, branches }) => sql`
      SELECT
        json_extract(pr.value, '$.snapshot.headBranch') AS "headBranch",
        json_extract(pr.value, '$.snapshot.baseBranch') AS "baseBranch",
        json_extract(pr.value, '$.snapshot.headSha') AS "headSha",
        json_extract(pr.value, '$.snapshot.mergedAt') AS "mergedAt"
      FROM orchestration_v2_projection_threads AS thread,
        json_each(
          CASE WHEN json_valid(thread.payload_json) THEN thread.payload_json ELSE '{}' END,
          '$.pullRequests'
        ) AS pr
      WHERE thread.project_id = ${projectId}
        AND (CASE WHEN json_valid(thread.payload_json) THEN json_type(thread.payload_json, '$.pullRequests[0]') END) IS NOT NULL
        AND json_extract(pr.value, '$.snapshot.state') = 'merged'
        AND json_extract(pr.value, '$.snapshot.headBranch')
          IN (SELECT value FROM json_each(${JSON.stringify(branches)}))
        AND json_extract(pr.value, '$.snapshot.baseBranch') IS NOT NULL
    `,
  });

  return BeadBranchesRepository.of({
    link: Effect.fn("BeadBranchesRepository.link")(
      function* (input) {
        yield* sql`
          INSERT INTO bead_branches (project_id, bead_id, branch, linked_at, linked_by_thread_id, fork_point)
          VALUES (
            ${input.projectId}, ${input.beadId}, ${input.branch}, ${input.linkedAt},
            ${input.linkedByThreadId}, ${input.forkPoint}
          )
          ON CONFLICT (project_id, bead_id, branch) DO NOTHING
        `;
      },
      Effect.mapError((cause) => new PersistenceSqlError({ operation: "linkBeadBranch", cause })),
    ),
    list: Effect.fn("BeadBranchesRepository.list")((projectId: ProjectId) =>
      listRows(projectId).pipe(
        Effect.mapError(toSqlOrDecodeError("listBeadBranches", "BeadBranchRow")),
      ),
    ),
    awaitingMerge: Effect.fn("BeadBranchesRepository.awaitingMerge")(
      function* (since) {
        const rows = yield* sql<{ readonly project_id: ProjectId }>`
          SELECT DISTINCT project_id FROM bead_branches
          WHERE merge_handled_at IS NULL AND abandoned_at IS NULL AND linked_at >= ${since}
        `;
        return rows.map((row) => row.project_id);
      },
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "listBeadBranchesAwaitingMerge", cause }),
      ),
    ),
    markMergeHandled: Effect.fn("BeadBranchesRepository.markMergeHandled")(
      function* (input) {
        yield* sql`
          UPDATE bead_branches SET merge_handled_at = ${input.at}
          WHERE project_id = ${input.projectId} AND bead_id = ${input.beadId} AND branch = ${input.branch}
        `;
      },
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "markBeadBranchMergeHandled", cause }),
      ),
    ),
    abandon: Effect.fn("BeadBranchesRepository.abandon")(
      function* (input) {
        const rows = yield* sql`
          UPDATE bead_branches SET abandoned_at = ${input.at}, abandon_reason = ${input.reason}
          WHERE project_id = ${input.projectId} AND bead_id = ${input.beadId} AND branch = ${input.branch}
          RETURNING bead_id
        `;
        return rows.length > 0;
      },
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "abandonBeadBranch", cause }),
      ),
    ),
    restore: Effect.fn("BeadBranchesRepository.restore")(
      function* (input) {
        const rows = yield* sql`
          UPDATE bead_branches SET abandoned_at = NULL, abandon_reason = NULL
          WHERE project_id = ${input.projectId} AND bead_id = ${input.beadId} AND branch = ${input.branch}
          RETURNING bead_id
        `;
        return rows.length > 0;
      },
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "restoreBeadBranch", cause }),
      ),
    ),
    mergedPullRequests: Effect.fn("BeadBranchesRepository.mergedPullRequests")((input) =>
      input.branches.length === 0
        ? Effect.succeed([])
        : listMergedPullRequests(input).pipe(
            Effect.mapError(toSqlOrDecodeError("listMergedPullRequests", "MergedPullRequestRow")),
          ),
    ),
  });
});

export const layer = Layer.effect(BeadBranchesRepository, make);
