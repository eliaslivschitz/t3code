import { it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ContinuityMemorySettingsPatch } from "@t3tools/contracts/continuityMemory";
import { ServerSettings } from "@t3tools/contracts/settings";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { ExternalMcpConnection } from "../mcp/ExternalMcpClient.ts";
import * as OnDemandMcpServers from "../mcp/OnDemandMcpServers.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ContinuityMemoryService from "./ContinuityMemoryService.ts";
import * as MemoryBackendAdapter from "./MemoryBackendAdapter.ts";
import * as MemoryExtractor from "./MemoryExtractor.ts";

const decodeServerSettings = Schema.decodeSync(ServerSettings);

const makeSettingsLayer = (
  enableContinuityMemory: boolean,
  continuityMemory: typeof ContinuityMemorySettingsPatch.Type = {},
) => {
  const server = { enabled: true, transport: { type: "stdio" as const, command: "node" } };
  const settings = decodeServerSettings({
    enableContinuityMemory,
    continuityMemory,
    mcpServers: { honcho: server, lobu: server },
  });
  return Layer.succeed(ServerSettingsService.ServerSettingsService, {
    start: Effect.void,
    ready: Effect.void,
    getSettings: Effect.succeed(settings),
    updateSettings: () => Effect.succeed(settings),
    streamChanges: Stream.empty,
  } as unknown as ServerSettingsService.ServerSettingsService["Service"]);
};

const makeHarness = (options: {
  readonly enabled?: boolean;
  readonly choices?: typeof ContinuityMemorySettingsPatch.Type;
  readonly adapters?: ReadonlyArray<MemoryBackendAdapter.MemoryBackendAdapter>;
  readonly extractor?: MemoryExtractor.MemoryExtractorShape;
  readonly extractionWaitTimeoutMs?: number;
  readonly backendRecallTimeoutMs?: number;
  readonly backendRecallCooldownMs?: number;
  readonly recallCacheTtlMs?: number;
}) => {
  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  const deps = Layer.mergeAll(
    makeSettingsLayer(options.enabled ?? true, options.choices),
    Layer.succeed(
      MemoryBackendAdapter.MemoryBackendAdapters,
      MemoryBackendAdapter.makeAdaptersFromList(options.adapters ?? []),
    ),
    Layer.succeed(
      MemoryExtractor.MemoryExtractor,
      options.extractor ?? { extract: () => Effect.succeed({ ops: [], model: null }) },
    ),
  );
  return ContinuityMemoryService.makeLayer({
    extractionWaitTimeoutMs: options.extractionWaitTimeoutMs ?? 2_000,
    backendRecallTimeoutMs: options.backendRecallTimeoutMs ?? 1_000,
    backendRecallCooldownMs: options.backendRecallCooldownMs ?? 0,
    recallCacheTtlMs: options.recallCacheTtlMs ?? 0,
  }).pipe(Layer.provideMerge(deps), Layer.provideMerge(sqliteLayer));
};

const setHonchoPeerEnv = (value: string | undefined): string | undefined => {
  const previous = process.env.HONCHO_OWNER_PEER_ID;
  if (value === undefined) {
    delete process.env.HONCHO_OWNER_PEER_ID;
  } else {
    process.env.HONCHO_OWNER_PEER_ID = value;
  }
  return previous;
};

