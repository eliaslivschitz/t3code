import type { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CONTINUITY_MEMORY_SETTINGS } from "@t3tools/contracts/continuityMemory";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type {
  ContinuityMemoryDiagnosticEvent,
  ContinuityMemoryDiagnostics,
} from "@t3tools/contracts/rpc";
import type { ProviderAdapterAppContextEntry } from "@t3tools/provider-core/server/appContextPrompt";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  formatMemoryContextBlock,
  fuseMemoryCandidates,
  memoriesNearMessage,
  normalizeMemoryTextKey,
  selectLocalRecallCandidates,
  tokenizeForMatch,
  type LocalMemoryItem,
  type MemoryBackendId,
  type MemoryKind,
  type RecallCandidate,
} from "./fusion.ts";
import * as MemoryBackendAdapter from "./MemoryBackendAdapter.ts";
import * as MemoryExtractor from "./MemoryExtractor.ts";
import {
  isGuestOrSubagentThread,
  isPersistedOwnerMessage,
  sanitizeOwnerMessageText,
} from "./ownerMessage.ts";

const CONTINUITY_APP_CONTEXT_KEY = "t3_memory";
const BACKEND_RECALL_COOLDOWN_MS = 60_000;
const RECALL_CACHE_TTL_MS = 30_000;
const MAX_RECALL_CACHE_ENTRIES = 32;
const BACKENDS = ["honcho", "lobu"] as const satisfies ReadonlyArray<MemoryBackendId>;
const MAX_SYNC_ATTEMPTS = 10;
const SYNC_BATCH = 32;
/** Bounded, so that a row that cannot be marked as sent never keeps the sync going. */
const MAX_SYNC_PASSES = 50;
const MAX_DIAGNOSTIC_EVENTS = 25;
const MAX_DIAGNOSTIC_ACTIVE_ITEMS = 12;
const SAFE_MEMORY_ID_PREFIX_RE = /^mem_[0-9a-f-]{4,}$/i;

export type MemoryTurnStatus = "injected" | "no_match" | "partial_failure" | "disabled";

export interface MemoryTurnContext {
  readonly status: MemoryTurnStatus;
  readonly reason?: "flag_off" | "guest" | "subagent" | "not_asked" | undefined;
  readonly failedBackends: ReadonlyArray<MemoryBackendId>;
  readonly injectedIds: ReadonlyArray<string>;
  readonly bytes: number;
  readonly entry?: ProviderAdapterAppContextEntry | undefined;
}

export interface MemoryBackendSyncSummary {
  readonly pending: number;
  readonly done: number;
  readonly failed: number;
  readonly lastError: string | null;
}

export interface ContinuityMemoryStatus {
  readonly enabled: boolean;
  readonly activeCount: number;
  readonly lastTurn: {
    readonly status: MemoryTurnStatus;
    readonly reason?: "flag_off" | "guest" | "subagent" | "not_asked" | undefined;
    readonly failedBackends: ReadonlyArray<MemoryBackendId>;
    readonly injectedIds: ReadonlyArray<string>;
    readonly bytes: number;
  } | null;
  readonly backends: Readonly<Record<MemoryBackendId, MemoryBackendSyncSummary>>;
}

