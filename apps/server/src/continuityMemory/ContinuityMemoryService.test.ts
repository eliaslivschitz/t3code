import { it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ServerSettings, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { describe, expect } from "vite-plus/test";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ContinuityMemoryService from "./ContinuityMemoryService.ts";
import * as MemoryBackendAdapter from "./MemoryBackendAdapter.ts";
import * as MemoryExtractor from "./MemoryExtractor.ts";

const decodeServerSettings = Schema.decodeSync(ServerSettings);

const makeSettingsLayer = (enableContinuityMemory: boolean) => {
  const settings = decodeServerSettings({ enableContinuityMemory });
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
  readonly adapters?: ReadonlyArray<MemoryBackendAdapter.MemoryBackendAdapter>;
  readonly extractor?: MemoryExtractor.MemoryExtractorShape;
  readonly extractionWaitTimeoutMs?: number;
}) => {
  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  const deps = Layer.mergeAll(
    makeSettingsLayer(options.enabled ?? true),
    Layer.succeed(
      MemoryBackendAdapter.MemoryBackendAdapters,
      MemoryBackendAdapter.makeAdaptersFromList(options.adapters ?? []),
    ),
    Layer.succeed(
      MemoryExtractor.MemoryExtractor,
      options.extractor ?? { extract: () => Effect.succeed([]) },
    ),
  );
  return ContinuityMemoryService.makeLayer({
    extractionWaitTimeoutMs: options.extractionWaitTimeoutMs ?? 2_000,
    backendRecallTimeoutMs: 1_000,
  }).pipe(Layer.provideMerge(deps), Layer.provideMerge(sqliteLayer));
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
});