describe("ContinuityMemoryService (Phases 1-2 acceptance)", () => {
  it.effect("returns disabled when feature flag is off or thread is guest-shared", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const off = yield* mem.contextForTurn({
        threadId: ThreadId.make("thr_1"),
        text: "שלום",
        waitForExtraction: true,
      });
      expect(off.status).toBe("disabled");
      expect(off.reason).toBe("flag_off");
      expect(off.entry).toBeUndefined();
    }).pipe(Effect.provide(makeHarness({ enabled: false }))),
  );

  it.effect("keeps agents from changing the memory when the owner chose so", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const fact = {
        text: "תמיד בעברית",
        kind: "preference",
        originRef: "t3:message:one",
        projectId: null,
      } as const;
      const saved = yield* mem.remember(fact);
      const refused = yield* mem
        .remember({ ...fact, text: "אחר", byAgent: true })
        .pipe(Effect.flip);
      expect(refused.code).toBe("disabled");
      yield* mem.forget({ idOrSourceRef: saved.id, byAgent: true }).pipe(Effect.flip);
      expect((yield* mem.listActive()).map((item) => item.id)).toEqual([saved.id]);

      const turn = { threadId: ThreadId.make("thr_1"), text: "שלום", waitForExtraction: false };
      expect((yield* mem.contextForTurn(turn)).status).toBe("disabled");
      expect((yield* mem.contextForTurn({ ...turn, first: true })).injectedIds).toEqual([saved.id]);
    }).pipe(Effect.provide(makeHarness({ choices: { agentsMayWrite: false, recall: "first" } }))),
  );

  it.effect("recalls an old matching decision behind hundreds of newer memories", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const projectId = ProjectId.make("proj_a");
      yield* mem.remember({
        text: "גיבויים נשמרים בכספת הכחולה",
        kind: "decision",
        originRef: "t3:message:old",
        projectId,
      });
      yield* mem.remember({
        text: "Agent rule for another project",
        kind: "preference",
        originRef: "t3:mcp:thr_other",
        projectId: ProjectId.make("proj_b"),
      });
      // Enough long preferences to fill the block, and more rows than one read used to return.
      yield* sql`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)
        INSERT INTO memory_items (
          id, source_ref, version, supersedes_id, kind, text, text_key, project_id, status, origin_ref, created_at
        )
        SELECT 'mem_bulk' || i, 't3:memory:bulk' || i, 1, NULL,
          CASE WHEN i <= 40 THEN 'preference' ELSE 'note' END,
          'Unrelated standing text number ' || i || ' ' || hex(zeroblob(60)),
          'bulk ' || i, NULL, 'active', 't3:message:bulk' || i, '2999-01-01T00:00:00.000Z'
        FROM n
      `;

      const turn = yield* mem.contextForTurn({
        threadId: ThreadId.make("thr_1"),
        text: "איפה נשמרים הגיבויים?",
        waitForExtraction: false,
      });
      expect(turn.entry?.text).toContain("בכספת הכחולה");
      expect(turn.entry?.text).toContain("Unrelated standing text");
      expect(turn.entry?.text).not.toContain("Agent rule for another project");
    }).pipe(Effect.provide(makeHarness({ enabled: true }))),
  );

  it.effect("isolates guest-shared threads and guest-attributed messages from owner memory", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      yield* mem.remember({
        text: "תענה תמיד בעברית קצרה",
        kind: "preference",
        originRef: "t3:mcp:thr_owner",
        projectId: ProjectId.make("proj_a"),
      });

      const guestTurn = yield* mem.contextForTurn({
        threadId: ThreadId.make("thr_guest"),
        text: "היי",
        waitForExtraction: true,
        hasGuestContext: true,
      });
      expect(guestTurn.status).toBe("disabled");
      expect(guestTurn.reason).toBe("guest");
      expect(guestTurn.entry).toBeUndefined();
    }).pipe(Effect.provide(makeHarness({ enabled: true }))),
  );

  it.effect(
    "Acceptance 1-3: Hebrew preference carries across projects, revision supersedes v1, and one-off English override does not erase standing preference",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const mem = yield* ContinuityMemoryService.ContinuityMemoryService;

        // 1. Standing Hebrew preference saved in Project A
        const v1 = yield* mem.remember({
          text: "תמיד לענות בעברית קצרה ותכלסית",
          kind: "preference",
          originRef: "t3:message:msg_1",
          projectId: ProjectId.make("proj_a"),
        });

        // Empty new thread in Project B immediately receives the Hebrew preference
        const turnInProjectB = yield* mem.contextForTurn({
          threadId: ThreadId.make("thr_b"),
          text: "מה המצב?",
          waitForExtraction: false,
        });
        expect(turnInProjectB.status).toBe("injected");
        expect(turnInProjectB.entry?.key).toBe("t3_memory");
        expect(turnInProjectB.entry?.text).toContain("תמיד לענות בעברית קצרה ותכלסית");

        // 2. Revise preference in Thread 1 -> next turn in Thread 2 gets ONLY v2
        const v2 = yield* mem.remember({
          text: "תמיד לענות בעברית קצרה עם כותרת אחת בלבד",
          kind: "preference",
          originRef: "t3:message:msg_2",
          projectId: ProjectId.make("proj_a"),
          sourceRef: v1.sourceRef,
        });
        expect(v2.version).toBe(2);

        const afterRevise = yield* mem.contextForTurn({
          threadId: ThreadId.make("thr_b"),
          text: "תמשיך אחרי compact",
          waitForExtraction: false,
        });
        expect(afterRevise.status).toBe("injected");
        expect(afterRevise.entry?.text).toContain("עם כותרת אחת בלבד");
        expect(afterRevise.entry?.text).not.toContain("תמיד לענות בעברית קצרה ותכלסית");

        // 3. One-off "רק הפעם באנגלית" produces no mutation; next turn still carries Hebrew standing pref
        const oneOffTurn = yield* mem.contextForTurn({
          threadId: ThreadId.make("thr_b"),
          text: "רק הפעם באנגלית: summarize this",
          waitForExtraction: false,
        });
        expect(oneOffTurn.entry?.text).toContain("explicit one-turn requests");
        const nextTurn = yield* mem.contextForTurn({
          threadId: ThreadId.make("thr_b"),
          text: "ועכשיו מה השלב הבא?",
          waitForExtraction: false,
        });
        expect(nextTurn.entry?.text).toContain("עם כותרת אחת בלבד");

        // Forget immediately removes it from recall
        const forgot = yield* mem.forget({ idOrSourceRef: v2.sourceRef });
        expect(forgot.forgotten).toBe(true);
        const afterForget = yield* mem.contextForTurn({
          threadId: ThreadId.make("thr_b"),
          text: "שלום",
          waitForExtraction: false,
        });
        expect(afterForget.status).toBe("no_match");
        expect(afterForget.entry).toBeUndefined();
      }).pipe(Effect.provide(makeHarness({ enabled: true }))),
  );

  it.effect(
    "Acceptance 4 & Parallel Resilience: Honcho down, Lobu down, both down, dedup across both, and Lobu supersedes_event_id sync",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const lobuUpserts: Array<{ text: string; supersedesRemoteId: string | null }> = [];
        const honchoUpserts: Array<{ text: string; version: number }> = [];
        let honchoDown = false;
        let lobuDown = false;

        const honchoAdapter: MemoryBackendAdapter.MemoryBackendAdapter = {
          backend: "honcho",
          recall: () =>
            honchoDown
              ? Effect.fail(
                  new MemoryBackendAdapter.MemoryBackendError({
                    backend: "honcho",
                    operation: "recall",
                    message: "Honcho offline",
                  }),
                )
              : Effect.succeed([
                  {
                    backend: "honcho",
                    sourceRef: "t3:shared:design",
                    version: 1,
                    kind: "decision",
                    text: "הפלטה המאושרת לעמוד הבית היא כחול עמוק וקרם חם",
                    rank: 1,
                  },
                ]),
          upsert: (item) =>
            honchoDown
              ? Effect.fail(
                  new MemoryBackendAdapter.MemoryBackendError({
                    backend: "honcho",
                    operation: "upsert",
                    message: "Honcho offline",
                  }),
                )
              : Effect.sync(() => {
                  honchoUpserts.push({ text: item.text, version: item.version });
                  return { remoteId: `${item.sourceRef}@${item.version}` };
                }),
          forget: () => Effect.void,
        };

        const lobuAdapter: MemoryBackendAdapter.MemoryBackendAdapter = {
          backend: "lobu",
          recall: () =>
            lobuDown
              ? Effect.fail(
                  new MemoryBackendAdapter.MemoryBackendError({
                    backend: "lobu",
                    operation: "recall",
                    message: "Lobu offline",
                  }),
                )
              : Effect.succeed([
                  {
                    backend: "lobu",
                    sourceRef: "t3:shared:design",
                    version: 1,
                    kind: "decision",
                    text: "הפלטה המאושרת לעמוד הבית היא כחול עמוק וקרם חם",
                    rank: 1,
                  },
                ]),
          upsert: (item, supersedesRemoteId) =>
            lobuDown
              ? Effect.fail(
                  new MemoryBackendAdapter.MemoryBackendError({
                    backend: "lobu",
                    operation: "upsert",
                    message: "Lobu offline",
                  }),
                )
              : Effect.sync(() => {
                  lobuUpserts.push({ text: item.text, supersedesRemoteId });
                  return { remoteId: String(100 + lobuUpserts.length) };
                }),
          forget: () => Effect.void,
        };

        const layer = makeHarness({
          enabled: true,
          adapters: [honchoAdapter, lobuAdapter],
        });

        yield* Effect.gen(function* () {
          yield* runMigrations();
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
          const v1 = yield* mem.remember({
            text: "להשתמש ב־SQLite כסמכות מקומית",
            kind: "preference",
            originRef: "t3:mcp:thr_1",
            projectId: null,
          });
          yield* mem.syncPending();

          // Revise and sync -> Lobu gets supersedesRemoteId = "101"
          yield* mem.remember({
            text: "להשתמש ב־SQLite + Honcho + Lobu יחד",
            kind: "preference",
            originRef: "t3:mcp:thr_1",
            projectId: null,
            sourceRef: v1.sourceRef,
          });
          yield* mem.syncPending();

          expect(honchoUpserts).toHaveLength(2);
          expect(lobuUpserts).toHaveLength(2);
          expect(lobuUpserts[0]?.supersedesRemoteId).toBeNull();
          expect(lobuUpserts[1]?.supersedesRemoteId).toBe("101");

          // Both engines online returning the SAME sourceRef -> deduplicated to ONE line
          const bothUp = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_sync"),
            text: "מה הפלטה המאושרת?",
            waitForExtraction: false,
          });
          expect(bothUp.status).toBe("injected");
          expect(bothUp.failedBackends).toEqual([]);
          const occurrences = (bothUp.entry?.text.match(/כחול עמוק וקרם חם/g) ?? []).length;
          expect(occurrences).toBe(1);

          // Honcho down -> Lobu + local still work, status = partial_failure
          honchoDown = true;
          const honchoOff = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_sync"),
            text: "מה הפלטה המאושרת?",
            waitForExtraction: false,
          });
          expect(honchoOff.status).toBe("partial_failure");
          expect(honchoOff.failedBackends).toEqual(["honcho"]);
          expect(honchoOff.entry?.text).toContain("כחול עמוק וקרם חם");

          // Both Honcho and Lobu down -> local preference still injected!
          lobuDown = true;
          const bothOff = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_sync"),
            text: "שלום",
            waitForExtraction: false,
          });
          expect(bothOff.status).toBe("partial_failure");
          expect(bothOff.failedBackends).toEqual(expect.arrayContaining(["honcho", "lobu"]));
          expect(bothOff.entry?.text).toContain("SQLite + Honcho + Lobu");

          const st = yield* mem.status(ThreadId.make("thr_sync"));
          expect(st.enabled).toBe(true);
          expect(st.activeCount).toBe(1);
          expect(st.backends.honcho.done).toBe(2);
          expect(st.backends.lobu.done).toBe(2);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("never uploads a memory that was forgotten before its first sync", () => {
    const uploaded: Array<string> = [];
    let online = false;
    const adapter = (backend: "honcho" | "lobu") =>
      ({
        backend,
        recall: () => Effect.succeed([]),
        upsert: (item) =>
          online
            ? Effect.sync(() => {
                uploaded.push(`${backend}:${item.text}`);
                return { remoteId: `${backend}:${item.id}` };
              })
            : Effect.fail(
                new MemoryBackendAdapter.MemoryBackendError({
                  backend,
                  operation: "upsert",
                  message: "offline",
                }),
              ),
        forget: () => Effect.void,
      }) satisfies MemoryBackendAdapter.MemoryBackendAdapter;
    return Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const saved = yield* mem.remember({
        text: "a secret the owner takes back",
        kind: "note",
        originRef: "t3:mcp:thr_forget",
        projectId: null,
      });
      expect((yield* mem.forget({ idOrSourceRef: saved.id })).forgotten).toBe(true);

      online = true;
      yield* TestClock.adjust("1 hour");
      yield* mem.syncPending();
      expect(uploaded).toEqual([]);

      // A pending upsert left behind by an older build is skipped too.
      yield* sql`UPDATE memory_sync SET state = 'pending' WHERE op = 'upsert'`;
      yield* mem.syncPending();
      expect(uploaded).toEqual([]);
    }).pipe(
      Effect.provide(
        makeHarness({ enabled: true, adapters: [adapter("honcho"), adapter("lobu")] }),
      ),
    );
  });

  it.effect("forgets an upload that finished after the owner forgot it", () => {
    const forgotten: Array<string | null> = [];
    let duringUpload: Effect.Effect<void> = Effect.void;
    const adapter = {
      backend: "lobu",
      recall: () => Effect.succeed([]),
      upsert: (item) => duringUpload.pipe(Effect.as({ remoteId: `lobu:${item.id}` })),
      forget: (_item, remoteId) => Effect.sync(() => void forgotten.push(remoteId)),
    } satisfies MemoryBackendAdapter.MemoryBackendAdapter;
    return Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const saved = yield* mem.remember({
        text: "forgotten while uploading",
        kind: "note",
        originRef: "t3:mcp:thr_inflight",
        projectId: null,
      });
      duringUpload = mem.forget({ idOrSourceRef: saved.id }).pipe(Effect.asVoid, Effect.orDie);
      yield* mem.syncPending();
      duringUpload = Effect.void;
      yield* mem.syncPending();
      expect(forgotten).toEqual([`lobu:${saved.id}`]);
    }).pipe(Effect.provide(makeHarness({ enabled: true, adapters: [adapter] })));
  });

  it.effect("skips an upload forgotten while its row waits in the loaded batch", () => {
    const uploaded: Array<string> = [];
    let online = false;
    let onFirstUpload: ((uploadingId: string) => Effect.Effect<void>) | null = null;
    const honcho: MemoryBackendAdapter.MemoryBackendAdapter = {
      backend: "honcho",
      recall: () => Effect.succeed([]),
      upsert: (item) =>
        online
          ? Effect.gen(function* () {
              uploaded.push(item.text);
              const hook = onFirstUpload;
              onFirstUpload = null;
              if (hook !== null) yield* hook(item.id);
              return { remoteId: `honcho:${item.id}` };
            })
          : Effect.fail(
              new MemoryBackendAdapter.MemoryBackendError({
                backend: "honcho",
                operation: "upsert",
                message: "offline",
              }),
            ),
      forget: () => Effect.void,
    };
    return Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const first = yield* mem.remember({
        text: "first note",
        kind: "note",
        originRef: "t3:mcp:thr_batch",
        projectId: null,
      });
      const second = yield* mem.remember({
        text: "second note",
        kind: "note",
        originRef: "t3:mcp:thr_batch",
        projectId: null,
      });
      onFirstUpload = (uploadingId) =>
        mem
          .forget({ idOrSourceRef: uploadingId === first.id ? second.id : first.id })
          .pipe(Effect.orDie, Effect.asVoid);

      online = true;
      yield* TestClock.adjust("1 hour");
      yield* mem.syncPending();
      expect(uploaded).toHaveLength(1);
    }).pipe(Effect.provide(makeHarness({ enabled: true, adapters: [honcho] })));
  });

  it.live("runs a forget enqueued while a sync pass is uploading", () => {
    const forgotRemoteIds: Array<string | null> = [];
    return Effect.gen(function* () {
      const uploading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const forgotten = yield* Deferred.make<void>();
      const honcho: MemoryBackendAdapter.MemoryBackendAdapter = {
        backend: "honcho",
        recall: () => Effect.succeed([]),
        upsert: (item) =>
          Deferred.succeed(uploading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ remoteId: `honcho:${item.id}` }),
          ),
        forget: (_item, remoteId) =>
          Effect.sync(() => forgotRemoteIds.push(remoteId)).pipe(
            Effect.andThen(Deferred.succeed(forgotten, undefined)),
          ),
      };
      yield* Effect.gen(function* () {
        yield* runMigrations();
        const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
        const saved = yield* mem.remember({
          text: "a note taken back mid-upload",
          kind: "note",
          originRef: "t3:mcp:thr_midsync",
          projectId: null,
        });
        yield* Deferred.await(uploading);
        yield* mem.forget({ idOrSourceRef: saved.id });
        // Let the forget's sync trigger run while the first pass still holds the upload.
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);

        yield* Deferred.await(forgotten).pipe(Effect.timeout("2 seconds"));
        expect(forgotRemoteIds).toEqual([`honcho:${saved.id}`]);
      }).pipe(Effect.provide(makeHarness({ enabled: true, adapters: [honcho] })));
    });
  });

  it.effect("forgets the last synced version when a newer one never synced", () => {
    const uploaded: Array<string> = [];
    const forgotRemoteIds: Array<string | null> = [];
    let online = true;
    const lobu: MemoryBackendAdapter.MemoryBackendAdapter = {
      backend: "lobu",
      recall: () => Effect.succeed([]),
      upsert: (item) =>
        online
          ? Effect.sync(() => {
              uploaded.push(item.text);
              return { remoteId: `lobu:${item.version}` };
            })
          : Effect.fail(
              new MemoryBackendAdapter.MemoryBackendError({
                backend: "lobu",
                operation: "upsert",
                message: "offline",
              }),
            ),
      forget: (_item, remoteId) =>
        Effect.sync(() => {
          forgotRemoteIds.push(remoteId);
        }),
    };
    return Effect.gen(function* () {
      yield* runMigrations();
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      const v1 = yield* mem.remember({
        text: "first wording",
        kind: "note",
        originRef: "t3:mcp:thr_forget",
        projectId: null,
      });
      yield* mem.syncPending();
      online = false;
      yield* mem.remember({
        text: "revised wording",
        kind: "note",
        originRef: "t3:mcp:thr_forget",
        projectId: null,
        sourceRef: v1.sourceRef,
      });
      yield* mem.forget({ idOrSourceRef: v1.sourceRef });

      online = true;
      yield* TestClock.adjust("1 hour");
      yield* mem.syncPending();
      expect(uploaded).toEqual(["first wording"]);
      expect(forgotRemoteIds).toEqual(["lobu:1"]);
    }).pipe(Effect.provide(makeHarness({ enabled: true, adapters: [lobu] })));
  });

  it.live("bounded extraction wait stops cleanly when an in-flight extraction never finishes", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
      yield* mem.remember({
        text: "העדפה קיימת",
        kind: "preference",
        originRef: "t3:mcp:thr_1",
        projectId: null,
      });

      // Insert a synthetic running memory.extract outbox row for a PRIOR message
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, attempt_count, available_at, created_at, updated_at
        )
        VALUES (
          'effect:cmd_prev:memory.extract',
          'cmd_prev',
          'thr_prev',
          'memory.extract',
          '{"type":"memory.extract","messageId":"msg_prev"}',
          'running',
          0,
          '2026-12-04T10:00:00Z',
          '2026-12-04T10:00:00Z',
          '2026-12-04T10:00:00Z'
        )
      `;

      const res = yield* mem.contextForTurn({
        threadId: ThreadId.make("thr_next"),
        messageId: MessageId.make("msg_next"),
        commandId: CommandId.make("cmd_next"),
        text: "שאלה חדשה",
        waitForExtraction: true,
      });
      // Timed-out extraction wait degrades gracefully to partial_failure while still injecting local memory
      expect(res.status).toBe("partial_failure");
      expect(res.entry?.text).toContain("העדפה קיימת");

      const diag = yield* mem.diagnostics();
      expect(diag.enabled).toBe(true);
      expect(diag.activeCount).toBe(1);
      expect(diag.activeItems).toHaveLength(1);
      expect(diag.activeItems[0]?.text).toBe("העדפה קיימת");
      expect(diag.recentEvents.length).toBeGreaterThanOrEqual(1);
      expect(diag.recentEvents[0]?.kind).toBe("recall");
      expect(diag.recentEvents[0]?.status).toBe("partial_failure");
      expect(diag.recentEvents[0]?.detail).toContain("extraction wait timed out");
    }).pipe(Effect.provide(makeHarness({ enabled: true, extractionWaitTimeoutMs: 60 }))),
  );

  it.live(
    "skips remote backends explicitly configured Off in settings without reporting partial_failure",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        let honchoRecallCalls = 0;
        let lobuRecallCalls = 0;
        const adapters = MemoryBackendAdapter.makeAdaptersFromList([
          {
            backend: "honcho",
            recall: () =>
              Effect.sync(() => {
                honchoRecallCalls += 1;
                return [];
              }),
            upsert: () => Effect.succeed({ remoteId: "h1" }),
            forget: () => Effect.void,
          },
          {
            backend: "lobu",
            recall: () =>
              Effect.sync(() => {
                lobuRecallCalls += 1;
                return [
                  {
                    backend: "lobu" as const,
                    sourceRef: null,
                    version: null,
                    kind: "decision" as const,
                    text: "Use Lobu episodic records for cross-thread continuity",
                    rank: 1,
                  },
                ];
              }),
            upsert: () => Effect.succeed({ remoteId: "l1" }),
            forget: () => Effect.void,
          },
        ]);

        const settings = decodeServerSettings({
          enableContinuityMemory: true,
          mcpServers: {
            honcho: {
              enabled: false,
              onDemand: false,
              transport: { type: "http", url: "http://127.0.0.1:38945/mcp", headers: [] },
            },
            lobu: {
              enabled: true,
              transport: { type: "stdio", command: "node", args: [], env: [] },
            },
          },
        });
        const settingsLayer = Layer.succeed(ServerSettingsService.ServerSettingsService, {
          start: Effect.void,
          ready: Effect.void,
          getSettings: Effect.succeed(settings),
          updateSettings: () => Effect.succeed(settings),
          streamChanges: Stream.empty,
        } as unknown as ServerSettingsService.ServerSettingsService["Service"]);

        const layer = ContinuityMemoryService.makeLayer().pipe(
          Layer.provide(
            Layer.mergeAll(
              settingsLayer,
              Layer.succeed(MemoryBackendAdapter.MemoryBackendAdapters, adapters),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
          const res = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_off_backend"),
            text: "continuity",
            waitForExtraction: false,
          });
          expect(honchoRecallCalls).toBe(0);
          expect(lobuRecallCalls).toBe(1);
          expect(res.status).toBe("injected");
          expect(res.failedBackends).toEqual([]);
          expect(res.entry?.text).toContain("Lobu episodic records");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "forget rejects wildcards, short strings, and ambiguous prefixes while allowing unambiguous mem_<hex> prefixes",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        const sql = yield* SqlClient.SqlClient;
        const mem = yield* ContinuityMemoryService.ContinuityMemoryService;

        const kept = yield* mem.remember({
          text: "Prefer dark mode",
          kind: "preference",
          originRef: "t3:mcp:thr_safe",
          projectId: null,
        });

        for (const unsafe of ["%", "_", "mem_%", "m", "mem_", "mem_12"]) {
          const res = yield* mem.forget({ idOrSourceRef: unsafe });
          expect(res).toEqual({ forgotten: false, sourceRef: null });
        }
        expect((yield* mem.listActive()).map((i) => i.id)).toEqual([kept.id]);

        const now = "2026-12-08T10:00:00.000Z";
        yield* sql`
          INSERT INTO memory_items (
            id, source_ref, version, supersedes_id, kind, text, text_key, project_id, status, origin_ref, created_at
          ) VALUES
            ('mem_deadbeef1111', 't3:test:src_1', 1, NULL, 'note', 'Alpha note', 'alpha note', NULL, 'active', 't3:test', ${now}),
            ('mem_deadbeef2222', 't3:test:src_2', 1, NULL, 'note', 'Beta note', 'beta note', NULL, 'active', 't3:test', ${now})
        `;

        const ambiguous = yield* mem.forget({ idOrSourceRef: "mem_deadbeef" }).pipe(Effect.result);
        expect(ambiguous._tag).toBe("Failure");
        if (ambiguous._tag === "Failure") {
          expect(ambiguous.failure.code).toBe("invalid_input");
        }
        expect(yield* mem.listActive()).toHaveLength(3);

        const exactPrefix = yield* mem.forget({ idOrSourceRef: "mem_deadbeef11" });
        expect(exactPrefix).toEqual({ forgotten: true, sourceRef: "t3:test:src_1" });
        const remainingIds = (yield* mem.listActive()).map((i) => i.id);
        expect(remainingIds).toContain("mem_deadbeef2222");
        expect(remainingIds).not.toContain("mem_deadbeef1111");
      }).pipe(Effect.provide(makeHarness({ enabled: true }))),
  );

  it.effect(
    "forget before first sync never uploads forgotten text and forwards prior synced remoteId on revised lineage",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        let lobuOffline = true;
        const uploadedTexts: Array<string> = [];
        const forgottenRemoteIds: Array<string | null> = [];

        const lobuAdapter: MemoryBackendAdapter.MemoryBackendAdapter = {
          backend: "lobu",
          recall: () => Effect.succeed([]),
          upsert: (item) =>
            lobuOffline
              ? Effect.fail(
                  new MemoryBackendAdapter.MemoryBackendError({
                    backend: "lobu",
                    operation: "upsert",
                    message: "Lobu temporarily offline",
                  }),
                )
              : Effect.sync(() => {
                  uploadedTexts.push(item.text);
                  return { remoteId: String(500 + uploadedTexts.length) };
                }),
          forget: (_item, remoteId) =>
            Effect.sync(() => {
              forgottenRemoteIds.push(remoteId);
            }),
        };

        const layer = makeHarness({ enabled: true, adapters: [lobuAdapter] });
        yield* Effect.gen(function* () {
          yield* runMigrations();
          const sql = yield* SqlClient.SqlClient;
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;

          // 1. Item created while offline, forgotten before it ever syncs -> must never upload or enqueue forget.
          const secret = yield* mem.remember({
            text: "Sensitive text never meant to leave local SQLite",
            kind: "note",
            originRef: "t3:mcp:thr_priv",
            projectId: null,
          });
          yield* mem.forget({ idOrSourceRef: secret.id });

          // Even if a stale pending upsert row survived a race, syncPending must drop it without uploading.
          yield* sql`
            INSERT OR REPLACE INTO memory_sync (
              item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
            ) VALUES (
              ${secret.id}, 'lobu', 'upsert', 'pending', 0, NULL, NULL, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z'
            )
          `;
          lobuOffline = false;
          yield* mem.syncPending();

          expect(uploadedTexts).toEqual([]);
          expect(forgottenRemoteIds).toEqual([]);
          const remainingSync = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM memory_sync WHERE item_id = ${secret.id}
          `;
          expect(remainingSync[0]?.count).toBe(0);

          // 2. v1 synced -> v2 saved while offline -> forget(v2) -> v2 never uploaded, v1 remoteId forgotten.
          const v1 = yield* mem.remember({
            text: "Initial public preference",
            kind: "preference",
            originRef: "t3:mcp:thr_priv",
            projectId: null,
          });
          yield* mem.syncPending();
          expect(uploadedTexts).toEqual(["Initial public preference"]);

          lobuOffline = true;
          const v2 = yield* mem.remember({
            text: "Accidental sensitive revision",
            kind: "preference",
            originRef: "t3:mcp:thr_priv",
            projectId: null,
            sourceRef: v1.sourceRef,
          });
          yield* mem.forget({ idOrSourceRef: v2.id });

          lobuOffline = false;
          yield* mem.syncPending();
          expect(uploadedTexts).toEqual(["Initial public preference"]);
          expect(forgottenRemoteIds).toEqual(["501"]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "Honcho adapter retries create_session after transient failures and resolves owner peer from env",
    () =>
      Effect.gen(function* () {
        const previousPeer = setHonchoPeerEnv("Alice_Dev");
        try {
          let createSessionCalls = 0;
          const seenPeers: Array<unknown> = [];
          const seenSearchQueries: Array<unknown> = [];
          let saveFails = false;

          const fakeConnection = {
            callTool: (tool: string, args: Record<string, unknown>) => {
              if (tool === "search") {
                seenSearchQueries.push(args.query);
                return Effect.succeed({ isError: false, content: [{ text: "[]" }] });
              }
              if (tool === "create_session") {
                createSessionCalls += 1;
                seenPeers.push(args.peers);
                if (createSessionCalls === 1) {
                  return Effect.succeed({
                    isError: true,
                    content: [{ text: "503 service unavailable" }],
                  });
                }
                return Effect.succeed({
                  isError: true,
                  content: [{ text: "409 session already exists" }],
                });
              }
              if (tool === "add_messages_to_session") {
                const messages = args.messages as ReadonlyArray<{ readonly peer_id: string }>;
                seenPeers.push(messages[0]?.peer_id);
                if (saveFails) {
                  return Effect.succeed({
                    isError: true,
                    content: [{ text: "Failed to add messages: An unexpected error occurred" }],
                  });
                }
                return Effect.succeed({ isError: false, content: [{ text: "{}" }] });
              }
              if (tool === "get_session_messages") {
                const { metadata } = args.filters as { readonly metadata: { t3_key: string } };
                const messages = metadata.t3_key === "t3:test:1@3" ? [{ id: "stored" }] : [];
                return Effect.succeed({
                  isError: false,
                  content: [{ text: JSON.stringify({ messages }) }],
                });
              }
              return Effect.succeed({ isError: false, content: [{ text: "[]" }] });
            },
          } as unknown as ExternalMcpConnection;

          const withMemoryConnection = <A, E>(
            _name: string,
            run: (conn: ExternalMcpConnection) => Effect.Effect<A, E>,
          ) => run(fakeConnection);

          const fakeOnDemand = Layer.succeed(OnDemandMcpServers.OnDemandMcpServers, {
            withMemoryConnection,
          } as unknown as OnDemandMcpServers.OnDemandMcpServersShape);

          const adaptersLayer = MemoryBackendAdapter.layer.pipe(Layer.provide(fakeOnDemand));
          yield* Effect.gen(function* () {
            const adapters = yield* MemoryBackendAdapter.MemoryBackendAdapters;
            const honcho = adapters.byId("honcho");
            const item = {
              id: "mem_1",
              sourceRef: "t3:test:1",
              version: 1,
              kind: "note" as const,
              text: "Check retry",
              textKey: "check retry",
              projectId: null,
              status: "active" as const,
              createdAt: "2026-12-08T10:00:00.000Z",
            };

            // 1st upsert: create_session gets transient 503 -> must NOT mark sessionEnsured.
            yield* honcho.upsert(item, null);
            expect(createSessionCalls).toBe(1);

            // 2nd upsert: retries create_session -> gets 409 already exists -> marks sessionEnsured.
            yield* honcho.upsert({ ...item, version: 2 }, null);
            expect(createSessionCalls).toBe(2);

            // 3rd upsert: skips create_session because sessionEnsured is now true.
            yield* honcho.upsert({ ...item, version: 3 }, null);
            expect(createSessionCalls).toBe(2);

            expect(seenPeers).toEqual([
              ["alice_dev"],
              "alice_dev",
              ["alice_dev"],
              "alice_dev",
              "alice_dev",
            ]);

            // Honcho answers a repeated t3_key with a generic error; only a stored key counts as saved.
            saveFails = true;
            expect(yield* honcho.upsert({ ...item, version: 3 }, null)).toEqual({
              remoteId: "t3:test:1@3",
            });
            const unsaved = yield* honcho.upsert({ ...item, version: 4 }, null).pipe(Effect.flip);
            expect(unsaved.message).toContain("An unexpected error occurred");

            // Recall strips punctuation, deduplicates keywords, and caps at 16 words for FTS.
            yield* honcho.recall(
              "מה הקוד של: המטע הכחול?! (blue-orchard/v2) one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen",
              8,
            );
            yield* honcho.recall("?! ... ---", 8);
            expect(seenSearchQueries).toEqual([
              "מה הקוד של המטע הכחול blue orchard v2 one two three four five six seven eight",
            ]);
          }).pipe(Effect.provide(adaptersLayer));
        } finally {
          setHonchoPeerEnv(previousPeer);
        }
      }),
  );

  it.effect(
    "remember and syncPending stop outbound writes when Continuity Memory is off or a backend is Off in settings",
    () =>
      Effect.gen(function* () {
        let honchoUpserts = 0;
        let lobuUpserts = 0;
        const adapters: ReadonlyArray<MemoryBackendAdapter.MemoryBackendAdapter> = [
          {
            backend: "honcho",
            recall: () => Effect.succeed([]),
            upsert: () =>
              Effect.sync(() => {
                honchoUpserts += 1;
                return { remoteId: "h1" };
              }),
            forget: () => Effect.void,
          },
          {
            backend: "lobu",
            recall: () => Effect.succeed([]),
            upsert: () =>
              Effect.sync(() => {
                lobuUpserts += 1;
                return { remoteId: "l1" };
              }),
            forget: () => Effect.void,
          },
        ];

        // 1. Continuity Memory toggle OFF -> remember fails with "disabled" and syncPending uploads nothing.
        yield* Effect.gen(function* () {
          yield* runMigrations();
          const sql = yield* SqlClient.SqlClient;
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
          const res = yield* mem
            .remember({
              text: "Should not save while disabled",
              kind: "note",
              originRef: "t3:mcp:thr_off",
              projectId: null,
            })
            .pipe(Effect.result);
          expect(res._tag).toBe("Failure");
          if (res._tag === "Failure") {
            expect(res.failure.code).toBe("disabled");
          }
          expect(yield* mem.listActive()).toEqual([]);

          yield* sql`
            INSERT INTO memory_items (
              id, source_ref, version, supersedes_id, kind, text, text_key, project_id, status, origin_ref, created_at
            ) VALUES (
              'mem_preexisting', 't3:test:pre', 1, NULL, 'note', 'Existing note', 'existing note', NULL, 'active', 't3:test', '1970-01-01T00:00:00.000Z'
            )
          `;
          yield* sql`
            INSERT INTO memory_sync (
              item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
            ) VALUES (
              'mem_preexisting', 'honcho', 'upsert', 'pending', 0, NULL, NULL, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z'
            )
          `;
          yield* mem.syncPending();
          expect(honchoUpserts).toBe(0);
          expect(lobuUpserts).toBe(0);
        }).pipe(Effect.provide(makeHarness({ enabled: false, adapters })));

        // 2. Toggle ON, but Honcho explicitly Off in mcpServers -> only Lobu syncs.
        const settings = decodeServerSettings({
          enableContinuityMemory: true,
          mcpServers: {
            honcho: {
              enabled: false,
              onDemand: false,
              transport: { type: "http", url: "http://127.0.0.1:38945/mcp", headers: [] },
            },
            lobu: {
              enabled: true,
              transport: { type: "stdio", command: "node", args: [], env: [] },
            },
          },
        });
        const settingsLayer = Layer.succeed(ServerSettingsService.ServerSettingsService, {
          start: Effect.void,
          ready: Effect.void,
          getSettings: Effect.succeed(settings),
          updateSettings: () => Effect.succeed(settings),
          streamChanges: Stream.empty,
        } as unknown as ServerSettingsService.ServerSettingsService["Service"]);
        const selectiveLayer = ContinuityMemoryService.makeLayer().pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              settingsLayer,
              Layer.succeed(
                MemoryBackendAdapter.MemoryBackendAdapters,
                MemoryBackendAdapter.makeAdaptersFromList(adapters),
              ),
            ),
          ),
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        );

        yield* Effect.gen(function* () {
          yield* runMigrations();
          const sql = yield* SqlClient.SqlClient;
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;
          // Older than the note below, and more than one pass takes.
          yield* sql`
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
            INSERT INTO memory_items (
              id, source_ref, version, supersedes_id, kind, text, text_key, project_id, status, origin_ref, created_at
            )
            SELECT 'old_' || i, 't3:test:' || i, 1, NULL, 'note', 'Old ' || i, 'old ' || i, NULL, 'active',
              't3:test', '1970-01-01T00:00:00.000Z'
            FROM n
          `;
          yield* sql`
            INSERT INTO memory_sync (
              item_id, backend, op, state, attempts, remote_id, last_error, next_attempt_at, updated_at
            )
            SELECT id, 'honcho', 'upsert', 'pending', 0, NULL, NULL, created_at, created_at FROM memory_items
          `;
          yield* mem.remember({
            text: "Sync only to enabled backends",
            kind: "preference",
            originRef: "t3:mcp:thr_sel",
            projectId: null,
          });
          yield* mem.syncPending();
          expect(honchoUpserts).toBe(0);
          expect(lobuUpserts).toBe(1);
        }).pipe(Effect.provide(selectiveLayer));
      }),
  );

  it.effect(
    "recall cooldown skips stalled backends during backoff and recall cache deduplicates repeat queries",
    () =>
      Effect.gen(function* () {
        yield* runMigrations();
        let honchoCalls = 0;
        let lobuCalls = 0;
        let honchoFailing = true;

        const adapters: ReadonlyArray<MemoryBackendAdapter.MemoryBackendAdapter> = [
          {
            backend: "honcho",
            recall: () =>
              Effect.sync(() => {
                honchoCalls += 1;
              }).pipe(
                Effect.flatMap(() =>
                  honchoFailing
                    ? Effect.fail(
                        new MemoryBackendAdapter.MemoryBackendError({
                          backend: "honcho",
                          operation: "recall",
                          message: "Honcho cloud stalled",
                        }),
                      )
                    : Effect.succeed([
                        {
                          backend: "honcho" as const,
                          sourceRef: "t3:honcho:recovered",
                          version: 1,
                          kind: "note" as const,
                          text: "Recovered Honcho hit",
                          rank: 1,
                        },
                      ]),
                ),
              ),
            upsert: () => Effect.succeed({ remoteId: "h1" }),
            forget: () => Effect.void,
          },
          {
            backend: "lobu",
            recall: () =>
              Effect.sync(() => {
                lobuCalls += 1;
                return [
                  {
                    backend: "lobu" as const,
                    sourceRef: "t3:lobu:cached",
                    version: 1,
                    kind: "decision" as const,
                    text: "Cached Lobu recall hit",
                    rank: 1,
                  },
                ];
              }),
            upsert: () => Effect.succeed({ remoteId: "l1" }),
            forget: () => Effect.void,
          },
        ];

        const layer = makeHarness({
          enabled: true,
          adapters,
          backendRecallCooldownMs: 60_000,
          recallCacheTtlMs: 30_000,
        });

        yield* Effect.gen(function* () {
          yield* runMigrations();
          const mem = yield* ContinuityMemoryService.ContinuityMemoryService;

          // Turn 1: Honcho fails (enters 60s cooldown), Lobu succeeds (cached for 30s).
          const turn1 = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_cb"),
            text: "same topic query",
            waitForExtraction: false,
          });
          expect(honchoCalls).toBe(1);
          expect(lobuCalls).toBe(1);
          expect(turn1.failedBackends).toEqual(["honcho"]);
          expect(turn1.entry?.text).toContain("Cached Lobu recall hit");

          // Turn 2 (immediate repeat): Honcho skipped (cooldown), Lobu served from cache.
          const turn2 = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_cb"),
            text: "same topic query",
            waitForExtraction: false,
          });
          expect(honchoCalls).toBe(1);
          expect(lobuCalls).toBe(1);
          expect(turn2.failedBackends).toEqual(["honcho"]);
          expect(turn2.entry?.text).toContain("Cached Lobu recall hit");

          // Advance 61s -> both cooldown and cache expire; Honcho recovers and succeeds.
          honchoFailing = false;
          yield* TestClock.adjust("61 seconds");
          const turn3 = yield* mem.contextForTurn({
            threadId: ThreadId.make("thr_cb"),
            text: "same topic query",
            waitForExtraction: false,
          });
          expect(honchoCalls).toBe(2);
          expect(lobuCalls).toBe(2);
          expect(turn3.failedBackends).toEqual([]);
          expect(turn3.entry?.text).toContain("Recovered Honcho hit");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