export class ContinuityMemoryError extends Schema.TaggedError<ContinuityMemoryError>()(
  "ContinuityMemoryError",
  {
    code: Schema.Literals([
      "invalid_input",
      "disabled",
      "not_found",
      "storage_error",
      "extraction_error",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isContinuityMemoryError = Schema.is(ContinuityMemoryError);

export interface ContinuityMemoryServiceShape {
  readonly contextForTurn: (input: {
    readonly thread?: OrchestrationV2AppThread | undefined;
    readonly threadId: ThreadId;
    readonly messageId?: MessageId | undefined;
    readonly commandId?: CommandId | undefined;
    readonly text: string;
    readonly waitForExtraction: boolean;
    readonly hasGuestContext?: boolean | undefined;
    /** Whether this message opens its thread. Unset: it does not. */
    readonly first?: boolean | undefined;
  }) => Effect.Effect<MemoryTurnContext>;
  readonly remember: (input: {
    readonly text: string;
    readonly kind?: MemoryKind | undefined;
    readonly originRef: string;
    readonly projectId: ProjectId | null;
    readonly sourceRef?: string | undefined;
    readonly byAgent?: true;
  }) => Effect.Effect<LocalMemoryItem, ContinuityMemoryError>;
  /** Memory relevant to where a prompt belongs, for Magic Composer routing. Empty when off or no match. */
  readonly recallForRouting: (input: {
    readonly text: string;
    readonly projectId: ProjectId | null;
  }) => Effect.Effect<string>;
  readonly forget: (input: {
    readonly idOrSourceRef: string;
    readonly byAgent?: true;
  }) => Effect.Effect<
    { readonly forgotten: boolean; readonly sourceRef: string | null },
    ContinuityMemoryError
  >;
  readonly listActive: () => Effect.Effect<ReadonlyArray<LocalMemoryItem>, ContinuityMemoryError>;
  readonly status: (
    threadId: ThreadId | null,
  ) => Effect.Effect<ContinuityMemoryStatus, ContinuityMemoryError>;
  readonly diagnostics: () => Effect.Effect<ContinuityMemoryDiagnostics, ContinuityMemoryError>;
  readonly extract: (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  }) => Effect.Effect<void, ContinuityMemoryError>;
  readonly syncPending: () => Effect.Effect<void>;
}

export class ContinuityMemoryService extends Context.Service<
  ContinuityMemoryService,
  ContinuityMemoryServiceShape
>()("t3/continuityMemory/ContinuityMemoryService") {}

interface MemoryItemRow {
  readonly id: string;
  readonly source_ref: string;
  readonly version: number;
  readonly kind: string;
  readonly text: string;
  readonly text_key: string;
  readonly project_id: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly origin_ref: string;
}

interface SyncRow {
  readonly item_id: string;
  readonly backend: MemoryBackendId;
  readonly op: "upsert" | "forget";
  readonly attempts: number;
  readonly source_ref: string;
  readonly version: number;
  readonly supersedes_id: string | null;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly text_key: string;
  readonly project_id: string | null;
  readonly status: "active" | "superseded" | "forgotten";
  readonly created_at: string;
}

const mapRow = (row: MemoryItemRow): LocalMemoryItem => ({
  id: row.id,
  sourceRef: row.source_ref,
  version: row.version,
  kind:
    row.kind === "preference" || row.kind === "decision" || row.kind === "note" ? row.kind : "note",
  text: row.text,
  textKey: row.text_key,
  projectId: row.project_id,
  status:
    row.status === "active" || row.status === "superseded" || row.status === "forgotten"
      ? row.status
      : "active",
  createdAt: row.created_at,
  savedByAgent: !row.origin_ref.startsWith("t3:message:"),
});

export interface ContinuityMemoryOptions {
  readonly extractionWaitTimeoutMs?: number | undefined;
  readonly backendRecallTimeoutMs?: number | undefined;
  readonly backendRecallCooldownMs?: number | undefined;
  readonly recallCacheTtlMs?: number | undefined;
}

export const makeLayer = (
  options: ContinuityMemoryOptions = {},
): Layer.Layer<ContinuityMemoryService, never, SqlClient.SqlClient> =>
  Layer.effect(
    ContinuityMemoryService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectionStore = yield* Effect.serviceOption(ProjectionStoreV2.ProjectionStoreV2);
      const adaptersOpt = yield* Effect.serviceOption(MemoryBackendAdapter.MemoryBackendAdapters);
      const extractorOpt = yield* Effect.serviceOption(MemoryExtractor.MemoryExtractor);
      const serviceScope = yield* Effect.scope;

      const recallCooldownMs = options.backendRecallCooldownMs ?? BACKEND_RECALL_COOLDOWN_MS;
      const recallCacheTtlMs = options.recallCacheTtlMs ?? RECALL_CACHE_TTL_MS;

      const lastTurnByThread = yield* Ref.make(
        new Map<ThreadId, NonNullable<ContinuityMemoryStatus["lastTurn"]>>(),
      );
      const recentEventsRef = yield* Ref.make<ReadonlyArray<ContinuityMemoryDiagnosticEvent>>([]);
      const backendCooldownUntilRef = yield* Ref.make(new Map<MemoryBackendId, number>());
      const recallCacheRef = yield* Ref.make(
        new Map<
          string,
          { readonly expiresAt: number; readonly candidates: ReadonlyArray<RecallCandidate> }
        >(),
      );
      const extractionsSettled = yield* SubscriptionRef.make(0);
      // `rerun` records a trigger that arrived mid-pass; nothing else would wake the sync for it.
      // `done` lets that trigger's caller wait for the pass that covers it.
      const syncState = yield* Ref.make<
        | { readonly phase: "idle" }
        | {
            readonly phase: "running";
            readonly rerun: boolean;
            readonly done: Deferred.Deferred<void>;
          }
      >({ phase: "idle" });

      const clearRecallCache = Ref.set(recallCacheRef, new Map());

      const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

      const readSettings = Effect.gen(function* () {
        if (Option.isNone(serverSettings)) return null;
        return yield* serverSettings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
      });

      const isEnabled = Effect.map(readSettings, (s) => s?.enableContinuityMemory === true);

      const choicesOf = (settings: Effect.Success<typeof readSettings>) =>
        settings?.continuityMemory ?? DEFAULT_CONTINUITY_MEMORY_SETTINGS;
      const extractionWaitMsOf = (settings: Effect.Success<typeof readSettings>) =>
        options.extractionWaitTimeoutMs ?? choicesOf(settings).waitForSavingSeconds * 1000;

      const requireAgentsMayWrite = Effect.gen(function* () {
        if (choicesOf(yield* readSettings).agentsMayWrite) return;
        return yield* new ContinuityMemoryError({
          code: "disabled",
          message:
            "The owner does not let agents change the memory. Nothing was changed; tell the owner what you would save or forget.",
        });
      });

      const isBackendEnabledInSettings = (
        settings: Effect.Success<typeof readSettings>,
        backend: MemoryBackendId,
      ): boolean => {
        const entry = settings?.mcpServers?.[backend];
        return entry?.enabled === true || entry?.onDemand === true;
      };

      const usedBackends = (settings: Effect.Success<typeof readSettings>) =>
        settings?.enableContinuityMemory === true
          ? BACKENDS.filter((backend) => isBackendEnabledInSettings(settings, backend))
          : [];

      const recordDiagnosticEvent = Effect.fn("ContinuityMemoryService.recordDiagnosticEvent")(
        function* (event: Omit<ContinuityMemoryDiagnosticEvent, "id" | "at">) {
          const id = `evt_${yield* randomUuidV4}`;
          const at = yield* nowIso;
          yield* Ref.update(recentEventsRef, (list) =>
            [{ id, at, ...event }, ...list].slice(0, MAX_DIAGNOSTIC_EVENTS),
          );
        },
      );

      const recordLastTurn = (
        threadId: ThreadId,
        turn: NonNullable<ContinuityMemoryStatus["lastTurn"]>,
      ) =>
        Ref.update(lastTurnByThread, (map) => {
          const next = new Map(map);
          if (next.size > 200) {
            const oldestKey = next.keys().next().value;
            if (oldestKey !== undefined) next.delete(oldestKey);
          }
          next.set(threadId, turn);
          return next;
        });

      const listAllLocalItems = sql<MemoryItemRow>`
        SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
        FROM memory_items
        ORDER BY created_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapRow)),
        Effect.mapError(
          (cause) =>
            new ContinuityMemoryError({
              code: "storage_error",
              message: "Failed to read memory_items.",
              cause,
            }),
        ),
      );

      const listActive: ContinuityMemoryServiceShape["listActive"] = Effect.fn(
        "ContinuityMemoryService.listActive",
      )(function* () {
        const rows = yield* sql<MemoryItemRow>`
          SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
          FROM memory_items
          WHERE status = 'active'
          ORDER BY created_at DESC
        `.pipe(
          Effect.mapError(
            (cause) =>
              new ContinuityMemoryError({
                code: "storage_error",
                message: "Failed to list active memory items.",
                cause,
              }),
          ),
        );
        return rows.map(mapRow);
      });

      /** Answers whether it arrived. */
      const syncOneRow = Effect.fn("ContinuityMemoryService.syncOneRow")(function* (row: SyncRow) {
        if (Option.isNone(adaptersOpt)) return false;
        const adapter = adaptersOpt.value.all.find((a) => a.backend === row.backend);
        if (adapter === undefined) return false;
        // The owner can switch the service off while the rest of the batch waits its turn.
        if (!usedBackends(yield* readSettings).includes(row.backend)) return false;
        const item: LocalMemoryItem = {
          id: row.item_id,
          sourceRef: row.source_ref,
          version: row.version,
          kind: row.kind,
          text: row.text,
          textKey: row.text_key,
          projectId: row.project_id,
          status: row.status,
          createdAt: row.created_at,
        };

        let supersedesRemoteId: string | null = null;
        if (row.op === "upsert" && row.supersedes_id !== null && row.backend === "lobu") {
          const predRows = yield* sql<{
            readonly state: string;
            readonly remote_id: string | null;
          }>`
            SELECT state, remote_id
            FROM memory_sync
            WHERE item_id = ${row.supersedes_id} AND backend = 'lobu' AND op = 'upsert'
            LIMIT 1
          `.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("ContinuityMemory failed to read predecessor sync row", {
                itemId: row.item_id,
                supersedesId: row.supersedes_id,
                cause,
              }),
            ),
            Effect.orElseSucceed(() => []),
          );
          const pred = predRows[0];
          if (pred !== undefined && pred.state === "pending") {
            // Defer until predecessor completes so supersedes_event_id stays ordered.
            return false;
          }
          supersedesRemoteId = pred?.remote_id ?? null;
        }

        let targetRemoteId: string | null = null;
        if (row.op === "forget") {
          // Target the newest version that reached the backend; a newer one may have been
          // forgotten before it synced.
          const prev = yield* sql<{ readonly remote_id: string | null }>`
            SELECT ms.remote_id
            FROM memory_sync ms
            JOIN memory_items mi ON mi.id = ms.item_id
            WHERE mi.source_ref = ${row.source_ref}
              AND ms.backend = ${row.backend}
              AND ms.op = 'upsert'
              AND ms.state = 'done'
              AND ms.remote_id IS NOT NULL
            ORDER BY mi.version DESC
            LIMIT 1
          `.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("ContinuityMemory failed to read prior remote_id for forget", {
                itemId: row.item_id,
                backend: row.backend,
                cause,
              }),
            ),
            Effect.orElseSucceed(() => []),
          );
          targetRemoteId = prev[0]?.remote_id ?? null;
        }

        if (row.op === "upsert") {
          // Never upload a memory the owner forgot before it synced. Re-read: `row` is a batch
          // snapshot, and a forget may have landed while this row waited its turn.
          const current = yield* sql<{ readonly status: string }>`
            SELECT status FROM memory_items WHERE id = ${row.item_id}
          `.pipe(Effect.orElseSucceed(() => []));
          const status = current[0]?.status;
          if (status === undefined) return false;
          if (status === "forgotten") {
            yield* sql`
              DELETE FROM memory_sync
              WHERE item_id = ${row.item_id} AND backend = ${row.backend} AND op = 'upsert'
            `.pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("ContinuityMemory failed to drop forgotten pending upsert", {
                  itemId: row.item_id,
                  backend: row.backend,
                  cause,
                }),
              ),
              Effect.ignore,
            );
            return false;
          }
        }

        const attemptResult = yield* (
          row.op === "forget"
            ? adapter.forget(item, targetRemoteId).pipe(Effect.as(targetRemoteId))
            : adapter.upsert(item, supersedesRemoteId).pipe(Effect.map((res) => res.remoteId))
        ).pipe(Effect.result);

        const ts = yield* nowIso;
        if (attemptResult._tag === "Success") {
          yield* sql`
            UPDATE memory_sync
            SET state = 'done',
                remote_id = ${attemptResult.success},
                last_error = NULL,
                updated_at = ${ts}
            WHERE item_id = ${row.item_id} AND backend = ${row.backend} AND op = ${row.op}
          `.pipe(Effect.ignore);
          if (row.op === "upsert") {
            // A forget that landed mid-upload deleted this row. Record the upload and queue its forget.
            const current = yield* sql<{ readonly status: string }>`
              SELECT status FROM memory_items WHERE id = ${row.item_id}
            `.pipe(Effect.orElseSucceed(() => []));
            if (current[0]?.status === "forgotten") {
              yield* sql`
                INSERT OR REPLACE INTO memory_sync (
                  item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
                )
                VALUES (${row.item_id}, ${row.backend}, 'upsert', 'done', 0, ${attemptResult.success}, NULL, ${ts}, ${ts})
              `.pipe(Effect.ignore);
              yield* sql`
                INSERT OR IGNORE INTO memory_sync (
                  item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
                )
                VALUES (${row.item_id}, ${row.backend}, 'forget', 'pending', 0, NULL, NULL, ${ts}, ${ts})
              `.pipe(Effect.ignore);
            }
          }
        } else {
          const nextAttempts = row.attempts + 1;
          const nextState = nextAttempts >= MAX_SYNC_ATTEMPTS ? "failed" : "pending";
          const delaySec = Math.min(2 ** nextAttempts, 300);
          const nextAttemptIso = DateTime.formatIso(
            DateTime.addDuration(yield* DateTime.now, Duration.seconds(delaySec)),
          );
          yield* sql`
            UPDATE memory_sync
            SET state = ${nextState},
                attempts = ${nextAttempts},
                last_error = ${attemptResult.failure.message.slice(0, 300)},
                next_attempt_at = ${nextAttemptIso},
                updated_at = ${ts}
            WHERE item_id = ${row.item_id} AND backend = ${row.backend} AND op = ${row.op}
          `.pipe(Effect.ignore);
        }
        return attemptResult._tag === "Success";
      });

      const syncPending: ContinuityMemoryServiceShape["syncPending"] = Effect.fn(
        "ContinuityMemoryService.syncPending",
      )(function* () {
        if (Option.isNone(adaptersOpt) || adaptersOpt.value.all.length === 0) return;
        if (!(yield* isEnabled)) return;
        const done = yield* Deferred.make<void>();
        const inFlight = yield* Ref.modify(syncState, (state) =>
          state.phase === "idle"
            ? [undefined, { phase: "running" as const, rerun: false, done }]
            : [state.done, { ...state, rerun: true }],
        );
        if (inFlight !== undefined) return yield* Deferred.await(inFlight);
        /** Answers whether there may be more to send, to a service that takes it. */
        const syncBackend = Effect.fnUntraced(function* (backend: MemoryBackendId) {
          const ts = yield* nowIso;
          const due = yield* sql<SyncRow>`
            SELECT
              ms.item_id,
              ms.backend,
              ms.op,
              ms.attempts,
              mi.source_ref,
              mi.version,
              mi.supersedes_id,
              mi.kind,
              mi.text,
              mi.text_key,
              mi.project_id,
              mi.status,
              mi.created_at
            FROM memory_sync ms
            JOIN memory_items mi ON mi.id = ms.item_id
            WHERE ms.state = 'pending' AND ms.next_attempt_at <= ${ts}
              AND ms.backend = ${backend}
            ORDER BY mi.created_at ASC, mi.version ASC
            LIMIT ${SYNC_BATCH}
          `.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("ContinuityMemory failed to query pending memory_sync rows", {
                cause,
              }),
            ),
            Effect.orElseSucceed(() => []),
          );
          const arrived = yield* Effect.forEach(due, syncOneRow);
          return due.length === SYNC_BATCH && arrived.includes(true);
        });
        // Each service has a line of its own, so one that is away does not hold up the other.
        const syncPass = Effect.gen(function* () {
          yield* Effect.forEach(
            usedBackends(yield* readSettings),
            (backend) =>
              Effect.repeat(syncBackend(backend), {
                while: (more) => more,
                times: MAX_SYNC_PASSES,
              }),
            { concurrency: "unbounded", discard: true },
          );
        });
        const finishPass = Ref.modify(syncState, (state) =>
          state.phase === "running" && state.rerun
            ? [true, { ...state, rerun: false }]
            : [false, { phase: "idle" as const }],
        );
        yield* Effect.gen(function* () {
          do yield* syncPass;
          while (yield* finishPass);
        }).pipe(
          Effect.onError(() => Ref.set(syncState, { phase: "idle" })),
          Effect.ensuring(Deferred.succeed(done, undefined)),
        );
      });

      const triggerBackgroundSync = syncPending().pipe(
        Effect.ignore,
        Effect.forkIn(serviceScope),
        Effect.asVoid,
      );

      const enqueueSyncRows = (itemId: string, op: "upsert" | "forget", ts: string) =>
        Effect.forEach(
          BACKENDS,
          (backend) =>
            sql`
              INSERT OR IGNORE INTO memory_sync (
                item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
              )
              VALUES (${itemId}, ${backend}, ${op}, 'pending', 0, NULL, NULL, ${ts}, ${ts})
            `,
          { discard: true },
        );

      const remember: ContinuityMemoryServiceShape["remember"] = Effect.fn(
        "ContinuityMemoryService.remember",
      )(function* (input) {
        if (!(yield* isEnabled)) {
          return yield* new ContinuityMemoryError({
            code: "disabled",
            message: "Continuity memory is disabled in Settings.",
          });
        }
        if (input.byAgent) yield* requireAgentsMayWrite;
        const cleaned = input.text.trim();
        if (cleaned.length === 0 || cleaned.length > 2_000) {
          return yield* new ContinuityMemoryError({
            code: "invalid_input",
            message: "Memory text must be between 1 and 2,000 characters.",
          });
        }
        const kind: MemoryKind = input.kind ?? "note";
        const textKey = normalizeMemoryTextKey(cleaned);
        const ts = yield* nowIso;

        const saved = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              // Idempotency guard for message-derived extractions
              if (input.originRef.startsWith("t3:message:")) {
                const dup = yield* sql<MemoryItemRow>`
                  SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
                  FROM memory_items
                  WHERE origin_ref = ${input.originRef} AND text_key = ${textKey}
                  LIMIT 1
                `;
                if (dup[0] !== undefined) return mapRow(dup[0]);
              }

              let sourceRef = input.sourceRef?.trim() || null;
              let version = 1;
              let supersedesId: string | null = null;

              if (sourceRef !== null) {
                const existing = yield* sql<MemoryItemRow>`
                  SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
                  FROM memory_items
                  WHERE (source_ref = ${sourceRef} OR id = ${sourceRef}) AND status = 'active'
                  ORDER BY version DESC
                  LIMIT 1
                `;
                const prev = existing[0];
                if (prev !== undefined) {
                  sourceRef = prev.source_ref;
                  version = prev.version + 1;
                  supersedesId = prev.id;
                  yield* sql`
                    UPDATE memory_items
                    SET status = 'superseded'
                    WHERE id = ${prev.id}
                  `;
                }
              }

              const id = `mem_${yield* randomUuidV4}`;
              const finalSourceRef = sourceRef ?? `t3:memory:${id}`;

              yield* sql`
                INSERT INTO memory_items (
                  id, source_ref, version, supersedes_id, kind, text, text_key, origin_ref, project_id, status, created_at
                )
                VALUES (
                  ${id},
                  ${finalSourceRef},
                  ${version},
                  ${supersedesId},
                  ${kind},
                  ${cleaned},
                  ${textKey},
                  ${input.originRef},
                  ${input.projectId},
                  'active',
                  ${ts}
                )
              `;
              yield* enqueueSyncRows(id, "upsert", ts);
              return {
                id,
                sourceRef: finalSourceRef,
                version,
                kind,
                text: cleaned,
                textKey,
                projectId: input.projectId,
                status: "active" as const,
                createdAt: ts,
              };
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new ContinuityMemoryError({
                  code: "storage_error",
                  message: "Failed to persist memory item.",
                  cause,
                }),
            ),
          );

        yield* clearRecallCache;
        yield* triggerBackgroundSync;
        return saved;
      });

      const forget: ContinuityMemoryServiceShape["forget"] = Effect.fn(
        "ContinuityMemoryService.forget",
      )(function* (input) {
        if (input.byAgent) yield* requireAgentsMayWrite;
        const key = input.idOrSourceRef.trim();
        if (key.length === 0) {
          return yield* new ContinuityMemoryError({
            code: "invalid_input",
            message: "idOrSourceRef must not be empty.",
          });
        }
        const ts = yield* nowIso;
        const result = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const exact = yield* sql<MemoryItemRow>`
                SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
                FROM memory_items
                WHERE id = ${key} OR source_ref = ${key}
                ORDER BY version DESC
                LIMIT 1
              `;
              let row = exact[0];
              if (row === undefined && SAFE_MEMORY_ID_PREFIX_RE.test(key)) {
                // Allow unambiguous mem_<hex> prefixes (shown in injected memory tags) without LIKE wildcards.
                const prefixed = yield* sql<MemoryItemRow>`
                  SELECT id, source_ref, version, kind, text, text_key, project_id, status, created_at, origin_ref
                  FROM memory_items
                  WHERE instr(id, ${key}) = 1
                  ORDER BY version DESC
                  LIMIT 20
                `;
                const distinctSources = new Set(prefixed.map((candidate) => candidate.source_ref));
                if (distinctSources.size > 1) {
                  return yield* new ContinuityMemoryError({
                    code: "invalid_input",
                    message:
                      "Ambiguous memory id prefix; provide the full memory id or source_ref.",
                  });
                }
                row = prefixed[0];
              }
              if (row === undefined) {
                return { forgotten: false, sourceRef: null };
              }
              yield* sql`
                UPDATE memory_items
                SET status = 'forgotten'
                WHERE source_ref = ${row.source_ref}
              `;
              // Cancel any unsent upserts for this lineage so forgotten text is never uploaded.
              yield* sql`
                DELETE FROM memory_sync
                WHERE op = 'upsert'
                  AND state = 'pending'
                  AND item_id IN (
                    SELECT id FROM memory_items WHERE source_ref = ${row.source_ref}
                  )
              `;
              const syncedBackends = yield* sql<{ readonly backend: MemoryBackendId }>`
                SELECT DISTINCT backend
                FROM memory_sync
                WHERE op = 'upsert'
                  AND state = 'done'
                  AND item_id IN (
                    SELECT id FROM memory_items WHERE source_ref = ${row.source_ref}
                  )
              `;
              for (const { backend } of syncedBackends) {
                yield* sql`
                  INSERT OR IGNORE INTO memory_sync (
                    item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
                  )
                  VALUES (${row.id}, ${backend}, 'forget', 'pending', 0, NULL, NULL, ${ts}, ${ts})
                `;
              }
              return { forgotten: true, sourceRef: row.source_ref };
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              isContinuityMemoryError(cause)
                ? cause
                : new ContinuityMemoryError({
                    code: "storage_error",
                    message: "Failed to forget memory item.",
                    cause,
                  }),
            ),
          );

        if (result.forgotten) {
          yield* clearRecallCache;
          yield* triggerBackgroundSync;
        }
        return result;
      });

      const hasPendingOwnerExtraction = Effect.fn("ContinuityMemoryService.hasPendingExtraction")(
        function* (
          excludeCommandId: CommandId | undefined,
          excludeMessageId: MessageId | undefined,
        ) {
          const rows = yield* sql<{
            readonly command_id: string;
            readonly payload_json: string;
          }>`
            SELECT command_id, payload_json
            FROM orchestration_v2_effect_outbox
            WHERE effect_type = 'memory.extract'
              AND (status = 'running' OR (status = 'pending' AND attempt_count = 0))
          `.pipe(Effect.orElseSucceed(() => []));
          return rows.some((row) => {
            if (excludeCommandId !== undefined && row.command_id === excludeCommandId) return false;
            if (
              excludeMessageId !== undefined &&
              row.payload_json.includes(`"messageId":"${excludeMessageId}"`)
            ) {
              return false;
            }
            return true;
          });
        },
      );

      const waitForInflightExtraction = Effect.fn("ContinuityMemoryService.waitForExtraction")(
        function* (
          excludeCommandId: CommandId | undefined,
          excludeMessageId: MessageId | undefined,
          waitMs: number,
        ) {
          const pending = yield* hasPendingOwnerExtraction(excludeCommandId, excludeMessageId);
          if (!pending) return true;
          const waiter = SubscriptionRef.changes(extractionsSettled).pipe(
            Stream.mapEffect(() => hasPendingOwnerExtraction(excludeCommandId, excludeMessageId)),
            Stream.filter((stillPending) => !stillPending),
            Stream.take(1),
            Stream.runDrain,
          );
          const outcome = yield* waiter.pipe(Effect.timeoutOption(Duration.millis(waitMs)));
          return Option.isSome(outcome);
        },
      );

      const disabledTurn = (
        threadId: ThreadId,
        reason: NonNullable<MemoryTurnContext["reason"]>,
      ) => {
        const res: MemoryTurnContext = {
          status: "disabled",
          reason,
          failedBackends: [],
          injectedIds: [],
          bytes: 0,
        };
        return recordLastTurn(threadId, res).pipe(Effect.as(res));
      };

      const recallRemote = Effect.fn("ContinuityMemoryService.recallRemote")(function* (input: {
        readonly queryText: string;
        readonly currentSettings: Effect.Success<typeof readSettings>;
      }) {
        const remoteAdapters = (Option.isSome(adaptersOpt) ? adaptersOpt.value.all : []).filter(
          (adapter) => isBackendEnabledInSettings(input.currentSettings, adapter.backend),
        );
        const failedBackends: MemoryBackendId[] = [];
        const failureReasons: string[] = [];
        const candidates: RecallCandidate[] = [];

        const recallTimeoutMs =
          options.backendRecallTimeoutMs ??
          choicesOf(input.currentSettings).waitForServicesSeconds * 1000;
        if (remoteAdapters.length === 0 || input.queryText.length === 0) {
          return { candidates, failedBackends, failureReasons };
        }

        const recallNow = yield* Clock.currentTimeMillis;
        const normalizedCacheQuery = normalizeMemoryTextKey(input.queryText).slice(0, 200);
        const cooldownMap = yield* Ref.get(backendCooldownUntilRef);
        const cacheMap = yield* Ref.get(recallCacheRef);
        const adaptersToQuery: Array<MemoryBackendAdapter.MemoryBackendAdapter> = [];

        for (const adapter of remoteAdapters) {
          const cacheKey = `${adapter.backend}:${normalizedCacheQuery}`;
          const cached = recallCacheTtlMs > 0 ? cacheMap.get(cacheKey) : undefined;
          if (cached !== undefined && cached.expiresAt > recallNow) {
            candidates.push(...cached.candidates);
            continue;
          }
          const cooldownUntil = recallCooldownMs > 0 ? cooldownMap.get(adapter.backend) : undefined;
          if (cooldownUntil !== undefined && cooldownUntil > recallNow) {
            const remainingSec = Math.max(1, Math.ceil((cooldownUntil - recallNow) / 1_000));
            failedBackends.push(adapter.backend);
            failureReasons.push(`${adapter.backend}: cooldown (${remainingSec}s)`);
            continue;
          }
          adaptersToQuery.push(adapter);
        }

        if (adaptersToQuery.length === 0) {
          return { candidates, failedBackends, failureReasons };
        }

        const results = yield* Effect.forEach(
          adaptersToQuery,
          (adapter) =>
            adapter.recall(input.queryText, 8).pipe(
              Effect.timeoutOption(Duration.millis(recallTimeoutMs)),
              Effect.result,
              Effect.map((outcome) => ({ backend: adapter.backend, outcome })),
            ),
          { concurrency: "unbounded" },
        );
        const finishedNow = yield* Clock.currentTimeMillis;
        for (const { backend, outcome } of results) {
          const failureReason =
            outcome._tag === "Failure"
              ? `${backend}: ${outcome.failure.message.slice(0, 120)}`
              : Option.isNone(outcome.success)
                ? `${backend}: timeout (${recallTimeoutMs}ms)`
                : null;
          if (failureReason !== null) {
            failedBackends.push(backend);
            failureReasons.push(failureReason);
            if (recallCooldownMs > 0) {
              yield* Ref.update(backendCooldownUntilRef, (prev) => {
                const next = new Map(prev);
                next.set(backend, finishedNow + recallCooldownMs);
                return next;
              });
            }
            continue;
          }
          if (outcome._tag !== "Success" || Option.isNone(outcome.success)) continue;
          const backendCandidates = outcome.success.value;
          candidates.push(...backendCandidates);
          if (recallCooldownMs > 0) {
            yield* Ref.update(backendCooldownUntilRef, (prev) => {
              if (!prev.has(backend)) return prev;
              const next = new Map(prev);
              next.delete(backend);
              return next;
            });
          }
          if (recallCacheTtlMs > 0) {
            const cacheKey = `${backend}:${normalizedCacheQuery}`;
            yield* Ref.update(recallCacheRef, (prev) => {
              const next = new Map(prev);
              if (next.size >= MAX_RECALL_CACHE_ENTRIES) {
                const oldest = next.keys().next().value;
                if (oldest !== undefined) next.delete(oldest);
              }
              next.set(cacheKey, {
                expiresAt: finishedNow + recallCacheTtlMs,
                candidates: backendCandidates,
              });
              return next;
            });
          }
        }
        return { candidates, failedBackends, failureReasons };
      });

      const contextForTurn: ContinuityMemoryServiceShape["contextForTurn"] = Effect.fn(
        "ContinuityMemoryService.contextForTurn",
      )(function* (input) {
        const startedAt = yield* Clock.currentTimeMillis;
        const currentSettings = yield* readSettings;
        if (currentSettings?.enableContinuityMemory !== true) {
          return yield* disabledTurn(input.threadId, "flag_off");
        }

        const resolvedThread =
          input.thread ??
          (Option.isSome(projectionStore)
            ? yield* projectionStore.value
                .getThread(input.threadId)
                .pipe(Effect.orElseSucceed(() => undefined))
            : undefined);

        if (
          input.hasGuestContext === true ||
          (resolvedThread?.guestShare !== undefined && resolvedThread?.guestShare !== null)
        ) {
          return yield* disabledTurn(input.threadId, "guest");
        }

        if (isGuestOrSubagentThread(resolvedThread)) {
          return yield* disabledTurn(input.threadId, "subagent");
        }

        const choices = choicesOf(currentSettings);
        if (choices.recall === "never" || (choices.recall === "first" && !input.first)) {
          return yield* disabledTurn(input.threadId, "not_asked");
        }

        const extractionWaitMs = extractionWaitMsOf(currentSettings);
        let timedOutExtraction = false;
        if (input.waitForExtraction) {
          const settled = yield* waitForInflightExtraction(
            input.commandId,
            input.messageId,
            extractionWaitMs,
          );
          if (!settled) timedOutExtraction = true;
        }

        const queryText = (() => {
          const cleaned = sanitizeOwnerMessageText(input.text);
          if (cleaned.length > 0 && !cleaned.startsWith("/") && !cleaned.startsWith("$")) {
            return cleaned;
          }
          return resolvedThread?.title?.trim() ?? "";
        })();
        const currentProjectId = resolvedThread?.projectId ?? null;

        const allLocal = yield* listAllLocalItems.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("ContinuityMemory failed to read local memory_items on turn", {
              cause,
            }),
          ),
          Effect.orElseSucceed(() => []),
        );
        const activeLocal = allLocal.filter((item) => item.status === "active");
        const localCandidates = selectLocalRecallCandidates({
          activeLocal,
          queryTokens: tokenizeForMatch(queryText),
          currentProjectId,
        });

        const {
          candidates: remoteCandidates,
          failedBackends,
          failureReasons,
        } = yield* recallRemote({ queryText, currentSettings });

        const fused = fuseMemoryCandidates({
          candidates: [...localCandidates, ...remoteCandidates],
          localItems: allLocal,
          currentProjectId,
        });

        const formatted = formatMemoryContextBlock(fused, {
          maxItems: choices.maxItems ?? undefined,
        });
        const injectedIds = formatted.included.map((i) => i.id ?? i.sourceRef ?? i.key);
        const status: MemoryTurnStatus =
          failedBackends.length > 0 || timedOutExtraction
            ? "partial_failure"
            : formatted.included.length > 0
              ? "injected"
              : "no_match";

        const updatedAt = yield* nowIso;
        const res: MemoryTurnContext = {
          status,
          failedBackends,
          injectedIds,
          bytes: formatted.bytes,
          ...(formatted.text.length > 0
            ? {
                entry: {
                  key: CONTINUITY_APP_CONTEXT_KEY,
                  text: formatted.text,
                  updatedAt,
                },
              }
            : {}),
        };
        yield* recordLastTurn(input.threadId, {
          status: res.status,
          failedBackends: res.failedBackends,
          injectedIds: res.injectedIds,
          bytes: res.bytes,
        });
        const sourceCounts = new Map<string, number>();
        for (const item of formatted.included) {
          for (const backend of item.backends) {
            sourceCounts.set(backend, (sourceCounts.get(backend) ?? 0) + 1);
          }
        }
        const sourceSummary = [...sourceCounts.entries()].map(([k, v]) => `${k}:${v}`).join(", ");
        const detailParts: string[] = [];
        if (formatted.included.length > 0) {
          detailParts.push(
            `${formatted.included.length} item${formatted.included.length === 1 ? "" : "s"} (${formatted.bytes} B)${sourceSummary ? ` · ${sourceSummary}` : ""}`,
          );
        } else {
          detailParts.push("No matching memories");
        }
        if (timedOutExtraction) {
          detailParts.push(`extraction wait timed out (${extractionWaitMs}ms)`);
        }
        if (failureReasons.length > 0) {
          detailParts.push(failureReasons.join("; "));
        }
        yield* recordDiagnosticEvent({
          kind: "recall",
          status: res.status,
          durationMs: Math.max(0, (yield* Clock.currentTimeMillis) - startedAt),
          itemCount: formatted.included.length,
          bytes: formatted.bytes,
          failedBackends: res.failedBackends,
          model: null,
          detail: detailParts.join(" · "),
        });
        return res;
      });

      const recallForRouting: ContinuityMemoryServiceShape["recallForRouting"] = Effect.fn(
        "ContinuityMemoryService.recallForRouting",
      )(function* (input) {
        const currentSettings = yield* readSettings;
        if (currentSettings?.enableContinuityMemory !== true) return "";
        const queryText = sanitizeOwnerMessageText(input.text);
        if (queryText.length === 0) return "";
        const allLocal = yield* listAllLocalItems.pipe(Effect.orElseSucceed(() => []));
        const localCandidates = selectLocalRecallCandidates({
          activeLocal: allLocal.filter((item) => item.status === "active"),
          queryTokens: tokenizeForMatch(queryText),
          currentProjectId: input.projectId,
        });
        const { candidates: remoteCandidates } = yield* recallRemote({
          queryText,
          currentSettings,
        });
        const fused = fuseMemoryCandidates({
          candidates: [...localCandidates, ...remoteCandidates],
          localItems: allLocal,
          currentProjectId: input.projectId,
        });
        const { maxItems } = choicesOf(currentSettings);
        return formatMemoryContextBlock(fused, { maxItems: maxItems ?? undefined }).text;
      });

      const extract: ContinuityMemoryServiceShape["extract"] = Effect.fn(
        "ContinuityMemoryService.extract",
      )(function* (input) {
        const settle = SubscriptionRef.update(extractionsSettled, (n) => n + 1);
        yield* Effect.gen(function* () {
          const settings = yield* readSettings;
          const { fromMessages, kinds, never } = choicesOf(settings);
          if (settings?.enableContinuityMemory !== true || !fromMessages) return;
          if (Option.isNone(projectionStore) || Option.isNone(extractorOpt)) return;

          const thread = yield* projectionStore.value
            .getThread(input.threadId)
            .pipe(Effect.orElseSucceed(() => undefined));
          const messagesById = yield* projectionStore.value
            .getMessagesById(input.threadId, [input.messageId])
            .pipe(Effect.orElseSucceed(() => new Map()));
          const message = messagesById.get(input.messageId);
          if (thread === undefined || message === undefined) return;
          if (!isPersistedOwnerMessage(message, thread)) return;

          const originRef = `t3:message:${message.id}`;
          const alreadyExtracted = yield* sql<{ readonly cnt: number }>`
            SELECT count(*) AS cnt FROM memory_items WHERE origin_ref = ${originRef}
          `.pipe(Effect.orElseSucceed(() => []));
          if (Number(alreadyExtracted[0]?.cnt ?? 0) > 0) return;

          const cleaned = sanitizeOwnerMessageText(message.text);
          if (cleaned.length === 0) return;

          const activeItems = memoriesNearMessage(yield* listActive(), cleaned);
          const extractStartedAt = yield* Clock.currentTimeMillis;
          const extractOutcome = yield* extractorOpt.value
            .extract({
              messageText: cleaned,
              activeItems,
              kinds,
              never,
              cwd: process.cwd(),
            })
            .pipe(Effect.result);

          if (extractOutcome._tag === "Failure") {
            const err = new ContinuityMemoryError({
              code: "extraction_error",
              message: extractOutcome.failure.message,
              cause: extractOutcome.failure,
            });
            yield* recordDiagnosticEvent({
              kind: "extract",
              status: "error",
              durationMs: Math.max(0, (yield* Clock.currentTimeMillis) - extractStartedAt),
              itemCount: 0,
              bytes: 0,
              failedBackends: [],
              model: extractOutcome.failure.model ?? null,
              detail: extractOutcome.failure.message.slice(0, 200),
            });
            return yield* err;
          }
          const ops = extractOutcome.success.ops;
          const executedModel = extractOutcome.success.model;

          // Re-check guest share before committing extracted memories.
          const latestThread = yield* projectionStore.value
            .getThread(input.threadId)
            .pipe(Effect.orElseSucceed(() => thread));
          if (isGuestOrSubagentThread(latestThread)) return;

          const activeById = new Map(activeItems.map((item) => [item.id, item]));
          let appliedCount = 0;
          const appliedSummaries: string[] = [];
          for (const op of ops) {
            if (op.op === "forget") {
              if (op.targetId && activeById.has(op.targetId)) {
                yield* forget({ idOrSourceRef: op.targetId }).pipe(Effect.ignore);
                appliedCount += 1;
                appliedSummaries.push(`forget ${op.kind}`);
              }
              continue;
            }
            const text = op.text.trim();
            if (text.length === 0) continue;
            const target = op.targetId ? activeById.get(op.targetId) : undefined;
            const revises = op.op === "revise" && target !== undefined;
            if (!revises && !kinds.includes(op.kind)) continue;
            yield* remember({
              text,
              kind: op.kind,
              originRef,
              projectId: latestThread?.projectId ?? null,
              ...(revises ? { sourceRef: target.sourceRef } : {}),
            }).pipe(Effect.ignore);
            appliedCount += 1;
            appliedSummaries.push(`${op.op} ${op.kind}`);
          }
          yield* recordDiagnosticEvent({
            kind: "extract",
            status: appliedCount > 0 ? "extracted" : "no_ops",
            durationMs: Math.max(0, (yield* Clock.currentTimeMillis) - extractStartedAt),
            itemCount: appliedCount,
            bytes: 0,
            failedBackends: [],
            model: executedModel,
            detail:
              appliedCount > 0
                ? appliedSummaries.slice(0, 4).join(", ")
                : "No durable preferences or decisions",
          });
        }).pipe(Effect.ensuring(settle));
      });

      const status: ContinuityMemoryServiceShape["status"] = Effect.fn(
        "ContinuityMemoryService.status",
      )(function* (threadId) {
        const enabled = yield* isEnabled;
        const activeRows = yield* sql<{ readonly cnt: number }>`
          SELECT count(*) AS cnt FROM memory_items WHERE status = 'active'
        `.pipe(
          Effect.mapError(
            (cause) =>
              new ContinuityMemoryError({
                code: "storage_error",
                message: "Failed to count active memory items.",
                cause,
              }),
          ),
        );
        const syncRows = yield* sql<{
          readonly backend: MemoryBackendId;
          readonly state: "pending" | "done" | "failed";
          readonly cnt: number;
          readonly last_error: string | null;
        }>`
          SELECT backend, state, count(*) AS cnt, max(last_error) AS last_error
          FROM memory_sync
          GROUP BY backend, state
        `.pipe(
          Effect.mapError(
            (cause) =>
              new ContinuityMemoryError({
                code: "storage_error",
                message: "Failed to query memory_sync status.",
                cause,
              }),
          ),
        );

        const emptySummary = (): MemoryBackendSyncSummary => ({
          pending: 0,
          done: 0,
          failed: 0,
          lastError: null,
        });
        const backends: Record<MemoryBackendId, MemoryBackendSyncSummary> = {
          honcho: emptySummary(),
          lobu: emptySummary(),
        };
        for (const row of syncRows) {
          const cur = backends[row.backend];
          backends[row.backend] = {
            ...cur,
            [row.state]: Number(row.cnt),
            lastError: row.last_error ?? cur.lastError,
          };
        }
        const map = yield* Ref.get(lastTurnByThread);
        const lastTurn = threadId !== null ? (map.get(threadId) ?? null) : null;
        return {
          enabled,
          activeCount: Number(activeRows[0]?.cnt ?? 0),
          lastTurn,
          backends,
        };
      });

      const diagnostics: ContinuityMemoryServiceShape["diagnostics"] = Effect.fn(
        "ContinuityMemoryService.diagnostics",
      )(function* () {
        const [summary, currentSettings, active, recentEvents] = yield* Effect.all([
          status(null),
          readSettings,
          listActive(),
          Ref.get(recentEventsRef),
        ]);
        const pinnedModel = currentSettings?.continuityMemoryExtractionModelSelection ?? null;
        return {
          enabled: summary.enabled,
          activeCount: summary.activeCount,
          extractionModel:
            pinnedModel !== null ? `${pinnedModel.instanceId}/${pinnedModel.model}` : null,
          backends: summary.backends,
          activeItems: active.slice(0, MAX_DIAGNOSTIC_ACTIVE_ITEMS).map((item) => ({
            id: item.id,
            kind: item.kind,
            text: item.text,
            createdAt: item.createdAt,
          })),
          recentEvents,
        };
      });

      // A copy is given up after a few tries, and a service can be away for longer than they take.
      yield* sql`
        UPDATE memory_sync SET state = 'pending', attempts = 0 WHERE state = 'failed'
      `.pipe(Effect.ignore);
      // Kick off initial sync drain once at service startup for any pending rows.
      yield* triggerBackgroundSync;
      // What waited for a service leaves when it is switched on, and not only with the next fact.
      if (Option.isSome(serverSettings)) {
        yield* serverSettings.value.streamChanges.pipe(
          Stream.map((settings) => usedBackends(settings).join()),
          Stream.changes,
          Stream.runForEach((used) => (used ? syncPending() : Effect.void)),
          Effect.forkIn(serviceScope),
        );
      }

      return ContinuityMemoryService.of({
        contextForTurn,
        recallForRouting,
        remember,
        forget,
        listActive,
        status,
        diagnostics,
        extract,
        syncPending,
      });
    }),
  );

export const layer = makeLayer();

export const layerDisabled: Layer.Layer<ContinuityMemoryService> = Layer.succeed(
  ContinuityMemoryService,
  {
    contextForTurn: Effect.fn("ContinuityMemoryService.contextForTurnDisabled")(function* () {
      yield* Effect.void;
      return {
        status: "disabled" as const,
        reason: "flag_off" as const,
        failedBackends: [],
        injectedIds: [],
        bytes: 0,
      };
    }),
    recallForRouting: Effect.fn("ContinuityMemoryService.recallForRoutingDisabled")(function* () {
      yield* Effect.void;
      return "";
    }),
    remember: Effect.fn("ContinuityMemoryService.rememberDisabled")(function* () {
      return yield* new ContinuityMemoryError({
        code: "storage_error",
        message: "Continuity memory service is disabled.",
      });
    }),
    forget: Effect.fn("ContinuityMemoryService.forgetDisabled")(function* () {
      yield* Effect.void;
      return { forgotten: false, sourceRef: null };
    }),
    listActive: Effect.fn("ContinuityMemoryService.listActiveDisabled")(function* () {
      yield* Effect.void;
      return [];
    }),
    status: Effect.fn("ContinuityMemoryService.statusDisabled")(function* () {
      yield* Effect.void;
      return {
        enabled: false,
        activeCount: 0,
        lastTurn: null,
        backends: {
          honcho: { pending: 0, done: 0, failed: 0, lastError: null },
          lobu: { pending: 0, done: 0, failed: 0, lastError: null },
        },
      };
    }),
    diagnostics: Effect.fn("ContinuityMemoryService.diagnosticsDisabled")(function* () {
      yield* Effect.void;
      return {
        enabled: false,
        activeCount: 0,
        extractionModel: null,
        backends: {
          honcho: { pending: 0, done: 0, failed: 0, lastError: null },
          lobu: { pending: 0, done: 0, failed: 0, lastError: null },
        },
        activeItems: [],
        recentEvents: [],
      };
    }),
    extract: Effect.fn("ContinuityMemoryService.extractDisabled")(function* () {
      yield* Effect.void;
    }),
    syncPending: Effect.fn("ContinuityMemoryService.syncPendingDisabled")(function* () {
      yield* Effect.void;
    }),
  },
);
