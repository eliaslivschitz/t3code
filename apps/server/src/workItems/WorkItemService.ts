import {
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  IsoDateTime,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  ProjectId,
  ThreadId,
  WORK_ITEM_CLAIM_MAX_LENGTH,
  type WorkItemCreateInput,
  type WorkItemDeleteInput,
  type WorkItemDeleteResult,
  type WorkItemDetail,
  WorkItemError,
  type WorkItemFeedEvent,
  type WorkItemGetInput,
  type WorkItemGetResult,
  type WorkItemHome,
  WorkItemHomeError,
  WorkItemId,
  WorkItemIdConflictError,
  type WorkItemMutationResult,
  WorkItemNotFoundError,
  type WorkItemOrigin,
  WorkItemOperationError,
  WorkItemParentCycleError,
  type WorkItemRestoreInput,
  type WorkItemRestoreResult,
  WorkItemRevisionConflictError,
  type WorkItemStatus,
  type WorkItemSubscribeInput,
  type WorkItemSubscribeScope,
  type WorkItemSummary,
  type WorkItemUpdateInput,
  type WorkItemVerification,
  type WorkItemVerificationGap,
  type WorkItemVerificationVerdict,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import { makeTaskDecisionsEnabled } from "./taskDecisions.ts";
import { scratchFolderRoot } from "../project/scratchFolderRoot.ts";
import {
  buildCompletionRequest,
  buildDuplicateRequest,
  judgeCompletion,
  MAX_DUPLICATE_CANDIDATES,
  MAX_JUDGE_USER_MESSAGES,
  pickDuplicate,
  usableDuplicateCandidates,
} from "./workItemJudge.ts";
import {
  computeWorkItemScopeDelta,
  isClosedWorkItemStatus,
  planAppendedSortKeys,
  planHomeDepthFirstList,
  planSiblingSortKey,
  resolveDetachedThreadHome,
  resolveWorkItemCompletedAt,
  type WorkItemSiblingOrder,
} from "./workItemGraph.ts";

export interface WorkItemServiceCreateInput extends Omit<WorkItemCreateInput, "creationSource"> {
  readonly origin?: WorkItemOrigin | undefined;
  /** Thread acting on the task (MCP call from a thread); becomes `activeThreadId` when in_progress. */
  readonly actingThreadId?: ThreadId | undefined;
}

export interface WorkItemServiceUpdateInput extends WorkItemUpdateInput {
  /** Thread acting on the task (MCP call from a thread); becomes `activeThreadId` when set in_progress. */
  readonly actingThreadId?: ThreadId | undefined;
}

export interface WorkItemStartFromThreadInput {
  readonly ids: ReadonlyArray<WorkItemId>;
  readonly threadId: ThreadId;
}

export interface WorkItemSubmitCompletionInput {
  readonly id: WorkItemId;
  readonly claim: string;
  readonly threadId: ThreadId | null;
}

export interface WorkItemSubmitCompletionResult {
  readonly verdict: WorkItemVerificationVerdict;
  readonly gap: WorkItemVerificationGap | null;
  readonly item: WorkItemDetail;
}

export interface WorkItemCreateDedupedResult {
  readonly item: WorkItemDetail;
  /** True when an existing open task covered the same work and nothing was created. */
  readonly duplicate: boolean;
}

export interface WorkItemListInput {
  readonly scope?: WorkItemSubscribeScope | undefined;
  readonly home?: WorkItemHome | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly status?: WorkItemStatus | ReadonlyArray<WorkItemStatus> | undefined;
  readonly parentId?: WorkItemId | null | undefined;
  readonly limit?: number | undefined;
}

export interface WorkItemListSummary extends WorkItemSummary {
  /** 1-based position within this item's sibling list (parent's children, or top-level roots in its home). */
  readonly position: number;
  /** Human-readable name for `home`: "General", project title, or thread title. */
  readonly homeLabel: string;
}

export interface WorkItemListResult {
  readonly items: ReadonlyArray<WorkItemListSummary>;
  readonly totalCount: number;
  readonly truncated: boolean;
  /** `manual` for one parent's children or one home (depth-first); `recent` across multiple homes. */
  readonly order: "manual" | "recent";
}

const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 1_000;
/** Server-owned bounded Undo journal so `restore` cannot forge origin or timestamps from client input. */
const MAX_RECENT_DELETES = 256;
const MAX_RECENT_DELETE_BYTES = 2 * 1024 * 1024;
/** Bounded delta journal so brief reconnects can resume via `afterCursor` without re-sending snapshots. */
const MAX_RECENT_FEED_DELTAS = 256;
/** Chunk size for large rebalance broadcasts so frames stay small without dropping already-loaded items. */
const BROADCAST_UPSERT_CHUNK_SIZE = 100;
/** Soft per-snapshot row cap: in-scope ancestors of selected open children are pulled in so no child is orphaned. */
export const WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT = 1_000;
/** Per-snapshot JSON byte cap so large environments never send unbounded payloads on subscribe. */
export const WORK_ITEM_SUBSCRIBE_SNAPSHOT_MAX_BYTES = 128 * 1024;
const MAX_DETAIL_VERIFICATIONS = 20;
const OPEN_FOR_THREAD_LIMIT = 50;
const COMPLETION_JUDGE_TIMEOUT_MS = 15_000;
const DUPLICATE_JUDGE_TIMEOUT_MS = 10_000;

interface PendingWorkItemBatch {
  readonly seq: number;
  readonly changedIds: ReadonlyArray<WorkItemId>;
  readonly removedIds: ReadonlyArray<WorkItemId>;
}

interface WorkItemChangeBatch extends PendingWorkItemBatch {
  readonly fetchedChanged: ReadonlyMap<WorkItemId, WorkItemSummary>;
  readonly resyncRequired?: boolean;
}

interface WorkItemSnapshotDbRow extends WorkItemDbRow {
  readonly scope_total_count: number;
}

interface WorkItemListDbRow extends WorkItemDbRow {
  readonly sibling_position: number;
  readonly project_title: string | null;
  readonly thread_title: string | null;
}

interface WorkItemDbRow {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly status: string;
  readonly home_kind: string;
  readonly home_project_id: string | null;
  readonly home_thread_id: string | null;
  readonly parent_id: string | null;
  readonly sort_key: string;
  readonly origin_created_by: string;
  readonly origin_creation_source: string;
  readonly origin_thread_id: string | null;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
  readonly active_thread_id: string | null;
  readonly review_verdict: string | null;
  readonly review_gap: string | null;
  readonly review_at: string | null;
  readonly candidate_project_id: string | null;
  readonly candidate_project_workspace_root: string | null;
  readonly candidate_project_deleted_at: string | null;
  readonly children_total: number;
  readonly children_closed: number;
}

interface WorkItemVerificationDbRow {
  readonly id: string;
  readonly work_item_id: string;
  readonly verdict: string;
  readonly gap: string | null;
  readonly claim: string;
  readonly probability: number | null;
  readonly engine: string | null;
  readonly model: string | null;
  readonly thread_id: string | null;
  readonly created_at: string;
}

const isWorkItemDomainError = Schema.is(WorkItemError);

const mapOperationError =
  (operation: WorkItemOperationError["operation"], id?: WorkItemId) =>
  (cause: unknown): WorkItemError =>
    isWorkItemDomainError(cause)
      ? cause
      : new WorkItemOperationError({
          operation,
          ...(id === undefined ? {} : { id }),
          cause,
        });

function normalizePathKey(value: string, path: Path.Path, platform: NodeJS.Platform): string {
  const resolved = path.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function encodeHomeColumns(home: WorkItemHome): {
  readonly homeKind: WorkItemHome["_tag"];
  readonly homeProjectId: ProjectId | null;
  readonly homeThreadId: ThreadId | null;
} {
  switch (home._tag) {
    case "environment":
      return { homeKind: "environment", homeProjectId: null, homeThreadId: null };
    case "project":
      return { homeKind: "project", homeProjectId: home.projectId, homeThreadId: null };
    case "thread":
      return { homeKind: "thread", homeProjectId: null, homeThreadId: home.threadId };
  }
}

function homesEqual(left: WorkItemHome, right: WorkItemHome): boolean {
  if (left._tag !== right._tag) return false;
  switch (left._tag) {
    case "environment":
      return true;
    case "project":
      return right._tag === "project" && left.projectId === right.projectId;
    case "thread":
      return right._tag === "thread" && left.threadId === right.threadId;
  }
}

function decodeHomeRow(row: {
  readonly home_kind: string;
  readonly home_project_id: string | null;
  readonly home_thread_id: string | null;
}): WorkItemHome {
  if (row.home_kind === "project" && row.home_project_id !== null) {
    return { _tag: "project", projectId: ProjectId.make(row.home_project_id) };
  }
  if (row.home_kind === "thread" && row.home_thread_id !== null) {
    return { _tag: "thread", threadId: ThreadId.make(row.home_thread_id) };
  }
  return { _tag: "environment" };
}

export class WorkItemService extends Context.Service<
  WorkItemService,
  {
    readonly create: (
      input: WorkItemServiceCreateInput,
    ) => Effect.Effect<WorkItemMutationResult, WorkItemError>;
    readonly get: (input: WorkItemGetInput) => Effect.Effect<WorkItemGetResult, WorkItemError>;
    readonly list: (input?: WorkItemListInput) => Effect.Effect<WorkItemListResult, WorkItemError>;
    readonly update: (
      input: WorkItemServiceUpdateInput,
    ) => Effect.Effect<WorkItemMutationResult, WorkItemError>;
    /** todo → in_progress and claims each task for the thread; closed tasks and unknown ids are skipped. */
    readonly startFromThread: (
      input: WorkItemStartFromThreadInput,
    ) => Effect.Effect<void, WorkItemError>;
    /** Open tasks homed in or created from the thread, in_progress first (max 50). */
    readonly listOpenForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkItemError>;
    /** Agent completion claim judged by the clean-context Decision Engine; only `accepted` closes it. */
    readonly submitCompletion: (
      input: WorkItemSubmitCompletionInput,
    ) => Effect.Effect<WorkItemSubmitCompletionResult, WorkItemError>;
    /** Agent create that returns an existing open task instead when the judge calls it a duplicate. */
    readonly createDeduped: (
      input: WorkItemServiceCreateInput,
    ) => Effect.Effect<WorkItemCreateDedupedResult, WorkItemError>;
    readonly delete: (
      input: WorkItemDeleteInput,
    ) => Effect.Effect<WorkItemDeleteResult, WorkItemError>;
    readonly restore: (
      input: WorkItemRestoreInput,
    ) => Effect.Effect<WorkItemRestoreResult, WorkItemError>;
    readonly subscribe: (
      input: WorkItemSubscribeInput,
    ) => Stream.Stream<WorkItemFeedEvent, WorkItemError>;
    readonly detachThread: (threadId: ThreadId) => Effect.Effect<number, WorkItemError>;
    readonly detachProject: (projectId: ProjectId) => Effect.Effect<number, WorkItemError>;
    readonly touchThreads: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<void, WorkItemError>;
    readonly resolveHomeLabel: (home: WorkItemHome) => Effect.Effect<string, WorkItemError>;
  }
>()("t3/workItems/WorkItemService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  // Optional so hosts and tests without the judge still build; every judge path falls back safely.
  const decisionEngine = Option.getOrUndefined(
    yield* Effect.serviceOption(DecisionEngine.DecisionEngine),
  );
  const taskDecisionsEnabled = yield* makeTaskDecisionsEnabled;
  // Unbounded (never sliding) so scoped subscribers never drop a remove/upsert transition.
  const pendingBatches = yield* Queue.unbounded<PendingWorkItemBatch>();
  const changes = yield* PubSub.unbounded<WorkItemChangeBatch>();
  // Linearizes broadcaster fetches/publishes against new subscriber registration + snapshots so a
  // reconnecting client can never receive a batch fetched before its snapshot.
  const broadcastGate = Semaphore.makeUnsafe(1);
  // Serializes SQLite commits + feedCursor advances against subscribe snapshot/resume SQL reads.
  // Always acquired after broadcastGate when both are held.
  const writeGate = Semaphore.makeUnsafe(1);
  const feedEpoch = yield* random.uuidV4();
  let subscriberCount = 0;
  let feedCursor = 0;
  const formatFeedCursor = (seq: number) => `${feedEpoch}:${seq}`;
  const parseFeedCursor = (cursor: string | undefined): number | undefined => {
    if (cursor === undefined) return undefined;
    const prefix = `${feedEpoch}:`;
    if (!cursor.startsWith(prefix)) return undefined;
    const seq = Number(cursor.slice(prefix.length));
    return Number.isInteger(seq) && seq >= 0 ? seq : undefined;
  };
  const recentFeedDeltas: Array<PendingWorkItemBatch> = [];
  const recentDeletes = new Map<
    WorkItemId,
    { readonly items: ReadonlyArray<WorkItemDetail>; readonly bytes: number }
  >();
  let recentDeleteBytes = 0;

  const recordRecentDelete = (rootId: WorkItemId, items: ReadonlyArray<WorkItemDetail>) => {
    const existing = recentDeletes.get(rootId);
    if (existing !== undefined) {
      recentDeleteBytes -= existing.bytes;
      recentDeletes.delete(rootId);
    }
    const bytes = Buffer.byteLength(JSON.stringify(items), "utf8");
    if (bytes > MAX_RECENT_DELETE_BYTES) return;
    recentDeletes.set(rootId, { items, bytes });
    recentDeleteBytes += bytes;
    while (recentDeletes.size > MAX_RECENT_DELETES || recentDeleteBytes > MAX_RECENT_DELETE_BYTES) {
      const oldestKey = recentDeletes.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = recentDeletes.get(oldestKey);
      recentDeletes.delete(oldestKey);
      if (oldest !== undefined) recentDeleteBytes -= oldest.bytes;
    }
  };

  const recordFeedDelta = (
    changedIds: ReadonlyArray<WorkItemId>,
    removedIds: ReadonlyArray<WorkItemId>,
  ): PendingWorkItemBatch => {
    feedCursor += 1;
    const entry: PendingWorkItemBatch = { seq: feedCursor, changedIds, removedIds };
    recentFeedDeltas.push(entry);
    while (recentFeedDeltas.length > MAX_RECENT_FEED_DELTAS) {
      recentFeedDeltas.shift();
    }
    return entry;
  };

  const rawScratchRoot = scratchFolderRoot(config.baseDir, path);
  const rawScratchKey = normalizePathKey(rawScratchRoot, path, platform);

  const readScratchKeys = Effect.fnUntraced(function* () {
    const keys = new Set<string>([rawScratchKey]);
    const real = yield* fileSystem
      .realPath(rawScratchRoot)
      .pipe(Effect.orElseSucceed(() => rawScratchRoot));
    keys.add(normalizePathKey(real, path, platform));
    return keys;
  });

  const isScratchWorkspaceRoot = Effect.fnUntraced(function* (workspaceRoot: string) {
    const scratchKeys = yield* readScratchKeys();
    const candidateKey = normalizePathKey(workspaceRoot, path, platform);
    if (scratchKeys.has(candidateKey)) return true;
    const realCandidate = yield* fileSystem
      .realPath(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => workspaceRoot));
    return scratchKeys.has(normalizePathKey(realCandidate, path, platform));
  });

  const rowToSummary = (row: WorkItemDbRow, scratchKeys: ReadonlySet<string>): WorkItemSummary => {
    const resolvedProjectId =
      row.candidate_project_id !== null &&
      row.candidate_project_workspace_root !== null &&
      row.candidate_project_deleted_at === null &&
      !scratchKeys.has(normalizePathKey(row.candidate_project_workspace_root, path, platform))
        ? ProjectId.make(row.candidate_project_id)
        : null;
    return {
      id: WorkItemId.make(row.id),
      title: row.title,
      status: row.status as WorkItemStatus,
      home: decodeHomeRow(row),
      resolvedProjectId,
      parentId: row.parent_id === null ? null : WorkItemId.make(row.parent_id),
      sortKey: row.sort_key,
      origin: {
        createdBy: row.origin_created_by as OrchestrationV2Actor,
        creationSource: row.origin_creation_source as OrchestrationV2CreationSource,
        threadId: row.origin_thread_id === null ? null : ThreadId.make(row.origin_thread_id),
      },
      children: {
        total: row.children_total,
        closed: row.children_closed,
      },
      revision: row.revision,
      createdAt: IsoDateTime.make(row.created_at),
      updatedAt: IsoDateTime.make(row.updated_at),
      completedAt: row.completed_at === null ? null : IsoDateTime.make(row.completed_at),
      activeThreadId: row.active_thread_id === null ? null : ThreadId.make(row.active_thread_id),
      review:
        row.review_verdict === null || row.review_at === null
          ? null
          : {
              verdict: row.review_verdict as WorkItemVerificationVerdict,
              gap: row.review_gap as WorkItemVerificationGap | null,
              at: IsoDateTime.make(row.review_at),
            },
    };
  };

  const rowToDetail = (
    row: WorkItemDbRow,
    scratchKeys: ReadonlySet<string>,
    verifications: ReadonlyArray<WorkItemVerification> = [],
  ): WorkItemDetail => ({
    ...rowToSummary(row, scratchKeys),
    notes: row.notes,
    verifications,
  });

  const queryVerifications = Effect.fnUntraced(function* (ids: ReadonlyArray<WorkItemId>) {
    const byItem = new Map<WorkItemId, Array<WorkItemVerification>>();
    if (ids.length === 0) return byItem;
    const rows = yield* sql<WorkItemVerificationDbRow>`
      SELECT id, work_item_id, verdict, gap, claim, probability, engine, model, thread_id, created_at
      FROM (
        SELECT
          v.*,
          ROW_NUMBER() OVER (
            PARTITION BY v.work_item_id ORDER BY v.created_at DESC, v.rowid DESC
          ) AS rank
        FROM work_item_verifications v
        WHERE v.work_item_id IN ${sql.in(ids)}
      )
      WHERE rank <= ${MAX_DETAIL_VERIFICATIONS}
      ORDER BY work_item_id, rank
    `;
    for (const row of rows) {
      const itemId = WorkItemId.make(row.work_item_id);
      const list = byItem.get(itemId) ?? [];
      list.push({
        id: row.id,
        verdict: row.verdict as WorkItemVerificationVerdict,
        gap: row.gap as WorkItemVerificationGap | null,
        claim: row.claim,
        probability: row.probability,
        engine: row.engine,
        model: row.model,
        threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
        createdAt: IsoDateTime.make(row.created_at),
      });
      byItem.set(itemId, list);
    }
    return byItem;
  });

  const insertVerificationInTx = (workItemId: WorkItemId, verification: WorkItemVerification) =>
    sql`
      INSERT OR IGNORE INTO work_item_verifications (
        id, work_item_id, verdict, gap, claim, probability, engine, model, thread_id, created_at
      )
      VALUES (
        ${verification.id},
        ${workItemId},
        ${verification.verdict},
        ${verification.gap},
        ${verification.claim},
        ${verification.probability},
        ${verification.engine},
        ${verification.model},
        ${verification.threadId},
        ${verification.createdAt}
      )
    `;

  // Any judge failure (not configured, timeout, bad answer) yields undefined; callers fall back.
  const decideSafely = (request: DecisionEngineDecideInput, timeoutMs: number, purpose: string) =>
    decisionEngine === undefined
      ? Effect.undefined
      : Effect.flatMap(taskDecisionsEnabled, (enabled) =>
          enabled ? decideWith(decisionEngine, request, timeoutMs, purpose) : Effect.undefined,
        );
  const decideWith = (
    engine: DecisionEngine.DecisionEngineShape,
    request: DecisionEngineDecideInput,
    timeoutMs: number,
    purpose: string,
  ) =>
    engine.decide(request).pipe(
      Effect.timeout(Duration.millis(timeoutMs)),
      Effect.map((decision): DecisionEngineDecideResult | undefined => decision),
      Effect.catch((error) =>
        Effect.logWarning("Work item judge unavailable", {
          purpose,
          error: error._tag,
          ...("reason" in error && error.reason !== undefined ? { reason: error.reason } : {}),
        }).pipe(Effect.as(undefined)),
      ),
      Effect.catchDefect((defect) =>
        Effect.logWarning("Work item judge failed", { purpose, defect }).pipe(Effect.as(undefined)),
      ),
    );

  const resolveListHomeLabel = (
    summary: Pick<WorkItemSummary, "home">,
    row: Pick<WorkItemListDbRow, "project_title" | "thread_title">,
  ): string =>
    summary.home._tag === "environment"
      ? "General"
      : summary.home._tag === "project"
        ? row.project_title?.trim() || summary.home.projectId
        : row.thread_title?.trim() || summary.home.threadId;

  const selectColumnsSql = sql`
    w.id,
    w.title,
    w.notes,
    w.status,
    w.home_kind,
    w.home_project_id,
    w.home_thread_id,
    w.parent_id,
    w.sort_key,
    w.origin_created_by,
    w.origin_creation_source,
    w.origin_thread_id,
    w.revision,
    w.created_at,
    w.updated_at,
    w.completed_at,
    w.active_thread_id,
    w.review_verdict,
    w.review_gap,
    w.review_at,
    COALESCE(w.home_project_id, t.project_id) AS candidate_project_id,
    p.workspace_root AS candidate_project_workspace_root,
    p.deleted_at AS candidate_project_deleted_at
  `;

  // Called inside write transactions or on single-item reads; uses parent_sort_idx directly.
  const queryDetailById = Effect.fnUntraced(function* (id: WorkItemId) {
    const rows = yield* sql<WorkItemDbRow>`
      SELECT
        ${selectColumnsSql},
        (SELECT COUNT(*) FROM work_items c WHERE c.parent_id = w.id) AS children_total,
        (
          SELECT COUNT(*) FROM work_items c
          WHERE c.parent_id = w.id AND c.status IN ('done', 'canceled')
        ) AS children_closed
      FROM work_items w
      LEFT JOIN orchestration_v2_projection_threads t
        ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
      LEFT JOIN projection_projects p
        ON p.project_id = COALESCE(w.home_project_id, t.project_id)
      WHERE w.id = ${id}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) return undefined;
    const scratchKeys = yield* readScratchKeys();
    const verifications = yield* queryVerifications([id]);
    return rowToDetail(row, scratchKeys, verifications.get(id));
  });

  const fetchSummaryRowsByIds = Effect.fnUntraced(function* (ids: ReadonlyArray<WorkItemId>) {
    if (ids.length === 0) return [] as ReadonlyArray<WorkItemDbRow>;
    return yield* sql<WorkItemDbRow>`
      WITH child_counts AS (
        SELECT
          parent_id,
          COUNT(*) AS total,
          SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
        FROM work_items
        WHERE parent_id IN ${sql.in(ids)}
        GROUP BY parent_id
      )
      SELECT
        ${selectColumnsSql},
        COALESCE(cc.total, 0) AS children_total,
        COALESCE(cc.closed, 0) AS children_closed
      FROM work_items w
      LEFT JOIN orchestration_v2_projection_threads t
        ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
      LEFT JOIN projection_projects p
        ON p.project_id = COALESCE(w.home_project_id, t.project_id)
      LEFT JOIN child_counts cc
        ON cc.parent_id = w.id
      WHERE w.id IN ${sql.in(ids)}
      ORDER BY w.sort_key ASC, w.id ASC
    `.pipe(NodeSqliteClient.readOnly);
  });

  const fetchSummariesByIds = Effect.fnUntraced(function* (ids: ReadonlyArray<WorkItemId>) {
    if (ids.length === 0) return new Map<WorkItemId, WorkItemSummary>();
    const rows = yield* fetchSummaryRowsByIds(ids);
    const scratchKeys = yield* readScratchKeys();
    const map = new Map<WorkItemId, WorkItemSummary>();
    for (const row of rows) {
      const summary = rowToSummary(row, scratchKeys);
      map.set(summary.id, summary);
    }
    return map;
  });

  // Prioritizes most-recently-updated open items under the snapshot cap and pulls in in-scope ancestors so children are never orphaned.
  const queryScopedSnapshotRows = Effect.fnUntraced(function* (
    scope: WorkItemSubscribeScope,
    limit: number,
  ) {
    return yield* (
      scope._tag === "all"
        ? sql<WorkItemSnapshotDbRow>`
            WITH base_selected AS (
              SELECT id
              FROM work_items
              ORDER BY
                CASE WHEN status IN ('todo', 'in_progress') THEN 0 ELSE 1 END ASC,
                updated_at DESC,
                updated_seq DESC,
                id DESC
              LIMIT ${limit}
            ),
            selected_ids(id) AS (
              SELECT id FROM base_selected
              UNION
              SELECT w.parent_id
              FROM work_items w
              INNER JOIN selected_ids s ON w.id = s.id
              WHERE w.parent_id IS NOT NULL
            ),
            child_counts AS (
              SELECT
                parent_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
              FROM work_items
              WHERE parent_id IN (SELECT id FROM selected_ids)
              GROUP BY parent_id
            )
            SELECT
              ${selectColumnsSql},
              COALESCE(cc.total, 0) AS children_total,
              COALESCE(cc.closed, 0) AS children_closed,
              (SELECT COUNT(*) FROM work_items) AS scope_total_count
            FROM work_items w
            INNER JOIN selected_ids s
              ON s.id = w.id
            LEFT JOIN orchestration_v2_projection_threads t
              ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
            LEFT JOIN projection_projects p
              ON p.project_id = COALESCE(w.home_project_id, t.project_id)
            LEFT JOIN child_counts cc
              ON cc.parent_id = w.id
            ORDER BY w.sort_key ASC, w.id ASC
          `
        : sql<WorkItemSnapshotDbRow>`
            WITH all_scoped AS (
              SELECT id
              FROM work_items
              WHERE home_thread_id = ${scope.threadId}
                 OR origin_thread_id = ${scope.threadId}
            ),
            base_selected AS (
              SELECT w.id
              FROM work_items w
              INNER JOIN all_scoped a ON a.id = w.id
              ORDER BY
                CASE WHEN w.status IN ('todo', 'in_progress') THEN 0 ELSE 1 END ASC,
                w.updated_at DESC,
                w.updated_seq DESC,
                w.id DESC
              LIMIT ${limit}
            ),
            scoped_ids(id) AS (
              SELECT id FROM base_selected
              UNION
              SELECT w.parent_id
              FROM work_items w
              INNER JOIN scoped_ids s ON w.id = s.id
              WHERE w.parent_id IS NOT NULL
                AND w.parent_id IN (SELECT id FROM all_scoped)
            ),
            child_counts AS (
              SELECT
                parent_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
              FROM work_items
              WHERE parent_id IN (SELECT id FROM scoped_ids)
              GROUP BY parent_id
            )
            SELECT
              ${selectColumnsSql},
              COALESCE(cc.total, 0) AS children_total,
              COALESCE(cc.closed, 0) AS children_closed,
              (SELECT COUNT(*) FROM all_scoped) AS scope_total_count
            FROM work_items w
            INNER JOIN scoped_ids s
              ON s.id = w.id
            LEFT JOIN orchestration_v2_projection_threads t
              ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
            LEFT JOIN projection_projects p
              ON p.project_id = COALESCE(w.home_project_id, t.project_id)
            LEFT JOIN child_counts cc
              ON cc.parent_id = w.id
            ORDER BY w.sort_key ASC, w.id ASC
          `
    ).pipe(NodeSqliteClient.readOnly);
  });

  const queryScopedSnapshotWithCursor = Effect.fnUntraced(function* (
    scope: WorkItemSubscribeScope,
    limit: number,
  ) {
    const { rows, seq } = yield* writeGate.withPermit(
      queryScopedSnapshotRows(scope, limit).pipe(Effect.map((rows) => ({ rows, seq: feedCursor }))),
    );
    const scratchKeys = yield* readScratchKeys();
    const allItems = rows.map((row) => rowToSummary(row, scratchKeys));
    const totalCount = Number(rows[0]?.scope_total_count ?? 0);
    const items = applySnapshotByteBudget(allItems, WORK_ITEM_SUBSCRIBE_SNAPSHOT_MAX_BYTES);
    return {
      items,
      totalCount,
      truncated: items.length < totalCount,
      seq,
    };
  });

  const applySnapshotByteBudget = (
    candidates: ReadonlyArray<WorkItemSummary>,
    maxBytes: number,
  ): ReadonlyArray<WorkItemSummary> => {
    if (candidates.length === 0) return candidates;
    if (Buffer.byteLength(JSON.stringify(candidates), "utf8") <= maxBytes) return candidates;
    const byId = new Map<WorkItemId, WorkItemSummary>();
    const sizeById = new Map<WorkItemId, number>();
    for (const item of candidates) {
      byId.set(item.id, item);
      sizeById.set(item.id, Buffer.byteLength(JSON.stringify(item), "utf8") + 1);
    }
    const prioritized = [...candidates].sort((left, right) => {
      const leftClosed = isClosedWorkItemStatus(left.status) ? 1 : 0;
      const rightClosed = isClosedWorkItemStatus(right.status) ? 1 : 0;
      if (leftClosed !== rightClosed) return leftClosed - rightClosed;
      if (left.updatedAt > right.updatedAt) return -1;
      if (left.updatedAt < right.updatedAt) return 1;
      if (left.id > right.id) return -1;
      if (left.id < right.id) return 1;
      return 0;
    });
    const selected = new Map<WorkItemId, WorkItemSummary>();
    let usedBytes = 2;
    for (const item of prioritized) {
      if (selected.has(item.id)) continue;
      // Pull missing in-scope ancestors together so no included child is orphaned by the byte cap.
      const chain: Array<WorkItemSummary> = [];
      let chainBytes = 0;
      let cursor: WorkItemSummary | undefined = item;
      const seen = new Set<WorkItemId>();
      while (cursor !== undefined && !selected.has(cursor.id) && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        chain.push(cursor);
        chainBytes += sizeById.get(cursor.id) ?? 0;
        cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
      }
      if (selected.size > 0 && usedBytes + chainBytes > maxBytes) continue;
      for (const node of chain) selected.set(node.id, node);
      usedBytes += chainBytes;
    }
    return [...selected.values()].sort((left, right) =>
      left.sortKey < right.sortKey
        ? -1
        : left.sortKey > right.sortKey
          ? 1
          : left.id < right.id
            ? -1
            : left.id > right.id
              ? 1
              : 0,
    );
  };

  const validateHomeInTx = Effect.fnUntraced(function* (home: WorkItemHome) {
    if (home._tag === "environment") return;
    if (home._tag === "project") {
      const rows = yield* sql<{ readonly workspace_root: string }>`
        SELECT workspace_root
        FROM projection_projects
        WHERE project_id = ${home.projectId}
          AND deleted_at IS NULL
        LIMIT 1
      `;
      const project = rows[0];
      if (project === undefined) {
        return yield* new WorkItemHomeError({
          reason: "project_not_found",
          projectId: home.projectId,
        });
      }
      if (yield* isScratchWorkspaceRoot(project.workspace_root)) {
        return yield* new WorkItemHomeError({
          reason: "scratch_project_not_allowed",
          projectId: home.projectId,
        });
      }
      return;
    }
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${home.threadId}
        AND deleted_at IS NULL
      LIMIT 1
    `;
    if (rows.length === 0) {
      return yield* new WorkItemHomeError({
        reason: "thread_not_found",
        threadId: home.threadId,
      });
    }
  });

  const readSiblingsInTx = Effect.fnUntraced(function* (
    parentId: WorkItemId | null,
    home: WorkItemHome,
  ) {
    const rows =
      parentId !== null
        ? yield* sql<{ readonly id: string; readonly sort_key: string }>`
            SELECT id, sort_key
            FROM work_items
            WHERE parent_id = ${parentId}
            ORDER BY sort_key ASC, id ASC
          `
        : home._tag === "environment"
          ? yield* sql<{ readonly id: string; readonly sort_key: string }>`
              SELECT id, sort_key
              FROM work_items
              WHERE parent_id IS NULL AND home_kind = 'environment'
              ORDER BY sort_key ASC, id ASC
            `
          : home._tag === "project"
            ? yield* sql<{ readonly id: string; readonly sort_key: string }>`
                SELECT id, sort_key
                FROM work_items
                WHERE parent_id IS NULL
                  AND home_kind = 'project'
                  AND home_project_id = ${home.projectId}
                ORDER BY sort_key ASC, id ASC
              `
            : yield* sql<{ readonly id: string; readonly sort_key: string }>`
                SELECT id, sort_key
                FROM work_items
                WHERE parent_id IS NULL
                  AND home_kind = 'thread'
                  AND home_thread_id = ${home.threadId}
                ORDER BY sort_key ASC, id ASC
              `;
    return rows.map((row): WorkItemSiblingOrder => ({
      id: WorkItemId.make(row.id),
      sortKey: row.sort_key,
    }));
  });

  const applyRebalancedSiblingsInTx = Effect.fnUntraced(function* (
    rebalanced: ReadonlyArray<WorkItemSiblingOrder>,
  ) {
    for (const sibling of rebalanced) {
      yield* sql`
        UPDATE work_items
        SET sort_key = ${sibling.sortKey}
        WHERE id = ${sibling.id}
      `;
    }
  });

  // Moves items into `targetHome`, appending moved roots strictly after the target home's existing
  // root sort keys so lists never interleave or accumulate duplicate sibling sort keys.
  const rehomeItemsInTx = Effect.fnUntraced(function* (input: {
    readonly items: ReadonlyArray<{
      readonly id: WorkItemId;
      readonly parentId: WorkItemId | null;
    }>;
    readonly targetHome: WorkItemHome;
    readonly nowIso: string;
  }) {
    if (input.items.length === 0) {
      return [] as ReadonlyArray<WorkItemId>;
    }
    const homeColumns = encodeHomeColumns(input.targetHome);
    const movedRootIds: Array<WorkItemId> = [];
    const movedChildIds: Array<WorkItemId> = [];
    for (const item of input.items) {
      if (item.parentId === null) {
        movedRootIds.push(item.id);
      } else {
        movedChildIds.push(item.id);
      }
    }

    if (movedChildIds.length > 0) {
      const seq = nextWriteSeq();
      yield* sql`
        UPDATE work_items
        SET
          home_kind = ${homeColumns.homeKind},
          home_project_id = ${homeColumns.homeProjectId},
          home_thread_id = ${homeColumns.homeThreadId},
          revision = revision + 1,
          updated_at = ${input.nowIso},
          updated_seq = ${seq}
        WHERE id IN ${sql.in(movedChildIds)}
      `;
    }

    let rebalanced: ReadonlyArray<WorkItemSiblingOrder> = [];
    if (movedRootIds.length > 0) {
      const movedRootSet = new Set<WorkItemId>(movedRootIds);
      const existingTargetRoots = (yield* readSiblingsInTx(null, input.targetHome)).filter(
        (sibling) => !movedRootSet.has(sibling.id),
      );
      const planned = planAppendedSortKeys({
        existing: existingTargetRoots,
        movedIds: movedRootIds,
      });
      rebalanced = planned.rebalanced;
      yield* applyRebalancedSiblingsInTx(rebalanced);
      for (const assigned of planned.assigned) {
        const seq = nextWriteSeq();
        yield* sql`
          UPDATE work_items
          SET
            home_kind = ${homeColumns.homeKind},
            home_project_id = ${homeColumns.homeProjectId},
            home_thread_id = ${homeColumns.homeThreadId},
            sort_key = ${assigned.sortKey},
            revision = revision + 1,
            updated_at = ${input.nowIso},
            updated_seq = ${seq}
          WHERE id = ${assigned.id}
        `;
      }
    }

    return [...movedChildIds, ...movedRootIds, ...rebalanced.map((sibling) => sibling.id)];
  });

  // Monotonic per-DB write counter breaks same-millisecond timestamp ties deterministically.
  const maxSeqRows = yield* sql<{ readonly max_seq: number | null }>`
    SELECT MAX(updated_seq) AS max_seq FROM work_items
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(mapOperationError("detach-project")));
  let writeSeq = Number(maxSeqRows[0]?.max_seq ?? 0);
  const nextWriteSeq = () => {
    writeSeq += 1;
    return writeSeq;
  };

  // Crash-recovery sweep: if the server crashed between committing a project delete and
  // running inline detachProject, promote remaining project-homed items cleanly into environment.
  const bootNowIso = DateTime.formatIso(yield* DateTime.now);
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const orphaned = yield* sql<{ readonly id: string; readonly parent_id: string | null }>`
          SELECT id, parent_id
          FROM work_items
          WHERE home_kind = 'project'
            AND home_project_id IN (
              SELECT project_id FROM projection_projects WHERE deleted_at IS NOT NULL
            )
          ORDER BY sort_key ASC, id ASC
        `;
        yield* rehomeItemsInTx({
          items: orphaned.map((row) => ({
            id: WorkItemId.make(row.id),
            parentId: row.parent_id === null ? null : WorkItemId.make(row.parent_id),
          })),
          targetHome: { _tag: "environment" },
          nowIso: bootNowIso,
        });
      }),
    )
    .pipe(Effect.mapError(mapOperationError("detach-project")));

  // Single scoped broadcaster serializes post-commit fetches so subscribers never see out-of-order
  // revisions and writer RPCs cannot be interrupted or failed after SQLite commits.
  yield* Effect.forever(
    Queue.take(pendingBatches).pipe(
      Effect.flatMap((batch) =>
        broadcastGate.withPermit(
          Effect.suspend(() => {
            if (subscriberCount === 0) return Effect.void;
            if (batch.changedIds.length === 0) {
              return PubSub.publish(changes, {
                seq: batch.seq,
                changedIds: [],
                removedIds: batch.removedIds,
                fetchedChanged: new Map(),
              }).pipe(Effect.asVoid);
            }
            const chunks: Array<ReadonlyArray<WorkItemId>> = [];
            for (
              let offset = 0;
              offset < batch.changedIds.length;
              offset += BROADCAST_UPSERT_CHUNK_SIZE
            ) {
              chunks.push(batch.changedIds.slice(offset, offset + BROADCAST_UPSERT_CHUNK_SIZE));
            }
            return Effect.forEach(
              chunks,
              (chunkIds, index) =>
                fetchSummariesByIds(chunkIds).pipe(
                  Effect.flatMap((fetchedChanged) =>
                    PubSub.publish(changes, {
                      seq: batch.seq,
                      changedIds: chunkIds,
                      removedIds: index === 0 ? batch.removedIds : [],
                      fetchedChanged,
                    }),
                  ),
                ),
              { discard: true },
            ).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Failed to broadcast work item change batch", {
                  changedCount: batch.changedIds.length,
                  removedCount: batch.removedIds.length,
                  error,
                }).pipe(
                  Effect.andThen(
                    PubSub.publish(changes, {
                      seq: batch.seq,
                      changedIds: [],
                      removedIds: batch.removedIds,
                      fetchedChanged: new Map(),
                      resyncRequired: true,
                    }),
                  ),
                ),
              ),
              Effect.catchDefect((defect) =>
                Effect.logWarning("Unexpected defect broadcasting work item change batch", {
                  changedCount: batch.changedIds.length,
                  removedCount: batch.removedIds.length,
                  defect,
                }).pipe(
                  Effect.andThen(
                    PubSub.publish(changes, {
                      seq: batch.seq,
                      changedIds: [],
                      removedIds: batch.removedIds,
                      fetchedChanged: new Map(),
                      resyncRequired: true,
                    }),
                  ),
                ),
              ),
            );
          }),
        ),
      ),
    ),
  ).pipe(Effect.forkScoped);

  const enqueueBatch = Effect.fnUntraced(function* (batch: {
    readonly changedIds: ReadonlyArray<WorkItemId>;
    readonly removedIds: ReadonlyArray<WorkItemId>;
  }) {
    const changedIds = [...new Set(batch.changedIds)];
    const removedIds = [...new Set(batch.removedIds)];
    if (changedIds.length === 0 && removedIds.length === 0) return;
    const recorded = recordFeedDelta(changedIds, removedIds);
    if (subscriberCount === 0) return;
    yield* Queue.offer(pendingBatches, recorded);
  });

  const commitAndPublish = <A, E, R>(
    tx: Effect.Effect<
      {
        readonly result: A;
        readonly changedIds: ReadonlyArray<WorkItemId>;
        readonly removedIds: ReadonlyArray<WorkItemId>;
      },
      E,
      R
    >,
  ) =>
    writeGate.withPermit(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const outcome = yield* restore(sql.withTransaction(tx));
          yield* enqueueBatch({
            changedIds: outcome.changedIds,
            removedIds: outcome.removedIds,
          });
          return outcome.result;
        }),
      ),
    );

  const create: WorkItemService["Service"]["create"] = Effect.fn("WorkItemService.create")(
    function* (input) {
      const generatedId = input.id ?? WorkItemId.make(yield* random.uuidV4());
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const item = yield* commitAndPublish(
        Effect.gen(function* () {
          if (input.id !== undefined) {
            const existing = yield* queryDetailById(input.id);
            if (existing !== undefined) {
              const expectedParentId = input.parentId ?? null;
              let expectedHome: WorkItemHome | undefined = input.home;
              if (expectedHome === undefined) {
                if (expectedParentId !== null) {
                  const parentRows = yield* sql<{
                    readonly home_kind: string;
                    readonly home_project_id: string | null;
                    readonly home_thread_id: string | null;
                  }>`
                    SELECT home_kind, home_project_id, home_thread_id
                    FROM work_items
                    WHERE id = ${expectedParentId}
                    LIMIT 1
                  `;
                  expectedHome =
                    parentRows[0] === undefined ? existing.home : decodeHomeRow(parentRows[0]);
                } else {
                  expectedHome = { _tag: "environment" };
                }
              }
              const matchesRetry =
                existing.title === input.title &&
                existing.notes === (input.notes ?? "") &&
                existing.status === (input.status ?? "todo") &&
                existing.parentId === expectedParentId &&
                homesEqual(existing.home, expectedHome);
              if (!matchesRetry) {
                return yield* new WorkItemIdConflictError({ id: input.id });
              }
              return {
                result: existing,
                changedIds: [] as ReadonlyArray<WorkItemId>,
                removedIds: [] as ReadonlyArray<WorkItemId>,
              };
            }
          }

          const parentId = input.parentId ?? null;
          let inheritedHome: WorkItemHome | undefined;
          if (parentId !== null) {
            const parentRows = yield* sql<{
              readonly home_kind: string;
              readonly home_project_id: string | null;
              readonly home_thread_id: string | null;
            }>`
              SELECT home_kind, home_project_id, home_thread_id
              FROM work_items
              WHERE id = ${parentId}
              LIMIT 1
            `;
            const parentRow = parentRows[0];
            if (parentRow === undefined) {
              return yield* new WorkItemNotFoundError({ id: parentId });
            }
            inheritedHome = decodeHomeRow(parentRow);
          }

          const home: WorkItemHome = input.home ?? inheritedHome ?? { _tag: "environment" };
          yield* validateHomeInTx(home);

          const siblings = yield* readSiblingsInTx(parentId, home);
          const planned = planSiblingSortKey({
            siblings,
            placement: input.placement ?? { _tag: "end" },
          });
          yield* applyRebalancedSiblingsInTx(planned.rebalanced);

          const status: WorkItemStatus = input.status ?? "todo";
          const completedAt = resolveWorkItemCompletedAt({
            previousStatus: null,
            nextStatus: status,
            previousCompletedAt: null,
            nowIso,
          });
          const origin = input.origin ?? {
            createdBy: "user" as const,
            creationSource: "web" as const,
            threadId: null,
          };
          const homeColumns = encodeHomeColumns(home);

          const writeSeqValue = nextWriteSeq();
          yield* sql`
            INSERT INTO work_items (
              id,
              title,
              notes,
              status,
              home_kind,
              home_project_id,
              home_thread_id,
              parent_id,
              sort_key,
              origin_created_by,
              origin_creation_source,
              origin_thread_id,
              revision,
              created_at,
              updated_at,
              updated_seq,
              completed_at,
              active_thread_id
            )
            VALUES (
              ${generatedId},
              ${input.title},
              ${input.notes ?? ""},
              ${status},
              ${homeColumns.homeKind},
              ${homeColumns.homeProjectId},
              ${homeColumns.homeThreadId},
              ${parentId},
              ${planned.sortKey},
              ${origin.createdBy},
              ${origin.creationSource},
              ${origin.threadId},
              1,
              ${nowIso},
              ${nowIso},
              ${writeSeqValue},
              ${completedAt},
              ${status === "in_progress" ? (input.actingThreadId ?? null) : null}
            )
          `;

          const created = yield* queryDetailById(generatedId);
          if (created === undefined) {
            return yield* new WorkItemNotFoundError({ id: generatedId });
          }
          const changedIds: Array<WorkItemId> = [
            generatedId,
            ...(parentId === null ? [] : [parentId]),
            ...planned.rebalanced.map((sibling) => sibling.id),
          ];
          return {
            result: created,
            changedIds,
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
      return { item };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("create", input.id))),
  );

  const get: WorkItemService["Service"]["get"] = Effect.fn("WorkItemService.get")(
    function* (input) {
      const item = yield* queryDetailById(input.id).pipe(NodeSqliteClient.readOnly);
      if (item === undefined) {
        return yield* new WorkItemNotFoundError({ id: input.id });
      }
      return { item };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("get", input.id))),
  );

  const list: WorkItemService["Service"]["list"] = Effect.fn("WorkItemService.list")(
    function* (input) {
      const scope = input?.scope ?? { _tag: "all" as const };
      const limit = Math.max(1, Math.min(input?.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT));
      const statuses =
        input?.status === undefined
          ? undefined
          : Array.isArray(input.status)
            ? [...new Set(input.status)]
            : [input.status];
      const depthFirstHomeList = input?.home !== undefined && input?.parentId === undefined;
      const singleSiblingList = input?.parentId != null || input?.home !== undefined;
      const order: WorkItemListResult["order"] = singleSiblingList ? "manual" : "recent";
      if (statuses !== undefined && statuses.length === 0) {
        return { items: [], totalCount: 0, truncated: false, order };
      }

      const scratchKeys = yield* readScratchKeys();
      if (input?.projectId !== undefined) {
        const projectRows = yield* sql<{ readonly workspace_root: string }>`
          SELECT workspace_root
          FROM projection_projects
          WHERE project_id = ${input.projectId}
            AND deleted_at IS NULL
          LIMIT 1
        `.pipe(NodeSqliteClient.readOnly);
        const projectRow = projectRows[0];
        if (
          projectRow === undefined ||
          scratchKeys.has(normalizePathKey(projectRow.workspace_root, path, platform)) ||
          (yield* isScratchWorkspaceRoot(projectRow.workspace_root))
        ) {
          return { items: [], totalCount: 0, truncated: false, order };
        }
      }

      const homeFilterColumns =
        input?.home === undefined ? undefined : encodeHomeColumns(input.home);
      const conditions = [
        ...(scope._tag === "thread"
          ? [sql`(w.home_thread_id = ${scope.threadId} OR w.origin_thread_id = ${scope.threadId})`]
          : []),
        ...(homeFilterColumns !== undefined
          ? [
              sql`(w.home_kind = ${homeFilterColumns.homeKind} AND w.home_project_id IS ${homeFilterColumns.homeProjectId} AND w.home_thread_id IS ${homeFilterColumns.homeThreadId})`,
            ]
          : []),
        ...(input?.projectId !== undefined
          ? [
              sql`((w.home_kind = 'project' AND w.home_project_id = ${input.projectId}) OR w.home_thread_id IN (SELECT thread_id FROM orchestration_v2_projection_threads WHERE project_id = ${input.projectId}))`,
            ]
          : []),
        ...(statuses !== undefined ? [sql`w.status IN ${sql.in(statuses)}`] : []),
        ...(input?.parentId === null
          ? [sql`w.parent_id IS NULL`]
          : input?.parentId !== undefined
            ? [sql`w.parent_id = ${input.parentId}`]
            : []),
      ];
      const whereClause = conditions.length === 0 ? sql`1 = 1` : sql.and(conditions);
      // Single-list queries (children of one parent, or items in one home) follow user sort_key order;
      // cross-list queries rank open most-recently-updated items first so newly created tasks surface.
      const orderClause = singleSiblingList
        ? sql`w.sort_key ASC, w.id ASC`
        : statuses !== undefined && statuses.length === 1
          ? sql`w.updated_at DESC, w.updated_seq DESC, w.id DESC`
          : sql`CASE WHEN w.status IN ('todo', 'in_progress') THEN 0 ELSE 1 END ASC, w.updated_at DESC, w.updated_seq DESC, w.id DESC`;

      const siblingPositionSql = sql`
        CASE
          WHEN w.parent_id IS NOT NULL THEN (
            SELECT COUNT(*) + 1
            FROM work_items p2
            WHERE p2.parent_id = w.parent_id
              AND (p2.sort_key < w.sort_key OR (p2.sort_key = w.sort_key AND p2.id < w.id))
          )
          ELSE (
            SELECT COUNT(*) + 1
            FROM work_items p2
            WHERE p2.parent_id IS NULL
              AND p2.home_kind = w.home_kind
              AND p2.home_project_id IS w.home_project_id
              AND p2.home_thread_id IS w.home_thread_id
              AND (p2.sort_key < w.sort_key OR (p2.sort_key = w.sort_key AND p2.id < w.id))
          )
        END AS sibling_position
      `;

      if (depthFirstHomeList && homeFilterColumns !== undefined) {
        // Check cheap projectId/home compatibility before scanning this home's narrow skeleton.
        if (input?.projectId !== undefined) {
          if (input.home?._tag === "environment") {
            return { items: [], totalCount: 0, truncated: false, order };
          }
          if (input.home?._tag === "project" && input.home.projectId !== input.projectId) {
            return { items: [], totalCount: 0, truncated: false, order };
          }
          if (input.home?._tag === "thread") {
            const threadMatches = yield* sql<{ readonly ok: number }>`
              SELECT 1 AS ok
              FROM orchestration_v2_projection_threads
              WHERE thread_id = ${input.home.threadId}
                AND project_id = ${input.projectId}
              LIMIT 1
            `.pipe(NodeSqliteClient.readOnly);
            if (threadMatches.length === 0) {
              return { items: [], totalCount: 0, truncated: false, order };
            }
          }
        }

        // O(N) single indexed scan of narrow skeleton columns, then linear DFS in TypeScript so
        // 10,000-task homes stay in the low milliseconds instead of quadratic unindexed CTE joins.
        const skeletonRows = yield* sql<{
          readonly id: string;
          readonly parent_id: string | null;
          readonly sort_key: string;
          readonly status: string;
          readonly origin_thread_id: string | null;
        }>`
          SELECT id, parent_id, sort_key, status, origin_thread_id
          FROM work_items
          WHERE home_kind = ${homeFilterColumns.homeKind}
            AND home_project_id IS ${homeFilterColumns.homeProjectId}
            AND home_thread_id IS ${homeFilterColumns.homeThreadId}
        `.pipe(NodeSqliteClient.readOnly);

        if (skeletonRows.length === 0) {
          return { items: [], totalCount: 0, truncated: false, order };
        }

        const statusSet = statuses === undefined ? undefined : new Set<string>(statuses);
        const { selectedIds, totalCount, positionInHomeById, inHome } = planHomeDepthFirstList({
          rows: skeletonRows,
          limit,
          matches: (row) => {
            if (statusSet !== undefined && !statusSet.has(row.status)) return false;
            if (
              scope._tag === "thread" &&
              !(
                (input.home?._tag === "thread" && input.home.threadId === scope.threadId) ||
                row.origin_thread_id === scope.threadId
              )
            ) {
              return false;
            }
            return true;
          },
        });

        if (selectedIds.length === 0) {
          return { items: [], totalCount, truncated: false, order };
        }

        const hydratedRows = yield* sql<WorkItemListDbRow>`
          WITH child_counts AS (
            SELECT
              parent_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
            FROM work_items
            WHERE parent_id IN ${sql.in(selectedIds)}
            GROUP BY parent_id
          )
          SELECT
            ${selectColumnsSql},
            COALESCE(cc.total, 0) AS children_total,
            COALESCE(cc.closed, 0) AS children_closed,
            CASE
              WHEN w.parent_id IS NOT NULL THEN (
                SELECT COUNT(*) + 1
                FROM work_items p2
                WHERE p2.parent_id = w.parent_id
                  AND (p2.sort_key < w.sort_key OR (p2.sort_key = w.sort_key AND p2.id < w.id))
              )
              ELSE 0
            END AS sibling_position,
            p.title AS project_title,
            t.title AS thread_title
          FROM work_items w
          LEFT JOIN orchestration_v2_projection_threads t
            ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
          LEFT JOIN projection_projects p
            ON p.project_id = COALESCE(w.home_project_id, t.project_id)
          LEFT JOIN child_counts cc
            ON cc.parent_id = w.id
          WHERE w.id IN ${sql.in(selectedIds)}
        `.pipe(NodeSqliteClient.readOnly);

        const rowById = new Map(hydratedRows.map((row) => [WorkItemId.make(row.id), row]));
        const items: Array<WorkItemListSummary> = [];
        for (const id of selectedIds) {
          const row = rowById.get(id);
          if (row === undefined) continue;
          const summary = rowToSummary(row, scratchKeys);
          const homeLabel = resolveListHomeLabel(summary, row);
          const position =
            row.parent_id !== null && !inHome.has(row.parent_id)
              ? Number(row.sibling_position)
              : (positionInHomeById.get(row.id) ?? 1);
          items.push({ ...summary, position, homeLabel });
        }
        return {
          items,
          totalCount,
          truncated: items.length < totalCount,
          order,
        };
      }

      const [countRows, rows] = yield* Effect.all([
        sql<{ readonly total: number }>`
          SELECT COUNT(*) AS total
          FROM work_items w
          WHERE ${whereClause}
        `.pipe(NodeSqliteClient.readOnly),
        sql<WorkItemListDbRow>`
          WITH selected AS (
            SELECT w.id
            FROM work_items w
            WHERE ${whereClause}
            ORDER BY ${orderClause}
            LIMIT ${limit}
          ),
          child_counts AS (
            SELECT
              parent_id,
              COUNT(*) AS total,
              SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
            FROM work_items
            WHERE parent_id IN (SELECT id FROM selected)
            GROUP BY parent_id
          )
          SELECT
            ${selectColumnsSql},
            COALESCE(cc.total, 0) AS children_total,
            COALESCE(cc.closed, 0) AS children_closed,
            ${siblingPositionSql},
            p.title AS project_title,
            t.title AS thread_title
          FROM work_items w
          INNER JOIN selected s
            ON s.id = w.id
          LEFT JOIN orchestration_v2_projection_threads t
            ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
          LEFT JOIN projection_projects p
            ON p.project_id = COALESCE(w.home_project_id, t.project_id)
          LEFT JOIN child_counts cc
            ON cc.parent_id = w.id
          ORDER BY ${orderClause}
        `.pipe(NodeSqliteClient.readOnly),
      ]);

      const items: ReadonlyArray<WorkItemListSummary> = rows.map((row) => {
        const summary = rowToSummary(row, scratchKeys);
        return {
          ...summary,
          position: Number(row.sibling_position),
          homeLabel: resolveListHomeLabel(summary, row),
        };
      });
      const totalCount = Number(countRows[0]?.total ?? 0);
      return {
        items,
        totalCount,
        truncated: items.length < totalCount,
        order,
      };
    },
    Effect.mapError(mapOperationError("list")),
  );

  const update: WorkItemService["Service"]["update"] = Effect.fn("WorkItemService.update")(
    function* (input) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const item = yield* commitAndPublish(
        Effect.gen(function* () {
          const existing = yield* queryDetailById(input.id);
          if (existing === undefined) {
            return yield* new WorkItemNotFoundError({ id: input.id });
          }
          const checksRevision = input.title !== undefined || input.notes !== undefined;
          if (
            checksRevision &&
            input.expectedRevision !== undefined &&
            existing.revision !== input.expectedRevision
          ) {
            return yield* new WorkItemRevisionConflictError({
              id: input.id,
              expectedRevision: input.expectedRevision,
              actualRevision: existing.revision,
            });
          }

          const nextParentId = input.parentId !== undefined ? input.parentId : existing.parentId;
          const parentChanged = nextParentId !== existing.parentId;
          let inheritedParentHome: WorkItemHome | undefined;
          if (parentChanged && nextParentId !== null) {
            if (nextParentId === input.id) {
              return yield* new WorkItemParentCycleError({
                id: input.id,
                parentId: nextParentId,
              });
            }
            const targetParent = yield* sql<{
              readonly id: string;
              readonly home_kind: string;
              readonly home_project_id: string | null;
              readonly home_thread_id: string | null;
            }>`
              SELECT id, home_kind, home_project_id, home_thread_id
              FROM work_items
              WHERE id = ${nextParentId}
              LIMIT 1
            `;
            const targetParentRow = targetParent[0];
            if (targetParentRow === undefined) {
              return yield* new WorkItemNotFoundError({ id: nextParentId });
            }
            inheritedParentHome = decodeHomeRow(targetParentRow);
            const cycleRows = yield* sql<{ readonly found: number }>`
              WITH RECURSIVE ancestors(id) AS (
                SELECT parent_id FROM work_items WHERE id = ${nextParentId}
                UNION ALL
                SELECT w.parent_id
                FROM work_items w
                INNER JOIN ancestors a ON w.id = a.id
                WHERE w.parent_id IS NOT NULL
              )
              SELECT 1 AS found FROM ancestors WHERE id = ${input.id} LIMIT 1
            `;
            if (cycleRows.length > 0) {
              return yield* new WorkItemParentCycleError({
                id: input.id,
                parentId: nextParentId,
              });
            }
          }

          // When reparenting without an explicit home, adopt the new parent's home for the item
          // and its descendants so subtrees never split across views (matching create inheritance).
          const adoptedHome =
            parentChanged && nextParentId !== null && input.home === undefined
              ? inheritedParentHome
              : undefined;
          const adoptParentHome = adoptedHome !== undefined;
          const nextHome = input.home ?? adoptedHome ?? existing.home;
          const homeChanged = !homesEqual(nextHome, existing.home);
          if (input.home !== undefined || (adoptParentHome && homeChanged)) {
            yield* validateHomeInTx(nextHome);
          }

          let nextSortKey = existing.sortKey;
          let rebalanced: ReadonlyArray<WorkItemSiblingOrder> = [];
          if (
            input.placement !== undefined ||
            parentChanged ||
            (nextParentId === null && homeChanged)
          ) {
            const siblings = yield* readSiblingsInTx(nextParentId, nextHome);
            const planned = planSiblingSortKey({
              siblings,
              movingId: input.id,
              placement: input.placement ?? { _tag: "end" },
            });
            nextSortKey = planned.sortKey;
            rebalanced = planned.rebalanced;
            yield* applyRebalancedSiblingsInTx(rebalanced);
          }

          const nextTitle = input.title ?? existing.title;
          const nextNotes = input.notes ?? existing.notes;
          const nextStatus = input.status ?? existing.status;
          const nextCompletedAt = resolveWorkItemCompletedAt({
            previousStatus: existing.status,
            nextStatus,
            previousCompletedAt: existing.completedAt,
            nowIso,
          });
          const nextActiveThreadId =
            nextStatus !== "in_progress"
              ? null
              : input.status === "in_progress" && input.actingThreadId !== undefined
                ? input.actingThreadId
                : existing.activeThreadId;
          if (
            nextTitle === existing.title &&
            nextNotes === existing.notes &&
            nextStatus === existing.status &&
            nextCompletedAt === existing.completedAt &&
            nextActiveThreadId === existing.activeThreadId &&
            homesEqual(nextHome, existing.home) &&
            !parentChanged &&
            nextSortKey === existing.sortKey &&
            rebalanced.length === 0
          ) {
            return {
              result: existing,
              changedIds: [] as ReadonlyArray<WorkItemId>,
              removedIds: [] as ReadonlyArray<WorkItemId>,
            };
          }

          const homeColumns = encodeHomeColumns(nextHome);
          // A review describes one claim on one stretch of work; any status change ends it,
          // so a reopened task can't resurface an old "awaiting your confirmation".
          const clearReview = nextStatus !== existing.status;

          const updateSeq = nextWriteSeq();
          yield* sql`
            UPDATE work_items
            SET
              title = ${nextTitle},
              notes = ${nextNotes},
              status = ${nextStatus},
              home_kind = ${homeColumns.homeKind},
              home_project_id = ${homeColumns.homeProjectId},
              home_thread_id = ${homeColumns.homeThreadId},
              parent_id = ${nextParentId},
              sort_key = ${nextSortKey},
              revision = revision + 1,
              updated_at = ${nowIso},
              updated_seq = ${updateSeq},
              completed_at = ${nextCompletedAt},
              active_thread_id = ${nextActiveThreadId},
              review_verdict = CASE WHEN ${clearReview ? 1 : 0} = 1 THEN NULL ELSE review_verdict END,
              review_gap = CASE WHEN ${clearReview ? 1 : 0} = 1 THEN NULL ELSE review_gap END,
              review_at = CASE WHEN ${clearReview ? 1 : 0} = 1 THEN NULL ELSE review_at END
            WHERE id = ${input.id}
          `;

          let movedDescendantIds: Array<WorkItemId> = [];
          if (homeChanged) {
            const oldHomeColumns = encodeHomeColumns(existing.home);
            // Move descendants that shared the parent's previous home so moving or reparenting
            // never strands subtasks behind as orphans while preserving subtasks explicitly homed elsewhere.
            const descendantRows = yield* sql<{ readonly id: string }>`
              WITH RECURSIVE descendants(id) AS (
                SELECT id FROM work_items WHERE parent_id = ${input.id}
                UNION ALL
                SELECT w.id
                FROM work_items w
                INNER JOIN descendants d ON w.parent_id = d.id
              )
              SELECT w.id
              FROM work_items w
              INNER JOIN descendants d ON d.id = w.id
              WHERE w.home_kind = ${oldHomeColumns.homeKind}
                AND w.home_project_id IS ${oldHomeColumns.homeProjectId}
                AND w.home_thread_id IS ${oldHomeColumns.homeThreadId}
            `;
            movedDescendantIds = descendantRows.map((row) => WorkItemId.make(row.id));
            if (movedDescendantIds.length > 0) {
              const descendantSeq = nextWriteSeq();
              yield* sql`
                UPDATE work_items
                SET
                  home_kind = ${homeColumns.homeKind},
                  home_project_id = ${homeColumns.homeProjectId},
                  home_thread_id = ${homeColumns.homeThreadId},
                  revision = revision + 1,
                  updated_at = ${nowIso},
                  updated_seq = ${descendantSeq}
                WHERE id IN ${sql.in(movedDescendantIds)}
              `;
            }
          }

          const updated = yield* queryDetailById(input.id);
          if (updated === undefined) {
            return yield* new WorkItemNotFoundError({ id: input.id });
          }

          const parentCountsChanged =
            parentChanged ||
            isClosedWorkItemStatus(existing.status) !== isClosedWorkItemStatus(nextStatus);
          const changedIds: Array<WorkItemId> = [
            input.id,
            ...(parentCountsChanged && existing.parentId !== null ? [existing.parentId] : []),
            ...(parentCountsChanged && nextParentId !== null ? [nextParentId] : []),
            ...movedDescendantIds,
            ...rebalanced.map((sibling) => sibling.id),
          ];
          return {
            result: updated,
            changedIds,
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
      return { item };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("update", input.id))),
  );

  const remove: WorkItemService["Service"]["delete"] = Effect.fn("WorkItemService.delete")(
    function* (input) {
      const deleted = yield* commitAndPublish(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly id: string; readonly parent_id: string | null }>`
            SELECT id, parent_id
            FROM work_items
            WHERE id = ${input.id}
            LIMIT 1
          `;
          const target = rows[0];
          if (target === undefined) {
            return yield* new WorkItemNotFoundError({ id: input.id });
          }
          const subtreeRows = yield* sql<WorkItemDbRow>`
            WITH RECURSIVE subtree(id, depth) AS (
              SELECT id, 0 FROM work_items WHERE id = ${input.id}
              UNION ALL
              SELECT w.id, s.depth + 1
              FROM work_items w
              INNER JOIN subtree s ON w.parent_id = s.id
            ),
            child_counts AS (
              SELECT
                parent_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
              FROM work_items
              WHERE parent_id IN (SELECT id FROM subtree)
              GROUP BY parent_id
            )
            SELECT
              ${selectColumnsSql},
              COALESCE(cc.total, 0) AS children_total,
              COALESCE(cc.closed, 0) AS children_closed
            FROM work_items w
            INNER JOIN subtree s
              ON s.id = w.id
            LEFT JOIN orchestration_v2_projection_threads t
              ON w.home_kind = 'thread' AND t.thread_id = w.home_thread_id
            LEFT JOIN projection_projects p
              ON p.project_id = COALESCE(w.home_project_id, t.project_id)
            LEFT JOIN child_counts cc
              ON cc.parent_id = w.id
            ORDER BY s.depth ASC, w.sort_key ASC, w.id ASC
          `;
          const scratchKeys = yield* readScratchKeys();
          const verifications = yield* queryVerifications(
            subtreeRows.map((row) => WorkItemId.make(row.id)),
          );
          const removedItems = subtreeRows.map((row) =>
            rowToDetail(row, scratchKeys, verifications.get(WorkItemId.make(row.id))),
          );
          const removedIds = removedItems.map((item) => item.id);
          yield* sql`DELETE FROM work_items WHERE id = ${input.id}`;
          const parentId = target.parent_id === null ? null : WorkItemId.make(target.parent_id);
          return {
            result: { removedIds, removedItems },
            removedIds,
            changedIds: parentId === null ? [] : [parentId],
          };
        }),
      );
      recordRecentDelete(input.id, deleted.removedItems);
      return deleted;
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("delete", input.id))),
  );

  const resolveRestorableHomeInTx = Effect.fnUntraced(function* (
    home: WorkItemHome,
    scratchKeys: ReadonlySet<string>,
  ) {
    if (home._tag === "environment") return home;
    if (home._tag === "project") {
      const rows = yield* sql<{ readonly workspace_root: string }>`
        SELECT workspace_root
        FROM projection_projects
        WHERE project_id = ${home.projectId}
          AND deleted_at IS NULL
        LIMIT 1
      `;
      const row = rows[0];
      if (
        row === undefined ||
        scratchKeys.has(normalizePathKey(row.workspace_root, path, platform)) ||
        (yield* isScratchWorkspaceRoot(row.workspace_root))
      ) {
        return { _tag: "environment" as const };
      }
      return home;
    }
    const rows = yield* sql<{
      readonly thread_deleted_at: string | null;
      readonly project_id: string | null;
      readonly project_workspace_root: string | null;
      readonly project_deleted_at: string | null;
    }>`
      SELECT
        t.deleted_at AS thread_deleted_at,
        t.project_id AS project_id,
        p.workspace_root AS project_workspace_root,
        p.deleted_at AS project_deleted_at
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p
        ON p.project_id = t.project_id
      WHERE t.thread_id = ${home.threadId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row !== undefined && row.thread_deleted_at === null) {
      return home;
    }
    const projectIsLive =
      row !== undefined && row.project_id !== null && row.project_deleted_at === null;
    const projectIsScratch =
      row?.project_workspace_root !== null &&
      row?.project_workspace_root !== undefined &&
      (scratchKeys.has(normalizePathKey(row.project_workspace_root, path, platform)) ||
        (yield* isScratchWorkspaceRoot(row.project_workspace_root)));
    return resolveDetachedThreadHome(
      row?.project_id != null
        ? {
            id: ProjectId.make(row.project_id),
            isLive: projectIsLive,
            isScratch: projectIsScratch,
          }
        : null,
    );
  });

  const restore: WorkItemService["Service"]["restore"] = Effect.fn("WorkItemService.restore")(
    function* (input) {
      const entryRecord = recentDeletes.get(input.id);
      const snapshot = entryRecord?.items;
      if (snapshot === undefined || snapshot.length === 0) {
        const existing = yield* queryDetailById(input.id);
        if (existing !== undefined) {
          return { items: [existing] };
        }
        return yield* new WorkItemNotFoundError({ id: input.id });
      }
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const items = yield* commitAndPublish(
        Effect.gen(function* () {
          const scratchKeys = yield* readScratchKeys();
          const changedIds = new Set<WorkItemId>();
          const restoredIds: Array<WorkItemId> = [];

          for (const entry of snapshot) {
            const existing = yield* queryDetailById(entry.id);
            if (existing !== undefined) {
              restoredIds.push(entry.id);
              continue;
            }
            const resolvedHome = yield* resolveRestorableHomeInTx(entry.home, scratchKeys);
            let resolvedParentId: WorkItemId | null = entry.parentId;
            if (resolvedParentId !== null) {
              const parentRows = yield* sql<{ readonly id: string }>`
                SELECT id FROM work_items WHERE id = ${resolvedParentId} LIMIT 1
              `;
              if (parentRows.length === 0) {
                resolvedParentId = null;
              }
            }
            const siblings = yield* readSiblingsInTx(resolvedParentId, resolvedHome);
            const sortKeyTaken = siblings.some((sibling) => sibling.sortKey === entry.sortKey);
            let sortKey = entry.sortKey;
            if (sortKeyTaken) {
              const planned = planSiblingSortKey({
                siblings,
                placement: { _tag: "end" },
              });
              yield* applyRebalancedSiblingsInTx(planned.rebalanced);
              for (const sibling of planned.rebalanced) changedIds.add(sibling.id);
              sortKey = planned.sortKey;
            }
            const completedAt = resolveWorkItemCompletedAt({
              previousStatus: entry.status,
              nextStatus: entry.status,
              previousCompletedAt: entry.completedAt,
              nowIso,
            });
            const homeColumns = encodeHomeColumns(resolvedHome);
            const writeSeqValue = nextWriteSeq();
            yield* sql`
              INSERT INTO work_items (
                id,
                title,
                notes,
                status,
                home_kind,
                home_project_id,
                home_thread_id,
                parent_id,
                sort_key,
                origin_created_by,
                origin_creation_source,
                origin_thread_id,
                revision,
                created_at,
                updated_at,
                updated_seq,
                completed_at,
                active_thread_id,
                review_verdict,
                review_gap,
                review_at
              )
              VALUES (
                ${entry.id},
                ${entry.title},
                ${entry.notes},
                ${entry.status},
                ${homeColumns.homeKind},
                ${homeColumns.homeProjectId},
                ${homeColumns.homeThreadId},
                ${resolvedParentId},
                ${sortKey},
                ${entry.origin.createdBy},
                ${entry.origin.creationSource},
                ${entry.origin.threadId},
                ${entry.revision},
                ${entry.createdAt},
                ${entry.updatedAt},
                ${writeSeqValue},
                ${completedAt},
                ${entry.status === "in_progress" ? entry.activeThreadId : null},
                ${entry.review?.verdict ?? null},
                ${entry.review?.gap ?? null},
                ${entry.review?.at ?? null}
              )
            `;
            for (const verification of entry.verifications) {
              yield* insertVerificationInTx(entry.id, verification);
            }
            restoredIds.push(entry.id);
            changedIds.add(entry.id);
            if (resolvedParentId !== null) {
              changedIds.add(resolvedParentId);
            }
          }

          const restoredItems: Array<WorkItemDetail> = [];
          for (const id of restoredIds) {
            const detail = yield* queryDetailById(id);
            if (detail !== undefined) restoredItems.push(detail);
          }
          return {
            result: restoredItems,
            changedIds: [...changedIds],
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
      if (entryRecord !== undefined) {
        recentDeleteBytes = Math.max(0, recentDeleteBytes - entryRecord.bytes);
      }
      recentDeletes.delete(input.id);
      return { items };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("restore", input.id))),
  );

  const detachThread: WorkItemService["Service"]["detachThread"] = Effect.fn(
    "WorkItemService.detachThread",
  )(
    function* (threadId) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* commitAndPublish(
        Effect.gen(function* () {
          const items = yield* sql<{ readonly id: string; readonly parent_id: string | null }>`
            SELECT id, parent_id
            FROM work_items
            WHERE home_kind = 'thread' AND home_thread_id = ${threadId}
            ORDER BY sort_key ASC, id ASC
          `;
          if (items.length === 0) {
            return {
              result: 0,
              changedIds: [] as ReadonlyArray<WorkItemId>,
              removedIds: [] as ReadonlyArray<WorkItemId>,
            };
          }

          const threadRows = yield* sql<{
            readonly project_id: string | null;
            readonly workspace_root: string | null;
            readonly deleted_at: string | null;
          }>`
            SELECT
              p.project_id,
              p.workspace_root,
              p.deleted_at
            FROM orchestration_v2_projection_threads t
            LEFT JOIN projection_projects p ON p.project_id = t.project_id
            WHERE t.thread_id = ${threadId}
            LIMIT 1
          `;
          const threadProject = threadRows[0];
          const isScratch =
            threadProject?.workspace_root != null
              ? yield* isScratchWorkspaceRoot(threadProject.workspace_root)
              : false;
          const targetHome = resolveDetachedThreadHome(
            threadProject?.project_id != null
              ? {
                  id: ProjectId.make(threadProject.project_id),
                  isLive: threadProject.deleted_at === null,
                  isScratch,
                }
              : null,
          );

          const changedIds = yield* rehomeItemsInTx({
            items: items.map((row) => ({
              id: WorkItemId.make(row.id),
              parentId: row.parent_id === null ? null : WorkItemId.make(row.parent_id),
            })),
            targetHome,
            nowIso,
          });
          return {
            result: items.length,
            changedIds,
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
    },
    Effect.mapError(mapOperationError("detach-thread")),
  );

  const detachProject: WorkItemService["Service"]["detachProject"] = Effect.fn(
    "WorkItemService.detachProject",
  )(
    function* (projectId) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return yield* commitAndPublish(
        Effect.gen(function* () {
          const items = yield* sql<{ readonly id: string; readonly parent_id: string | null }>`
            SELECT id, parent_id
            FROM work_items
            WHERE home_kind = 'project' AND home_project_id = ${projectId}
            ORDER BY sort_key ASC, id ASC
          `;
          if (items.length === 0) {
            return {
              result: 0,
              changedIds: [] as ReadonlyArray<WorkItemId>,
              removedIds: [] as ReadonlyArray<WorkItemId>,
            };
          }
          const changedIds = yield* rehomeItemsInTx({
            items: items.map((row) => ({
              id: WorkItemId.make(row.id),
              parentId: row.parent_id === null ? null : WorkItemId.make(row.parent_id),
            })),
            targetHome: { _tag: "environment" },
            nowIso,
          });
          return {
            result: items.length,
            changedIds,
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
    },
    Effect.mapError(mapOperationError("detach-project")),
  );

  const touchThreads: WorkItemService["Service"]["touchThreads"] = Effect.fn(
    "WorkItemService.touchThreads",
  )(
    function* (threadIds) {
      const uniqueThreadIds = [...new Set(threadIds)];
      if (uniqueThreadIds.length === 0) return;
      const rows = yield* sql<{ readonly id: string }>`
        SELECT id
        FROM work_items
        WHERE home_kind = 'thread' AND home_thread_id IN ${sql.in(uniqueThreadIds)}
      `.pipe(NodeSqliteClient.readOnly);
      if (rows.length === 0) return;
      yield* writeGate.withPermit(
        enqueueBatch({
          changedIds: rows.map((row) => WorkItemId.make(row.id)),
          removedIds: [],
        }),
      );
    },
    Effect.mapError(mapOperationError("touch-threads")),
  );

  const resolveHomeLabel: WorkItemService["Service"]["resolveHomeLabel"] = Effect.fn(
    "WorkItemService.resolveHomeLabel",
  )(
    function* (home) {
      if (home._tag === "environment") return "General";
      if (home._tag === "project") {
        const rows = yield* sql<{ readonly title: string }>`
          SELECT title
          FROM projection_projects
          WHERE project_id = ${home.projectId}
          LIMIT 1
        `.pipe(NodeSqliteClient.readOnly);
        return rows[0]?.title.trim() || home.projectId;
      }
      const rows = yield* sql<{ readonly title: string }>`
        SELECT title
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${home.threadId}
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
      return rows[0]?.title.trim() || home.threadId;
    },
    Effect.mapError(mapOperationError("get")),
  );

  const queryScopedDeliveredIds = Effect.fnUntraced(function* (scope: WorkItemSubscribeScope) {
    const rows = yield* (
      scope._tag === "all"
        ? sql<{ readonly id: string }>`SELECT id FROM work_items`
        : sql<{ readonly id: string }>`
            SELECT id
            FROM work_items
            WHERE home_thread_id = ${scope.threadId}
               OR origin_thread_id = ${scope.threadId}
          `
    ).pipe(NodeSqliteClient.readOnly);
    return new Set<WorkItemId>(rows.map((row) => WorkItemId.make(row.id)));
  });

  const subscribe: WorkItemService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Hold broadcastGate across subscribe + initial snapshot/delta resume so no in-flight
        // pre-snapshot batch can be delivered out of order after reconnect.
        const { subscription, initialEvents, initialDelivered, resumedThroughSeq } =
          yield* broadcastGate.withPermit(
            Effect.gen(function* () {
              yield* Effect.acquireRelease(
                Effect.sync(() => {
                  subscriberCount += 1;
                }),
                () =>
                  Effect.sync(() => {
                    subscriberCount = Math.max(0, subscriberCount - 1);
                  }),
              );
              const subscription = yield* PubSub.subscribe(changes);
              const resumeRead = yield* writeGate.withPermit(
                Effect.gen(function* () {
                  const snapshotSeq = feedCursor;
                  const afterSeq = parseFeedCursor(input.afterCursor);
                  const canResume =
                    afterSeq !== undefined &&
                    afterSeq <= snapshotSeq &&
                    (afterSeq === snapshotSeq ||
                      (recentFeedDeltas.length > 0 && afterSeq >= recentFeedDeltas[0]!.seq - 1));
                  if (!canResume) return undefined;

                  const mergedChanged = new Set<WorkItemId>();
                  const mergedRemoved = new Set<WorkItemId>();
                  for (const delta of recentFeedDeltas) {
                    if (delta.seq <= afterSeq || delta.seq > snapshotSeq) continue;
                    for (const id of delta.removedIds) {
                      mergedRemoved.add(id);
                      mergedChanged.delete(id);
                    }
                    for (const id of delta.changedIds) {
                      mergedRemoved.delete(id);
                      mergedChanged.add(id);
                    }
                  }
                  if (mergedChanged.size > WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT) return undefined;
                  const deliveredIds = yield* queryScopedDeliveredIds(input.scope);
                  const summaryRows = yield* fetchSummaryRowsByIds([...mergedChanged]);
                  return {
                    snapshotSeq,
                    deliveredIds,
                    summaryRows,
                    mergedChanged,
                    mergedRemoved,
                  };
                }).pipe(Effect.mapError(mapOperationError("subscribe"))),
              );

              if (resumeRead !== undefined) {
                const fetched = new Map<WorkItemId, WorkItemSummary>();
                if (resumeRead.summaryRows.length > 0) {
                  const scratchKeys = yield* readScratchKeys();
                  for (const row of resumeRead.summaryRows) {
                    const summary = rowToSummary(row, scratchKeys);
                    fetched.set(summary.id, summary);
                  }
                }
                const upserts: Array<WorkItemSummary> = [];
                const removes = new Set<WorkItemId>(resumeRead.mergedRemoved);
                for (const id of resumeRead.mergedChanged) {
                  const item = fetched.get(id);
                  if (item !== undefined && resumeRead.deliveredIds.has(id)) {
                    upserts.push(item);
                  } else {
                    removes.add(id);
                  }
                }
                const resumeCursor = formatFeedCursor(resumeRead.snapshotSeq);
                const events: Array<WorkItemFeedEvent> = [];
                if (upserts.length > 0) {
                  events.push({ _tag: "upsert", items: upserts, cursor: resumeCursor });
                }
                if (removes.size > 0) {
                  events.push({ _tag: "remove", ids: [...removes], cursor: resumeCursor });
                }
                if (events.length === 0) {
                  events.push({ _tag: "upsert", items: [], cursor: resumeCursor });
                }
                return {
                  subscription,
                  initialEvents: events,
                  initialDelivered: resumeRead.deliveredIds,
                  resumedThroughSeq: resumeRead.snapshotSeq,
                };
              }

              const snapshot = yield* queryScopedSnapshotWithCursor(
                input.scope,
                WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT,
              ).pipe(Effect.mapError(mapOperationError("subscribe")));
              const snapshotEvent: WorkItemFeedEvent = {
                _tag: "snapshot",
                items: snapshot.items,
                truncated: snapshot.truncated,
                totalCount: snapshot.totalCount,
                cursor: formatFeedCursor(snapshot.seq),
              };
              return {
                subscription,
                initialEvents: [snapshotEvent] as ReadonlyArray<WorkItemFeedEvent>,
                initialDelivered: new Set<WorkItemId>(snapshot.items.map((item) => item.id)),
                resumedThroughSeq: snapshot.seq,
              };
            }),
          );
        let delivered: ReadonlySet<WorkItemId> = initialDelivered;
        let minLiveSeq = resumedThroughSeq;
        const live = Stream.fromSubscription(subscription).pipe(
          Stream.flatMap((batch) => {
            if (batch.seq <= minLiveSeq) return Stream.empty;
            const delta = computeWorkItemScopeDelta({
              delivered,
              scope: input.scope,
              fetchedChanged: batch.fetchedChanged,
              changedIds: batch.changedIds,
              removedIds: batch.removedIds,
            });
            delivered = delta.nextDelivered;
            const batchCursor = formatFeedCursor(batch.seq);
            const events: Array<WorkItemFeedEvent> = [];
            if (delta.upserts.length > 0) {
              events.push({ _tag: "upsert", items: delta.upserts, cursor: batchCursor });
            }
            if (delta.removes.length > 0) {
              events.push({ _tag: "remove", ids: delta.removes, cursor: batchCursor });
            }
            const emitted = Stream.fromIterable(events);
            if (!batch.resyncRequired) return emitted;
            // Re-snapshot in-stream instead of failing the stream so live clients recover without
            // getting stuck in a non-retryable Failure state.
            const resyncSnapshot = Stream.unwrap(
              broadcastGate
                .withPermit(
                  queryScopedSnapshotWithCursor(input.scope, WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT),
                )
                .pipe(
                  Effect.retry({ times: 2 }),
                  Effect.map((fresh) => {
                    delivered = new Set(fresh.items.map((item) => item.id));
                    minLiveSeq = Math.max(minLiveSeq, fresh.seq);
                    const event: WorkItemFeedEvent = {
                      _tag: "snapshot",
                      items: fresh.items,
                      truncated: fresh.truncated,
                      totalCount: fresh.totalCount,
                      cursor: formatFeedCursor(fresh.seq),
                    };
                    return Stream.make(event);
                  }),
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Failed to resync work item subscriber snapshot", {
                      scope: input.scope._tag,
                      cause,
                    }).pipe(Effect.as(Stream.empty)),
                  ),
                ),
            );
            return Stream.concat(emitted, resyncSnapshot);
          }),
        );
        return Stream.concat(Stream.fromIterable(initialEvents), live);
      }),
    );

  const startFromThread: WorkItemService["Service"]["startFromThread"] = Effect.fn(
    "WorkItemService.startFromThread",
  )(
    function* (input) {
      const ids = [...new Set(input.ids)];
      if (ids.length === 0) return;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* commitAndPublish(
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly id: string;
            readonly status: string;
            readonly active_thread_id: string | null;
          }>`
            SELECT id, status, active_thread_id
            FROM work_items
            WHERE id IN ${sql.in(ids)}
          `;
          const changedIds: Array<WorkItemId> = [];
          for (const row of rows) {
            const claims =
              row.status === "todo" ||
              (row.status === "in_progress" && row.active_thread_id !== input.threadId);
            if (!claims) continue;
            const seq = nextWriteSeq();
            yield* sql`
              UPDATE work_items
              SET
                status = 'in_progress',
                active_thread_id = ${input.threadId},
                revision = revision + 1,
                updated_at = ${nowIso},
                updated_seq = ${seq}
              WHERE id = ${row.id}
            `;
            changedIds.push(WorkItemId.make(row.id));
          }
          return { result: undefined, changedIds, removedIds: [] as ReadonlyArray<WorkItemId> };
        }),
      );
    },
    Effect.mapError(mapOperationError("update")),
  );

  const listOpenForThread: WorkItemService["Service"]["listOpenForThread"] = Effect.fn(
    "WorkItemService.listOpenForThread",
  )(
    function* (threadId) {
      const rows = yield* sql<{ readonly id: string }>`
        SELECT id
        FROM work_items
        WHERE (home_thread_id = ${threadId} OR origin_thread_id = ${threadId})
          AND status IN ('todo', 'in_progress')
        ORDER BY
          CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END ASC,
          created_at ASC,
          id ASC
        LIMIT ${OPEN_FOR_THREAD_LIMIT}
      `.pipe(NodeSqliteClient.readOnly);
      const ids = rows.map((row) => WorkItemId.make(row.id));
      const byId = yield* fetchSummariesByIds(ids);
      return ids.flatMap((id) => {
        const summary = byId.get(id);
        return summary === undefined ? [] : [summary];
      });
    },
    Effect.mapError(mapOperationError("list")),
  );

  const readRecentUserMessages = (threadId: ThreadId) =>
    sql<{ readonly text: unknown }>`
      SELECT json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId}
        AND role = 'user'
        AND json_valid(payload_json)
      ORDER BY created_at DESC, message_id DESC
      LIMIT ${MAX_JUDGE_USER_MESSAGES}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) =>
        rows
          .flatMap((row) =>
            typeof row.text === "string" && row.text.trim().length > 0 ? [row.text] : [],
          )
          .reverse(),
      ),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    );

  const submitCompletion: WorkItemService["Service"]["submitCompletion"] = Effect.fn(
    "WorkItemService.submitCompletion",
  )(
    function* (input) {
      const existing = yield* queryDetailById(input.id).pipe(NodeSqliteClient.readOnly);
      if (existing === undefined) {
        return yield* new WorkItemNotFoundError({ id: input.id });
      }
      if (existing.status === "done") {
        return { verdict: "accepted" as const, gap: null, item: existing };
      }
      if (existing.status === "canceled") {
        return { verdict: "rejected" as const, gap: null, item: existing };
      }
      const claim = input.claim.trim().slice(0, WORK_ITEM_CLAIM_MAX_LENGTH);
      const userMessages =
        input.threadId === null ? [] : yield* readRecentUserMessages(input.threadId);
      const decision = yield* decideSafely(
        buildCompletionRequest({
          title: existing.title,
          notes: existing.notes,
          userMessages,
          claim,
        }),
        COMPLETION_JUDGE_TIMEOUT_MS,
        "completion",
      );
      const judgement =
        decision === undefined
          ? { verdict: "needs_owner" as const, gap: null, probability: null }
          : judgeCompletion(decision);
      const verificationId = yield* random.uuidV4();
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const item = yield* commitAndPublish(
        Effect.gen(function* () {
          const current = yield* queryDetailById(input.id);
          if (current === undefined) {
            return yield* new WorkItemNotFoundError({ id: input.id });
          }
          // The owner may have closed it while the judge ran; a closed task stays closed and keeps
          // its review, so only the history records this late verdict.
          const closed = isClosedWorkItemStatus(current.status);
          const nextStatus: WorkItemStatus = closed
            ? current.status
            : judgement.verdict === "accepted"
              ? "done"
              : "in_progress";
          const completedAt = resolveWorkItemCompletedAt({
            previousStatus: current.status,
            nextStatus,
            previousCompletedAt: current.completedAt,
            nowIso,
          });
          const activeThreadId =
            nextStatus !== "in_progress"
              ? null
              : current.status === "in_progress"
                ? (current.activeThreadId ?? input.threadId)
                : input.threadId;
          const review = closed
            ? {
                verdict: current.review?.verdict ?? null,
                gap: current.review?.gap ?? null,
                at: current.review?.at ?? null,
              }
            : { verdict: judgement.verdict, gap: judgement.gap, at: nowIso };
          yield* insertVerificationInTx(input.id, {
            id: verificationId,
            verdict: judgement.verdict,
            gap: judgement.gap,
            claim,
            probability: judgement.probability,
            engine: decision?.engine ?? null,
            model: decision?.model ?? null,
            threadId: input.threadId,
            createdAt: IsoDateTime.make(nowIso),
          });
          const seq = nextWriteSeq();
          yield* sql`
            UPDATE work_items
            SET
              status = ${nextStatus},
              completed_at = ${completedAt},
              active_thread_id = ${activeThreadId},
              review_verdict = ${review.verdict},
              review_gap = ${review.gap},
              review_at = ${review.at},
              revision = revision + 1,
              updated_at = ${nowIso},
              updated_seq = ${seq}
            WHERE id = ${input.id}
          `;
          const updated = yield* queryDetailById(input.id);
          if (updated === undefined) {
            return yield* new WorkItemNotFoundError({ id: input.id });
          }
          const parentCountsChanged =
            current.parentId !== null &&
            isClosedWorkItemStatus(current.status) !== isClosedWorkItemStatus(nextStatus);
          return {
            result: updated,
            changedIds: [
              input.id,
              ...(parentCountsChanged && current.parentId !== null ? [current.parentId] : []),
            ],
            removedIds: [] as ReadonlyArray<WorkItemId>,
          };
        }),
      );
      // Report what the task ended as, which differs from the judge only if the owner closed it meanwhile.
      if (item.status === "done") return { verdict: "accepted" as const, gap: null, item };
      if (item.status === "canceled") return { verdict: "rejected" as const, gap: null, item };
      return { verdict: judgement.verdict, gap: judgement.gap, item };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("update", input.id))),
  );

  const readDuplicateCandidates = Effect.fnUntraced(function* (input: WorkItemServiceCreateInput) {
    let home = input.home;
    if (home === undefined && input.parentId != null) {
      const parentRows = yield* sql<{
        readonly home_kind: string;
        readonly home_project_id: string | null;
        readonly home_thread_id: string | null;
      }>`
        SELECT home_kind, home_project_id, home_thread_id
        FROM work_items
        WHERE id = ${input.parentId}
        LIMIT 1
      `;
      if (parentRows[0] === undefined) return [];
      home = decodeHomeRow(parentRows[0]);
    }
    const resolvedHome: WorkItemHome = home ?? { _tag: "environment" };
    const homeCondition =
      resolvedHome._tag === "thread"
        ? sql`(home_thread_id = ${resolvedHome.threadId} OR origin_thread_id = ${resolvedHome.threadId})`
        : resolvedHome._tag === "project"
          ? sql`(home_kind = 'project' AND home_project_id = ${resolvedHome.projectId})`
          : sql`home_kind = 'environment'`;
    const rows = yield* sql<{ readonly id: string; readonly title: string }>`
      SELECT id, title
      FROM work_items
      WHERE ${homeCondition}
        AND status IN ('todo', 'in_progress')
      ORDER BY updated_at DESC, updated_seq DESC, id DESC
      LIMIT ${MAX_DUPLICATE_CANDIDATES}
    `;
    return usableDuplicateCandidates(
      rows.map((row) => ({ id: WorkItemId.make(row.id), title: row.title })),
    );
  });

  const createDeduped: WorkItemService["Service"]["createDeduped"] = Effect.fn(
    "WorkItemService.createDeduped",
  )(
    function* (input) {
      if (decisionEngine !== undefined && input.id === undefined) {
        const candidates = yield* readDuplicateCandidates(input).pipe(NodeSqliteClient.readOnly);
        if (candidates.length > 0) {
          const decision = yield* decideSafely(
            buildDuplicateRequest({ title: input.title, notes: input.notes ?? "", candidates }),
            DUPLICATE_JUDGE_TIMEOUT_MS,
            "duplicate",
          );
          const duplicateId =
            decision === undefined ? undefined : pickDuplicate(decision, candidates);
          if (duplicateId !== undefined) {
            const existing = yield* queryDetailById(duplicateId).pipe(NodeSqliteClient.readOnly);
            if (existing !== undefined && !isClosedWorkItemStatus(existing.status)) {
              return { item: existing, duplicate: true };
            }
          }
        }
      }
      const { item } = yield* create(input);
      return { item, duplicate: false };
    },
    (effect, input) => effect.pipe(Effect.mapError(mapOperationError("create", input.id))),
  );

  return WorkItemService.of({
    create,
    createDeduped,
    get,
    list,
    update,
    startFromThread,
    listOpenForThread,
    submitCompletion,
    delete: remove,
    restore,
    subscribe,
    detachThread,
    detachProject,
    touchThreads,
    resolveHomeLabel,
  });
});

export const layer = Layer.effect(WorkItemService, make);
