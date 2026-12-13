import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { IsoDateTime, ProjectId, ThreadId } from "@t3tools/contracts";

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
  /** The branch tip when it was linked; null when Git could not resolve it then. */
  tipAtLink: Schema.NullOr(Schema.String),
  /** The branch tip when it was first seen merged; kept, so a merge stays known. */
  mergedTipSha: Schema.NullOr(Schema.String),
  abandonedAt: Schema.NullOr(IsoDateTime),
  abandonReason: Schema.NullOr(Schema.String),
});
export type BeadBranchRow = typeof BeadBranchRow.Type;

const MergedPullRequestRow = Schema.Struct({
  headBranch: Schema.String,
  baseBranch: Schema.String,
});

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
        readonly tipAtLink: string | null;
      },
    ) => Effect.Effect<void, BeadBranchesRepositoryError>;
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<BeadBranchRow>, BeadBranchesRepositoryError>;
    /** False when there is no such link. */
    readonly abandon: (
      input: BeadBranchKey & { readonly reason: string; readonly at: string },
    ) => Effect.Effect<boolean, BeadBranchesRepositoryError>;
    /** False when there is no such link. */
    readonly restore: (input: BeadBranchKey) => Effect.Effect<boolean, BeadBranchesRepositoryError>;
    readonly markMerged: (
      input: BeadBranchKey & { readonly tipSha: string },
    ) => Effect.Effect<void, BeadBranchesRepositoryError>;
    /** Head and base branches of the merged pull requests linked to the project's threads. */
    readonly mergedPullRequests: (
      projectId: ProjectId,
    ) => Effect.Effect<
      ReadonlyArray<typeof MergedPullRequestRow.Type>,
      BeadBranchesRepositoryError
    >;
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
        tip_at_link AS "tipAtLink", merged_tip_sha AS "mergedTipSha",
        abandoned_at AS "abandonedAt", abandon_reason AS "abandonReason"
      FROM bead_branches
      WHERE project_id = ${projectId}
      ORDER BY linked_at, bead_id, branch
    `,
  });

  const listMergedPullRequests = SqlSchema.findAll({
    Request: ProjectId,
    Result: MergedPullRequestRow,
    execute: (projectId) => sql`
      SELECT DISTINCT
        json_extract(pr.value, '$.snapshot.headBranch') AS "headBranch",
        json_extract(pr.value, '$.snapshot.baseBranch') AS "baseBranch"
      FROM orchestration_v2_projection_threads AS thread,
        json_each(thread.payload_json, '$.pullRequests') AS pr
      WHERE thread.project_id = ${projectId}
        AND thread.deleted_at IS NULL
        AND json_valid(thread.payload_json)
        AND json_extract(pr.value, '$.snapshot.state') = 'merged'
        AND json_extract(pr.value, '$.snapshot.headBranch') IS NOT NULL
        AND json_extract(pr.value, '$.snapshot.baseBranch') IS NOT NULL
    `,
  });

  return BeadBranchesRepository.of({
    link: Effect.fn("BeadBranchesRepository.link")(
      function* (input) {
        yield* sql`
          INSERT INTO bead_branches (project_id, bead_id, branch, linked_at, linked_by_thread_id, tip_at_link)
          VALUES (
            ${input.projectId}, ${input.beadId}, ${input.branch}, ${input.linkedAt},
            ${input.linkedByThreadId}, ${input.tipAtLink}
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
    markMerged: Effect.fn("BeadBranchesRepository.markMerged")(
      function* (input) {
        yield* sql`
          UPDATE bead_branches SET merged_tip_sha = ${input.tipSha}
          WHERE project_id = ${input.projectId} AND bead_id = ${input.beadId} AND branch = ${input.branch}
        `;
      },
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "markBeadBranchMerged", cause }),
      ),
    ),
    mergedPullRequests: Effect.fn("BeadBranchesRepository.mergedPullRequests")(
      (projectId: ProjectId) =>
        listMergedPullRequests(projectId).pipe(
          Effect.mapError(toSqlOrDecodeError("listMergedPullRequests", "MergedPullRequestRow")),
        ),
    ),
  });
});

export const layer = Layer.effect(BeadBranchesRepository, make);
