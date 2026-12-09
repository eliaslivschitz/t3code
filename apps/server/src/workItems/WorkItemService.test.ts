import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type WorkItemFeedEvent,
  WorkItemId,
  type WorkItemSummary,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { scratchFolderRoot } from "../project/scratchFolderRoot.ts";
import { WORK_ITEM_SORT_KEY_MAX_LENGTH } from "./workItemGraph.ts";
import * as WorkItemService from "./WorkItemService.ts";

const layerTest = WorkItemService.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly deletedAt?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_projects (
        project_id,
        title,
        workspace_root,
        default_model_selection_json,
        scripts_json,
        created_at,
        updated_at,
        deleted_at
      )
      VALUES (
        ${input.projectId},
        ${`Project ${input.projectId}`},
        ${input.workspaceRoot},
        NULL,
        '[]',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z',
        ${input.deletedAt ?? null}
      )
    `;
  });

const seedThread = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly deletedAt?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id,
        project_id,
        title,
        default_provider,
        runtime_mode,
        interaction_mode,
        active_provider_thread_id,
        created_at,
        updated_at,
        archived_at,
        deleted_at,
        payload_json
      )
      VALUES (
        ${input.threadId},
        ${input.projectId},
        ${`Thread ${input.threadId}`},
        'codex',
        'full-access',
        'default',
        NULL,
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z',
        NULL,
        ${input.deletedAt ?? null},
        '{}'
      )
    `;
  });

it.effect(
  "creates, validates homes (including rejecting Scratch), inherits parent home, and replays client IDs idempotently",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      yield* TestClock.setTime(Date.parse("2026-06-01T10:00:00.000Z"));

      const projectId = ProjectId.make("project:alpha");
      const scratchProjectId = ProjectId.make("project:scratch");
      const deletedProjectId = ProjectId.make("project:deleted");
      const threadId = ThreadId.make("thread:alpha-1");
      const scratchThreadId = ThreadId.make("thread:scratch-1");
      const deletedThreadId = ThreadId.make("thread:deleted-1");

      yield* seedProject({ projectId, workspaceRoot: path.resolve(config.baseDir, "repos/alpha") });
      yield* seedProject({
        projectId: scratchProjectId,
        workspaceRoot: scratchFolderRoot(config.baseDir, path),
      });
      yield* seedProject({
        projectId: deletedProjectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/deleted"),
        deletedAt: "2026-05-01T00:00:00.000Z",
      });
      yield* seedThread({ threadId, projectId });
      yield* seedThread({ threadId: scratchThreadId, projectId: scratchProjectId });
      yield* seedThread({
        threadId: deletedThreadId,
        projectId,
        deletedAt: "2026-05-01T00:00:00.000Z",
      });

      const scratchFailure = yield* Effect.flip(
        service.create({
          title: "Scratch homed task",
          home: { _tag: "project", projectId: scratchProjectId },
        }),
      );
      expect(scratchFailure._tag).toBe("WorkItemHomeError");
      if (scratchFailure._tag === "WorkItemHomeError") {
        expect(scratchFailure.reason).toBe("scratch_project_not_allowed");
      }

      const deletedProjectFailure = yield* Effect.flip(
        service.create({
          title: "Deleted project task",
          home: { _tag: "project", projectId: deletedProjectId },
        }),
      );
      expect(deletedProjectFailure._tag).toBe("WorkItemHomeError");
      if (deletedProjectFailure._tag === "WorkItemHomeError") {
        expect(deletedProjectFailure.reason).toBe("project_not_found");
      }

      const deletedThreadFailure = yield* Effect.flip(
        service.create({
          title: "Deleted thread task",
          home: { _tag: "thread", threadId: deletedThreadId },
        }),
      );
      expect(deletedThreadFailure._tag).toBe("WorkItemHomeError");
      if (deletedThreadFailure._tag === "WorkItemHomeError") {
        expect(deletedThreadFailure.reason).toBe("thread_not_found");
      }

      const fixedId = WorkItemId.make("work-item:idempotent-root");
      const { item: root } = yield* service.create({
        id: fixedId,
        title: "Root project task",
        notes: "Detailed notes",
        home: { _tag: "project", projectId },
      });
      expect(root.id).toBe(fixedId);
      expect(root.resolvedProjectId).toBe(projectId);
      expect(root.revision).toBe(1);
      expect(root.completedAt).toBeNull();

      // Replaying the same client-generated ID with matching fields returns the original item without duplicating.
      const { item: replayed } = yield* service.create({
        id: fixedId,
        title: "Root project task",
        notes: "Detailed notes",
        home: { _tag: "project", projectId },
      });
      expect(replayed).toEqual(root);

      // Reusing an existing ID with conflicting content fails with WorkItemIdConflictError.
      const idConflict = yield* Effect.flip(
        service.create({
          id: fixedId,
          title: "Different retry title",
          home: { _tag: "environment" },
        }),
      );
      expect(idConflict._tag).toBe("WorkItemIdConflictError");

      // Child without explicit home inherits parent's home.
      const { item: inheritedChild } = yield* service.create({
        title: "Inherited child",
        parentId: root.id,
        status: "done",
      });
      expect(inheritedChild.home).toEqual({ _tag: "project", projectId });
      expect(inheritedChild.completedAt).toBe("2026-06-01T10:00:00.000Z");

      // Cross-home child: thread-homed child under a project-homed parent is allowed.
      const { item: threadChild } = yield* service.create({
        title: "Thread child",
        parentId: root.id,
        home: { _tag: "thread", threadId },
      });
      expect(threadChild.home).toEqual({ _tag: "thread", threadId });
      expect(threadChild.resolvedProjectId).toBe(projectId);

      // Scratch-project thread is allowed as a thread home, with resolvedProjectId = null.
      const { item: scratchThreadItem } = yield* service.create({
        title: "Scratch thread task",
        home: { _tag: "thread", threadId: scratchThreadId },
      });
      expect(scratchThreadItem.resolvedProjectId).toBeNull();

      const { item: refreshedRoot } = yield* service.get({ id: root.id });
      expect(refreshedRoot.children).toEqual({ total: 2, closed: 1 });
      expect(refreshedRoot.notes).toBe("Detailed notes");

      // List omits notes, filters by resolvedProjectId in SQL, and preserves sibling order under a parent.
      const projectItems = yield* service.list({ projectId });
      expect(new Set(projectItems.items.map((entry) => entry.id))).toEqual(
        new Set([root.id, inheritedChild.id, threadChild.id]),
      );
      expect(projectItems.totalCount).toBe(3);
      expect(projectItems.truncated).toBe(false);
      expect("notes" in projectItems.items[0]!).toBe(false);
      const rootChildren = yield* service.list({ parentId: root.id });
      expect(rootChildren.items.map((entry) => entry.id)).toEqual([
        inheritedChild.id,
        threadChild.id,
      ]);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "enforces revision conflicts, status completion timestamps, cycle detection, and sibling sort-key rebalancing",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const sql = yield* SqlClient.SqlClient;
      yield* TestClock.setTime(Date.parse("2026-06-02T12:00:00.000Z"));

      const { item: a } = yield* service.create({ title: "A" });
      const { item: b } = yield* service.create({ title: "B", parentId: a.id });
      const { item: c } = yield* service.create({ title: "C", parentId: b.id });

      // Self-cycle and deep descendant cycle are rejected.
      const selfCycle = yield* Effect.flip(service.update({ id: a.id, parentId: a.id }));
      expect(selfCycle._tag).toBe("WorkItemParentCycleError");

      const deepCycle = yield* Effect.flip(service.update({ id: a.id, parentId: c.id }));
      expect(deepCycle._tag).toBe("WorkItemParentCycleError");

      // Revision check on text update vs last-write-wins status update.
      const { item: aV2 } = yield* service.update({
        id: a.id,
        title: "A renamed",
        expectedRevision: 1,
      });
      expect(aV2.revision).toBe(2);

      const conflict = yield* Effect.flip(
        service.update({
          id: a.id,
          notes: "stale write",
          expectedRevision: 1,
        }),
      );
      expect(conflict._tag).toBe("WorkItemRevisionConflictError");
      if (conflict._tag === "WorkItemRevisionConflictError") {
        expect(conflict.expectedRevision).toBe(1);
        expect(conflict.actualRevision).toBe(2);
      }

      // Status-only update without expectedRevision succeeds and manages completedAt.
      const { item: aDone } = yield* service.update({ id: a.id, status: "done" });
      expect(aDone.revision).toBe(3);
      expect(aDone.completedAt).toBe("2026-06-02T12:00:00.000Z");

      yield* TestClock.setTime(Date.parse("2026-06-02T13:00:00.000Z"));
      const { item: aCanceled } = yield* service.update({ id: a.id, status: "canceled" });
      expect(aCanceled.completedAt).toBe("2026-06-02T12:00:00.000Z");

      const { item: aReopened } = yield* service.update({ id: a.id, status: "in_progress" });
      expect(aReopened.completedAt).toBeNull();

      // Corrupt/colliding sibling sort keys trigger deterministic rebalance without bumping siblings' revisions.
      const { item: s1 } = yield* service.create({
        id: WorkItemId.make("work-item:s1"),
        title: "S1",
      });
      const { item: s2 } = yield* service.create({
        id: WorkItemId.make("work-item:s2"),
        title: "S2",
      });
      yield* sql`UPDATE work_items SET sort_key = 'aa' WHERE id IN (${s1.id}, ${s2.id})`;

      const { item: s3 } = yield* service.create({
        title: "S3",
        placement: { _tag: "between", prevId: s1.id, nextId: s2.id },
      });
      const roots = yield* service.list({ parentId: null });
      const orderedIds = roots.items
        .toSorted((l, r) => (l.sortKey < r.sortKey ? -1 : l.sortKey > r.sortKey ? 1 : 0))
        .map((item) => item.id);
      expect(orderedIds.indexOf(s1.id)).toBeLessThan(orderedIds.indexOf(s3.id));
      expect(orderedIds.indexOf(s3.id)).toBeLessThan(orderedIds.indexOf(s2.id));
      // Rebalanced siblings kept their original revision.
      expect((yield* service.get({ id: s1.id })).item.revision).toBe(1);
      expect((yield* service.get({ id: s2.id })).item.revision).toBe(1);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "streams exact scoped upsert/remove deltas across scope transitions, cascade delete, and thread/project detach",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      yield* TestClock.setTime(Date.parse("2026-06-03T09:00:00.000Z"));

      const projectId = ProjectId.make("project:stream");
      const scratchProjectId = ProjectId.make("project:stream-scratch");
      const threadA = ThreadId.make("thread:stream-a");
      const threadB = ThreadId.make("thread:stream-b");
      const scratchThread = ThreadId.make("thread:stream-scratch");

      yield* seedProject({
        projectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/stream"),
      });
      yield* seedProject({
        projectId: scratchProjectId,
        workspaceRoot: scratchFolderRoot(config.baseDir, path),
      });
      yield* seedThread({ threadId: threadA, projectId });
      yield* seedThread({ threadId: threadB, projectId });
      yield* seedThread({ threadId: scratchThread, projectId: scratchProjectId });

      const threadEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
      const allEvents = yield* Queue.unbounded<WorkItemFeedEvent>();

      const threadFiber = yield* service
        .subscribe({ scope: { _tag: "thread", threadId: threadA } })
        .pipe(
          Stream.runForEach((event) => Queue.offer(threadEvents, event)),
          Effect.forkScoped,
        );
      const allFiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
        Stream.runForEach((event) => Queue.offer(allEvents, event)),
        Effect.forkScoped,
      );

      const initialThread = yield* Queue.take(threadEvents);
      const initialAll = yield* Queue.take(allEvents);
      expect(initialThread).toMatchObject({
        _tag: "snapshot",
        items: [],
        truncated: false,
        totalCount: 0,
      });
      expect(typeof initialThread.cursor).toBe("string");
      expect(initialAll).toMatchObject({
        _tag: "snapshot",
        items: [],
        truncated: false,
        totalCount: 0,
      });
      expect(typeof initialAll.cursor).toBe("string");

      // Create item owned by threadA (origin: user/web, threadId: null).
      const { item: received } = yield* service.create({
        title: "Received by A",
        home: { _tag: "thread", threadId: threadA },
      });
      const ev1 = yield* Queue.take(threadEvents);
      assert.equal(ev1._tag, "upsert");
      if (ev1._tag === "upsert") {
        expect(ev1.items.map((item) => item.id)).toEqual([received.id]);
      }
      yield* Queue.take(allEvents);

      // Create item created BY threadA for project (origin.threadId = threadA).
      const { item: createdByA } = yield* service.create({
        title: "Created by A for project",
        home: { _tag: "project", projectId },
        origin: { createdBy: "agent", creationSource: "mcp", threadId: threadA },
      });
      const ev2 = yield* Queue.take(threadEvents);
      assert.equal(ev2._tag, "upsert");
      if (ev2._tag === "upsert") {
        expect(ev2.items.map((item) => item.id)).toEqual([createdByA.id]);
      }
      yield* Queue.take(allEvents);

      // Move `received` to threadB -> leaves threadA scope and emits `remove` on threadA feed!
      yield* service.update({ id: received.id, home: { _tag: "thread", threadId: threadB } });
      const ev3 = yield* Queue.take(threadEvents);
      expect(ev3).toMatchObject({ _tag: "remove", ids: [received.id] });
      yield* Queue.take(allEvents);

      // Move `received` back to threadA and add a child + grandchild under it.
      yield* service.update({ id: received.id, home: { _tag: "thread", threadId: threadA } });
      const ev4 = yield* Queue.take(threadEvents);
      assert.equal(ev4._tag, "upsert");
      yield* Queue.take(allEvents);

      const { item: child } = yield* service.create({
        title: "Child",
        parentId: received.id,
      });
      yield* Queue.take(threadEvents);
      yield* Queue.take(allEvents);

      const { item: grandchild } = yield* service.create({
        title: "Grandchild",
        parentId: child.id,
      });
      yield* Queue.take(threadEvents);
      yield* Queue.take(allEvents);

      // Cascade delete `child`: removes `child` + `grandchild` and updates `received.children` to 0/0.
      const deleted = yield* service.delete({ id: child.id });
      expect(new Set(deleted.removedIds)).toEqual(new Set([child.id, grandchild.id]));

      const deleteUpsert = yield* Queue.take(threadEvents);
      const deleteRemove = yield* Queue.take(threadEvents);
      assert.equal(deleteUpsert._tag, "upsert");
      if (deleteUpsert._tag === "upsert") {
        expect(deleteUpsert.items).toHaveLength(1);
        expect(deleteUpsert.items[0]?.id).toBe(received.id);
        expect(deleteUpsert.items[0]?.children).toEqual({ total: 0, closed: 0 });
      }
      assert.equal(deleteRemove._tag, "remove");
      if (deleteRemove._tag === "remove") {
        expect(new Set(deleteRemove.ids)).toEqual(new Set([child.id, grandchild.id]));
      }
      yield* Queue.take(allEvents);
      yield* Queue.take(allEvents);

      // Detach threadA -> promotes `received` to live projectId and emits `remove` on threadA feed (since origin.threadId is null).
      const detachedCount = yield* service.detachThread(threadA);
      expect(detachedCount).toBe(1);
      expect((yield* service.get({ id: received.id })).item.home).toEqual({
        _tag: "project",
        projectId,
      });
      // Replay detachThread is idempotent (0 rows affected).
      expect(yield* service.detachThread(threadA)).toBe(0);

      const detachThreadEv = yield* Queue.take(threadEvents);
      expect(detachThreadEv).toMatchObject({ _tag: "remove", ids: [received.id] });
      const detachAllEv = yield* Queue.take(allEvents);
      assert.equal(detachAllEv._tag, "upsert");

      // Detach scratch thread -> promotes directly to environment!
      const { item: scratchItem } = yield* service.create({
        title: "Scratch work",
        home: { _tag: "thread", threadId: scratchThread },
      });
      yield* Queue.take(allEvents);
      expect(yield* service.detachThread(scratchThread)).toBe(1);
      expect((yield* service.get({ id: scratchItem.id })).item.home).toEqual({
        _tag: "environment",
      });
      yield* Queue.take(allEvents);

      // Detach project -> promotes both `received` and `createdByA` to environment!
      const detachedProjectCount = yield* service.detachProject(projectId);
      expect(detachedProjectCount).toBe(2);
      expect((yield* service.get({ id: received.id })).item.home).toEqual({ _tag: "environment" });
      expect((yield* service.get({ id: createdByA.id })).item.home).toEqual({
        _tag: "environment",
      });
      // `createdByA` keeps its historical origin.threadId = threadA, so threadA feed receives upsert (not remove).
      const detachProjectThreadEv = yield* Queue.take(threadEvents);
      assert.equal(detachProjectThreadEv._tag, "upsert");
      if (detachProjectThreadEv._tag === "upsert") {
        expect(detachProjectThreadEv.items.map((item) => item.id)).toEqual([createdByA.id]);
        expect(detachProjectThreadEv.items[0]?.home).toEqual({ _tag: "environment" });
        expect(detachProjectThreadEv.items[0]?.origin.threadId).toBe(threadA);
      }

      yield* Fiber.interrupt(threadFiber);
      yield* Fiber.interrupt(allFiber);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "reconciles project-homed work items left pointing at soft-deleted projects on startup",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const deletedProjectId = ProjectId.make("project:crashed-delete");
      const liveProjectId = ProjectId.make("project:still-alive");
      const orphanedId = WorkItemId.make("work-item:orphaned-by-crash");
      const healthyId = WorkItemId.make("work-item:healthy-project");

      yield* seedProject({
        projectId: deletedProjectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/crashed-delete"),
        deletedAt: "2026-06-04T09:00:00.000Z",
      });
      yield* seedProject({
        projectId: liveProjectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/still-alive"),
      });

      yield* sql`
        INSERT INTO work_items (
          id, title, notes, status, home_kind, home_project_id, home_thread_id,
          parent_id, sort_key, origin_created_by, origin_creation_source, origin_thread_id,
          revision, created_at, updated_at, completed_at
        ) VALUES
          (
            ${orphanedId}, 'Orphaned task', '', 'todo', 'project', ${deletedProjectId}, NULL,
            NULL, 'a0', 'user', 'web', NULL,
            1, '2026-06-04T08:00:00.000Z', '2026-06-04T08:00:00.000Z', NULL
          ),
          (
            ${healthyId}, 'Healthy task', '', 'todo', 'project', ${liveProjectId}, NULL,
            NULL, 'a1', 'user', 'web', NULL,
            1, '2026-06-04T08:00:00.000Z', '2026-06-04T08:00:00.000Z', NULL
          )
      `;

      yield* TestClock.setTime(Date.parse("2026-06-04T10:00:00.000Z"));

      yield* Effect.gen(function* () {
        const service = yield* WorkItemService.WorkItemService;
        const { item: orphaned } = yield* service.get({ id: orphanedId });
        const { item: healthy } = yield* service.get({ id: healthyId });
        expect(orphaned.home).toEqual({ _tag: "environment" });
        expect(orphaned.resolvedProjectId).toBeNull();
        expect(orphaned.revision).toBe(2);
        expect(orphaned.updatedAt).toBe("2026-06-04T10:00:00.000Z");
        expect(healthy.home).toEqual({ _tag: "project", projectId: liveProjectId });
        expect(healthy.revision).toBe(1);
      }).pipe(Effect.provide(WorkItemService.layer));
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerMemory.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-boot-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "caps subscribe snapshots at WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT, flags truncation, and keeps open children's ancestors",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* WorkItemService.WorkItemService;
      const limit = WorkItemService.WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT;
      const closedParentId = WorkItemId.make("work-item:closed-parent-tail");
      const openChildId = WorkItemId.make("work-item:open-child-tail");

      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let i = 0; i < limit; i += 1) {
            const id = WorkItemId.make(`work-item:closed-${String(i).padStart(4, "0")}`);
            const sortKey = `a${String(i).padStart(4, "0")}`;
            yield* sql`
              INSERT INTO work_items (
                id, title, notes, status, home_kind, home_project_id, home_thread_id,
                parent_id, sort_key, origin_created_by, origin_creation_source, origin_thread_id,
                revision, created_at, updated_at, completed_at
              ) VALUES (
                ${id}, ${`Closed ${i}`}, '', 'done', 'environment', NULL, NULL,
                NULL, ${sortKey}, 'user', 'web', NULL,
                1, '2026-06-05T08:00:00.000Z', '2026-06-05T08:00:00.000Z', '2026-06-05T08:00:00.000Z'
              )
            `;
          }
          // Closed parent sorts after the cap, while its open child survives the cap and must pull it in.
          yield* sql`
            INSERT INTO work_items (
              id, title, notes, status, home_kind, home_project_id, home_thread_id,
              parent_id, sort_key, origin_created_by, origin_creation_source, origin_thread_id,
              revision, created_at, updated_at, completed_at
            ) VALUES
              (
                ${closedParentId}, 'Closed parent past cap', '', 'done', 'environment', NULL, NULL,
                NULL, 'zzzy', 'user', 'web', NULL,
                1, '2026-06-05T08:00:00.000Z', '2026-06-05T08:00:00.000Z', '2026-06-05T08:00:00.000Z'
              ),
              (
                ${openChildId}, 'Open child sorted last', '', 'todo', 'environment', NULL, NULL,
                ${closedParentId}, 'zzzz', 'user', 'web', NULL,
                1, '2026-06-05T08:00:00.000Z', '2026-06-05T08:00:00.000Z', NULL
              )
          `;
        }),
      );

      const events = yield* Queue.unbounded<WorkItemFeedEvent>();
      const subscriber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const snapshot = yield* Queue.take(events);
      assert.strictEqual(snapshot._tag, "snapshot");
      if (snapshot._tag === "snapshot") {
        expect(snapshot.truncated).toBe(true);
        expect(snapshot.totalCount).toBe(limit + 2);
        const ids = new Set(snapshot.items.map((item) => item.id));
        expect(ids.has(openChildId)).toBe(true);
        expect(ids.has(closedParentId)).toBe(true);
        expect(snapshot.items.at(-1)?.id).toBe(openChildId);
      }
      yield* Fiber.interrupt(subscriber);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "delivers concurrent updates in monotonic revision order without leaving subscribers stale or resurrecting moved thread items",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("project:concurrent");
      const threadA = ThreadId.make("thread:concurrent-a");
      const threadB = ThreadId.make("thread:concurrent-b");
      yield* seedProject({
        projectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/concurrent"),
      });
      yield* seedThread({ threadId: threadA, projectId });
      yield* seedThread({ threadId: threadB, projectId });

      const { item: created } = yield* service.create({
        title: "Initial",
        home: { _tag: "thread", threadId: threadA },
      });

      const allEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
      const threadAEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
      const allFiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
        Stream.runForEach((event) => Queue.offer(allEvents, event)),
        Effect.forkScoped,
      );
      const threadFiber = yield* service
        .subscribe({ scope: { _tag: "thread", threadId: threadA } })
        .pipe(
          Stream.runForEach((event) => Queue.offer(threadAEvents, event)),
          Effect.forkScoped,
        );

      yield* Queue.take(allEvents);
      yield* Queue.take(threadAEvents);

      // Fire 8 concurrent updates against the same item.
      yield* Effect.all(
        Array.from({ length: 8 }, (_, index) =>
          service.update({ id: created.id, title: `Concurrent ${index}` }),
        ),
        { concurrency: "unbounded" },
      );

      const { item: dbAfterEdits } = yield* service.get({ id: created.id });
      expect(dbAfterEdits.revision).toBe(9);

      let maxSeenRevision = 1;
      let latestTitle = "";
      for (let i = 0; i < 8; i += 1) {
        const event = yield* Queue.take(allEvents);
        assert.strictEqual(event._tag, "upsert");
        if (event._tag === "upsert") {
          const item = event.items.find((entry) => entry.id === created.id);
          assert.isDefined(item);
          // Every delivered batch must be monotonically non-decreasing in revision!
          expect(item!.revision).toBeGreaterThanOrEqual(maxSeenRevision);
          maxSeenRevision = item!.revision;
          latestTitle = item!.title;
        }
      }
      expect(maxSeenRevision).toBe(dbAfterEdits.revision);
      expect(latestTitle).toBe(dbAfterEdits.title);

      // Drain threadA updates then concurrently move the item to threadB while editing its title.
      for (let i = 0; i < 8; i += 1) {
        yield* Queue.take(threadAEvents);
      }
      yield* Effect.all(
        [
          service.update({ id: created.id, home: { _tag: "thread", threadId: threadB } }),
          service.update({ id: created.id, title: "After move" }),
        ],
        { concurrency: "unbounded" },
      );

      // Drain threadA: once removed from threadA, the item must never reappear as a ghost.
      let removedFromA = false;
      const moveEvent1 = yield* Queue.take(threadAEvents);
      if (moveEvent1._tag === "remove") {
        removedFromA = moveEvent1.ids.includes(created.id);
      } else if (moveEvent1._tag === "upsert") {
        const moveEvent2 = yield* Queue.take(threadAEvents);
        assert.strictEqual(moveEvent2._tag, "remove");
        if (moveEvent2._tag === "remove") {
          removedFromA = moveEvent2.ids.includes(created.id);
        }
      }
      expect(removedFromA).toBe(true);

      // Creating a second item in threadA proves no stale ghost upsert for `created` remained queued ahead of it.
      const { item: sentinel } = yield* service.create({
        title: "Sentinel",
        home: { _tag: "thread", threadId: threadA },
      });
      const sentinelEvent = yield* Queue.take(threadAEvents);
      assert.strictEqual(sentinelEvent._tag, "upsert");
      if (sentinelEvent._tag === "upsert") {
        expect(sentinelEvent.items.map((item) => item.id)).toEqual([sentinel.id]);
      }

      yield* Fiber.interrupt(allFiber);
      yield* Fiber.interrupt(threadFiber);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "preserves revision on no-op updates and broadcasts both parents' child counts on reparent",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      yield* TestClock.setTime(Date.parse("2026-06-06T08:00:00.000Z"));

      const { item: parentA } = yield* service.create({ title: "Parent A" });
      const { item: parentB } = yield* service.create({ title: "Parent B" });
      const { item: child } = yield* service.create({
        title: "Child task",
        parentId: parentA.id,
        status: "done",
      });

      const events = yield* Queue.unbounded<WorkItemFeedEvent>();
      const subscriber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      yield* Queue.take(events); // initial snapshot

      // Stale expectedRevision still fails even when field values match.
      const { item: renamedChild } = yield* service.update({
        id: child.id,
        title: "Child renamed",
        expectedRevision: 1,
      });
      expect(renamedChild.revision).toBe(2);
      yield* Queue.take(events);

      const staleNoop = yield* Effect.flip(
        service.update({
          id: child.id,
          title: "Child renamed",
          expectedRevision: 1,
        }),
      );
      expect(staleNoop._tag).toBe("WorkItemRevisionConflictError");

      // True no-op update (same fields + in-place placement) does not bump revision, updatedAt, or emit PubSub noise.
      yield* TestClock.setTime(Date.parse("2026-06-06T09:00:00.000Z"));
      const { item: unchanged } = yield* service.update({
        id: child.id,
        title: "Child renamed",
        status: "done",
        placement: { _tag: "start" },
        expectedRevision: 2,
      });
      expect(unchanged).toEqual(renamedChild);

      // Reparenting child from parentA to parentB updates child + BOTH parents in one live upsert.
      const { item: moved } = yield* service.update({
        id: child.id,
        parentId: parentB.id,
      });
      expect(moved.revision).toBe(3);

      const nextEvent = yield* Queue.take(events);
      assert.strictEqual(nextEvent._tag, "upsert");
      if (nextEvent._tag === "upsert") {
        const byId = new Map(nextEvent.items.map((item) => [item.id, item]));
        expect(byId.get(child.id)?.parentId).toBe(parentB.id);
        expect(byId.get(parentA.id)?.children).toEqual({ total: 0, closed: 0 });
        expect(byId.get(parentB.id)?.children).toEqual({ total: 1, closed: 1 });
      }
      yield* Fiber.interrupt(subscriber);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect(
  "never resurrects a deleted item on a reconnecting subscriber when a broadcast fetch is delayed",
  () =>
    Effect.gen(function* () {
      const enteredBroadcastRealPath = yield* Deferred.make<void>();
      const releaseBroadcastRealPath = yield* Deferred.make<void>();
      let interceptCountdown = 0;

      const gatedFileSystemLayer = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const base = yield* FileSystem.FileSystem;
          return FileSystem.FileSystem.of({
            ...base,
            realPath: (targetPath) =>
              Effect.gen(function* () {
                if (interceptCountdown > 0) {
                  interceptCountdown -= 1;
                  if (interceptCountdown === 0) {
                    yield* Deferred.succeed(enteredBroadcastRealPath, undefined);
                    yield* Deferred.await(releaseBroadcastRealPath);
                  }
                }
                return yield* base.realPath(targetPath);
              }),
          });
        }),
      );

      const gatedLayer = WorkItemService.layer.pipe(
        Layer.provideMerge(gatedFileSystemLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-ghost-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WorkItemService.WorkItemService;
          const { item: victim } = yield* service.create({ title: "Will be deleted" });

          // Client S1 subscribes on `all`.
          const s1Events = yield* Queue.unbounded<WorkItemFeedEvent>();
          const s1Fiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
            Stream.runForEach((event) => Queue.offer(s1Events, event)),
            Effect.forkScoped,
          );
          yield* Queue.take(s1Events); // S1 initial snapshot

          // Skip update's 2 queryDetailById calls; pause on the 3rd realPath (broadcaster's fetchSummariesByIds).
          interceptCountdown = 3;
          yield* service.update({ id: victim.id, title: "Edited right before delete" });
          yield* Deferred.await(enteredBroadcastRealPath);

          // S1 disconnects (subscriberCount -> 0), then victim is deleted while broadcast is held.
          yield* Fiber.interrupt(s1Fiber);
          yield* service.delete({ id: victim.id });

          // Reconnecting client S2 starts subscribing while the stale broadcast is still in flight.
          const s2Events = yield* Queue.unbounded<WorkItemFeedEvent>();
          const s2Fiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
            Stream.runForEach((event) => Queue.offer(s2Events, event)),
            Effect.forkScoped,
          );

          // Release the held broadcast fetch: broadcastGate linearizes it strictly before S2's subscribe.
          yield* Deferred.succeed(releaseBroadcastRealPath, undefined);

          const s2Snapshot = yield* Queue.take(s2Events);
          expect(s2Snapshot).toMatchObject({
            _tag: "snapshot",
            items: [],
            truncated: false,
            totalCount: 0,
          });

          // Flush with a sentinel create: S2 must receive ONLY sentinel and never the deleted victim.
          const { item: sentinel } = yield* service.create({ title: "Sentinel after reconnect" });
          const nextEvent = yield* Queue.take(s2Events);
          assert.strictEqual(nextEvent._tag, "upsert");
          if (nextEvent._tag === "upsert") {
            expect(nextEvent.items.map((item) => item.id)).toEqual([sentinel.id]);
          }
          yield* Fiber.interrupt(s2Fiber);
        }),
      ).pipe(Effect.provide(gatedLayer));
    }),
);

it.effect(
  "delivers a delete committed during subscribe's snapshot or delta-resume readScratchKeys yield",
  () =>
    Effect.gen(function* () {
      let enteredRealPath = yield* Deferred.make<void>();
      let releaseRealPath = yield* Deferred.make<void>();
      let interceptCountdown = 0;

      const gatedFileSystemLayer = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const base = yield* FileSystem.FileSystem;
          return FileSystem.FileSystem.of({
            ...base,
            realPath: (targetPath) =>
              Effect.gen(function* () {
                if (interceptCountdown > 0) {
                  interceptCountdown -= 1;
                  if (interceptCountdown === 0) {
                    const entered = enteredRealPath;
                    const release = releaseRealPath;
                    yield* Deferred.succeed(entered, undefined);
                    yield* Deferred.await(release);
                  }
                }
                return yield* base.realPath(targetPath);
              }),
          });
        }),
      );

      const gatedLayer = WorkItemService.layer.pipe(
        Layer.provideMerge(gatedFileSystemLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "work-items-sub-yield-" }),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      const applyEvent = (
        state: Map<WorkItemId, WorkItemSummary>,
        event: WorkItemFeedEvent,
      ): void => {
        if (event._tag === "snapshot") {
          state.clear();
          for (const item of event.items) state.set(item.id, item);
        } else if (event._tag === "upsert") {
          for (const item of event.items) state.set(item.id, item);
        } else {
          for (const id of event.ids) state.delete(id);
        }
      };

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* WorkItemService.WorkItemService;

          // 1. Delete during initial snapshot's readScratchKeys() yield after SQL rows are read.
          const { item: victim1 } = yield* service.create({
            title: "Deleted during snapshot yield",
          });
          const s1Events = yield* Queue.unbounded<WorkItemFeedEvent>();
          interceptCountdown = 1;
          const s1Fiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
            Stream.runForEach((event) => Queue.offer(s1Events, event)),
            Effect.forkScoped,
          );
          yield* Deferred.await(enteredRealPath);

          yield* service.delete({ id: victim1.id });
          yield* Deferred.succeed(releaseRealPath, undefined);

          const { item: sentinel1 } = yield* service.create({ title: "Sentinel 1" });
          const s1State = new Map<WorkItemId, WorkItemSummary>();
          let sawVictimInSnapshot = false;
          let sawVictimRemoved = false;
          let cursorAfterSentinel1: string | undefined;
          while (!s1State.has(sentinel1.id)) {
            const event = yield* Queue.take(s1Events);
            if (event._tag === "snapshot" && event.items.some((item) => item.id === victim1.id)) {
              sawVictimInSnapshot = true;
            }
            if (event._tag === "remove" && event.ids.includes(victim1.id)) {
              sawVictimRemoved = true;
            }
            applyEvent(s1State, event);
            if (event.cursor !== undefined) cursorAfterSentinel1 = event.cursor;
          }
          expect(sawVictimInSnapshot).toBe(true);
          expect(sawVictimRemoved).toBe(true);
          expect([...s1State.keys()]).toEqual([sentinel1.id]);
          expect(cursorAfterSentinel1).toBeDefined();
          yield* Fiber.interrupt(s1Fiber);

          // 2. Delete during delta-resume's readScratchKeys() yield after SQL resume rows are read.
          yield* service.update({ id: sentinel1.id, title: "Updated while disconnected" });
          enteredRealPath = yield* Deferred.make<void>();
          releaseRealPath = yield* Deferred.make<void>();
          const s2Events = yield* Queue.unbounded<WorkItemFeedEvent>();
          const s2State = new Map<WorkItemId, WorkItemSummary>(s1State);
          interceptCountdown = 1;
          const s2Fiber = yield* service
            .subscribe({ scope: { _tag: "all" }, afterCursor: cursorAfterSentinel1 })
            .pipe(
              Stream.runForEach((event) => Queue.offer(s2Events, event)),
              Effect.forkScoped,
            );
          yield* Deferred.await(enteredRealPath);

          yield* service.delete({ id: sentinel1.id });
          yield* Deferred.succeed(releaseRealPath, undefined);

          const { item: sentinel2 } = yield* service.create({ title: "Sentinel 2" });
          let sawSentinel1Removed = false;
          while (!s2State.has(sentinel2.id)) {
            const event = yield* Queue.take(s2Events);
            if (event._tag === "remove" && event.ids.includes(sentinel1.id)) {
              sawSentinel1Removed = true;
            }
            applyEvent(s2State, event);
          }
          expect(sawSentinel1Removed).toBe(true);
          expect([...s2State.keys()]).toEqual([sentinel2.id]);
          yield* Fiber.interrupt(s2Fiber);
        }),
      ).pipe(Effect.provide(gatedLayer));
    }),
);

it.effect(
  "enforces last-write-wins on status-only updates, rejects conflicting duplicate create ids, and bounds per-home root sort keys",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const projectA = ProjectId.make("project:bounds-a");
      const projectB = ProjectId.make("project:bounds-b");
      yield* seedProject({
        projectId: projectA,
        workspaceRoot: path.resolve(config.baseDir, "repos/bounds-a"),
      });
      yield* seedProject({
        projectId: projectB,
        workspaceRoot: path.resolve(config.baseDir, "repos/bounds-b"),
      });

      // Duplicate create id with identical fields is idempotent; differing payload fails with WorkItemIdConflictError.
      const dupId = WorkItemId.make("work-item:dup-check");
      const first = yield* service.create({
        id: dupId,
        title: "Original",
        notes: "Body",
        home: { _tag: "project", projectId: projectA },
      });
      const replay = yield* service.create({
        id: dupId,
        title: "Original",
        notes: "Body",
        home: { _tag: "project", projectId: projectA },
      });
      expect(replay.item).toEqual(first.item);

      const conflicting = yield* Effect.flip(
        service.create({
          id: dupId,
          title: "Different title",
          home: { _tag: "project", projectId: projectA },
        }),
      );
      expect(conflicting._tag).toBe("WorkItemIdConflictError");

      // Status-only update with stale expectedRevision is last-write-wins, while title/notes edits reject stale revisions.
      const edited = yield* service.update({ id: dupId, notes: "Edited notes" });
      expect(edited.item.revision).toBe(2);

      const statusLww = yield* service.update({
        id: dupId,
        status: "done",
        expectedRevision: 1,
      });
      expect(statusLww.item.status).toBe("done");
      expect(statusLww.item.revision).toBe(3);

      const staleText = yield* Effect.flip(
        service.update({ id: dupId, title: "Stale title", expectedRevision: 1 }),
      );
      expect(staleText._tag).toBe("WorkItemRevisionConflictError");

      // Per-home root ordering keeps projectA and projectB independent, uses O(log N) keys (<= 4 chars),
      // and surfaces the newest created item in list(limit: 25) with exact totalCount + truncated.
      const createdInB: Array<WorkItemId> = [];
      for (let i = 0; i < 200; i += 1) {
        yield* TestClock.adjust("1 second");
        const { item } = yield* service.create({
          title: `B root ${i}`,
          home: { _tag: "project", projectId: projectB },
        });
        createdInB.push(item.id);
      }
      const recentB = yield* service.list({ projectId: projectB, limit: 25 });
      expect(recentB.items).toHaveLength(25);
      expect(recentB.totalCount).toBe(200);
      expect(recentB.truncated).toBe(true);
      expect(recentB.items[0]?.id).toBe(createdInB.at(-1));

      const listedB = yield* service.list({ projectId: projectB, limit: 300 });
      expect(listedB.totalCount).toBe(200);
      expect(listedB.truncated).toBe(false);
      const bySortKey = listedB.items.toSorted((l, r) =>
        l.sortKey < r.sortKey ? -1 : l.sortKey > r.sortKey ? 1 : l.id.localeCompare(r.id),
      );
      expect(bySortKey.map((item) => item.id)).toEqual(createdInB);
      for (const item of listedB.items) {
        expect(item.sortKey.length).toBeLessThanOrEqual(4);
      }
      // Project A's single root key was untouched by Project B's appends.
      const afterA = yield* service.get({ id: dupId });
      expect(afterA.item.sortKey).toBe(first.item.sortKey);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "appends detached roots without interleaving or duplicate keys and adopts parent home for subtrees on reparent",
  () =>
    Effect.gen(function* () {
      const service = yield* WorkItemService.WorkItemService;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const projectId = ProjectId.make("project:detach-order");
      const threadId = ThreadId.make("thread:detach-order");
      yield* seedProject({
        projectId,
        workspaceRoot: path.resolve(config.baseDir, "repos/detach-order"),
      });
      yield* seedThread({ threadId, projectId });

      // Existing environment root + 3 project roots + 3 thread roots (every list starts at "a0").
      const { item: envExisting } = yield* service.create({ title: "Env-existing" });
      const pIds: Array<WorkItemId> = [];
      for (const title of ["P-first", "P-second", "P-third"]) {
        const { item } = yield* service.create({ title, home: { _tag: "project", projectId } });
        pIds.push(item.id);
      }
      const tIds: Array<WorkItemId> = [];
      for (const title of ["T-first", "T-second", "T-third"]) {
        const { item } = yield* service.create({ title, home: { _tag: "thread", threadId } });
        tIds.push(item.id);
      }

      // Reparenting an env item + its child under a thread-homed parent without explicit home adopts threadId for both.
      const { item: envParent } = yield* service.create({ title: "Env parent to reparent" });
      const { item: envGrandchild } = yield* service.create({
        title: "Env grandchild",
        parentId: envParent.id,
      });
      yield* service.update({ id: envParent.id, parentId: tIds[0]! });
      expect((yield* service.get({ id: envParent.id })).item.home).toEqual({
        _tag: "thread",
        threadId,
      });
      expect((yield* service.get({ id: envGrandchild.id })).item.home).toEqual({
        _tag: "thread",
        threadId,
      });

      // Direct home change moves descendants sharing the old home while leaving differently-homed subtasks intact.
      const { item: directParent } = yield* service.create({
        title: "Direct home parent",
        home: { _tag: "thread", threadId },
      });
      const { item: sameHomeChild } = yield* service.create({
        title: "Same-home child",
        parentId: directParent.id,
      });
      const { item: pinnedEnvChild } = yield* service.create({
        title: "Pinned env child",
        parentId: directParent.id,
        home: { _tag: "environment" },
      });
      yield* service.update({ id: directParent.id, home: { _tag: "project", projectId } });
      expect((yield* service.get({ id: sameHomeChild.id })).item.home).toEqual({
        _tag: "project",
        projectId,
      });
      expect((yield* service.get({ id: pinnedEnvChild.id })).item.home).toEqual({
        _tag: "environment",
      });

      // Delete + authoritative restore preserves exact sortKey order, origin, timestamps, revision, notes, and thread feed.
      const undoThreadEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
      const undoThreadSub = yield* service.subscribe({ scope: { _tag: "thread", threadId } }).pipe(
        Stream.runForEach((event) => Queue.offer(undoThreadEvents, event)),
        Effect.forkScoped,
      );
      yield* Queue.take(undoThreadEvents);

      const { item: undoFirst } = yield* service.create({
        title: "Undo-first",
        home: { _tag: "project", projectId },
        origin: { createdBy: "agent", creationSource: "mcp", threadId },
      });
      yield* Queue.take(undoThreadEvents);
      const { item: undoSecond } = yield* service.create({
        title: "Undo-second",
        notes: "Keep exact notes",
        status: "done",
        home: { _tag: "project", projectId },
        origin: { createdBy: "agent", creationSource: "mcp", threadId },
      });
      yield* Queue.take(undoThreadEvents);
      const { item: undoThird } = yield* service.create({
        title: "Undo-third",
        home: { _tag: "project", projectId },
        origin: { createdBy: "agent", creationSource: "mcp", threadId },
      });
      yield* Queue.take(undoThreadEvents);

      const deletedMiddle = yield* service.delete({ id: undoSecond.id });
      expect(deletedMiddle.removedItems).toHaveLength(1);
      expect(deletedMiddle.removedItems[0]?.notes).toBe("Keep exact notes");
      expect(yield* Queue.take(undoThreadEvents)).toMatchObject({
        _tag: "remove",
        ids: [undoSecond.id],
      });

      const restoredMiddle = yield* service.restore({ id: undoSecond.id });
      expect(restoredMiddle.items).toHaveLength(1);
      expect(restoredMiddle.items[0]).toMatchObject({
        id: undoSecond.id,
        title: "Undo-second",
        notes: "Keep exact notes",
        status: "done",
        sortKey: undoSecond.sortKey,
        origin: undoSecond.origin,
        createdAt: undoSecond.createdAt,
        completedAt: undoSecond.completedAt,
        revision: undoSecond.revision,
      });
      const restoredFeedEvent = yield* Queue.take(undoThreadEvents);
      expect(restoredFeedEvent._tag).toBe("upsert");
      if (restoredFeedEvent._tag === "upsert") {
        expect(restoredFeedEvent.items.map((item) => item.id)).toContain(undoSecond.id);
      }
      yield* Fiber.interrupt(undoThreadSub);

      // Clean up undo fixture tasks before detach assertions below.
      yield* service.delete({ id: undoFirst.id });
      yield* service.delete({ id: undoSecond.id });
      yield* service.delete({ id: undoThird.id });

      // Delete returns removedItems ordered parents-before-children with notes and restore brings back the full subtree.
      yield* service.update({ id: sameHomeChild.id, notes: "Keep this body for undo" });
      const deletedSubtree = yield* service.delete({ id: directParent.id });
      expect(deletedSubtree.removedItems.map((item) => item.id)).toEqual([
        directParent.id,
        sameHomeChild.id,
        pinnedEnvChild.id,
      ]);
      expect(deletedSubtree.removedItems[1]?.notes).toBe("Keep this body for undo");
      const restoredSubtree = yield* service.restore({ id: directParent.id });
      expect(restoredSubtree.items.map((item) => item.id)).toEqual([
        directParent.id,
        sameHomeChild.id,
        pinnedEnvChild.id,
      ]);
      expect((yield* service.get({ id: sameHomeChild.id })).item.notes).toBe(
        "Keep this body for undo",
      );
      yield* service.delete({ id: directParent.id });

      // Single-home list returns manual depth-first order (each root followed by its subtasks) with homeLabel + 1-based sibling positions.
      const { item: sub1 } = yield* service.create({
        title: "P-third-sub-1",
        parentId: pIds[2]!,
      });
      const { item: sub2 } = yield* service.create({
        title: "P-third-sub-2",
        parentId: pIds[2]!,
      });
      const manualProjectList = yield* service.list({ home: { _tag: "project", projectId } });
      expect(manualProjectList.order).toBe("manual");
      expect(
        manualProjectList.items.map((item) => [item.title, item.position, item.homeLabel]),
      ).toEqual([
        ["P-first", 1, "Project project:detach-order"],
        ["P-second", 2, "Project project:detach-order"],
        ["P-third", 3, "Project project:detach-order"],
        ["P-third-sub-1", 1, "Project project:detach-order"],
        ["P-third-sub-2", 2, "Project project:detach-order"],
      ]);
      yield* service.delete({ id: sub1.id });
      yield* service.delete({ id: sub2.id });

      // Detaching threadId appends T-first..T-third strictly after P-first..P-third with 6 unique sort keys.
      yield* service.detachThread(threadId);
      const projectRoots = (yield* service.list({ projectId, parentId: null })).items.toSorted(
        (l, r) => (l.sortKey < r.sortKey ? -1 : l.sortKey > r.sortKey ? 1 : 0),
      );
      expect(projectRoots.map((item) => item.id)).toEqual([...pIds, ...tIds]);
      expect(new Set(projectRoots.map((item) => item.sortKey)).size).toBe(6);

      // Detaching projectId appends all 6 project roots strictly after Env-existing with 7 unique sort keys.
      yield* service.detachProject(projectId);
      const envRoots = (yield* service.list({ parentId: null })).items.toSorted((l, r) =>
        l.sortKey < r.sortKey ? -1 : l.sortKey > r.sortKey ? 1 : 0,
      );
      expect(envRoots.map((item) => item.id)).toEqual([envExisting.id, ...pIds, ...tIds]);
      expect(new Set(envRoots.map((item) => item.sortKey)).size).toBe(7);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "delivers remove deltas and resyncs in-stream with a fresh snapshot when a post-commit broadcast fetch fails",
  () =>
    Effect.gen(function* () {
      let skipRealPathsBeforeFail = 0;
      let failRemainingRealPaths = 0;
      const failingFsLayer = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const base = yield* FileSystem.FileSystem;
          return FileSystem.FileSystem.of({
            ...base,
            realPath: (targetPath) => {
              if (skipRealPathsBeforeFail > 0) {
                skipRealPathsBeforeFail -= 1;
                return base.realPath(targetPath);
              }
              if (failRemainingRealPaths > 0) {
                failRemainingRealPaths -= 1;
                return Effect.die("simulated broadcast fetch defect");
              }
              return base.realPath(targetPath);
            },
          });
        }),
      );
      const faultLayer = WorkItemService.layer.pipe(
        Layer.provideMerge(failingFsLayer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-fault-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const faultService = yield* WorkItemService.WorkItemService;
          const { item: p } = yield* faultService.create({ title: "Fault parent" });
          const { item: c } = yield* faultService.create({ title: "Fault child", parentId: p.id });

          const events = yield* Queue.unbounded<WorkItemFeedEvent>();
          const subscriber = yield* faultService.subscribe({ scope: { _tag: "all" } }).pipe(
            Stream.runForEach((event) => Queue.offer(events, event)),
            Effect.forkScoped,
          );
          const initial = yield* Queue.take(events);
          assert.strictEqual(initial._tag, "snapshot");

          // Skip the in-transaction delete readScratchKeys() call and fail ONLY the broadcaster's
          // post-commit fetch on delete(c.id); subscriber must receive remove(c.id), then an
          // in-stream resync snapshot with p.children.total === 0, and stay alive for later writes.
          skipRealPathsBeforeFail = 1;
          failRemainingRealPaths = 1;
          yield* faultService.delete({ id: c.id });

          const removeEvent = yield* Queue.take(events);
          expect(removeEvent).toMatchObject({ _tag: "remove", ids: [c.id] });

          const resyncSnapshot = yield* Queue.take(events);
          assert.strictEqual(resyncSnapshot._tag, "snapshot");
          if (resyncSnapshot._tag === "snapshot") {
            expect(resyncSnapshot.items.map((item) => item.id)).toEqual([p.id]);
            expect(resyncSnapshot.items[0]?.children).toEqual({ total: 0, closed: 0 });
          }

          // Stream remains alive after resync and delivers subsequent live upserts.
          const { item: after } = yield* faultService.create({ title: "After resync" });
          const nextLive = yield* Queue.take(events);
          assert.strictEqual(nextLive._tag, "upsert");
          if (nextLive._tag === "upsert") {
            expect(nextLive.items.map((item) => item.id)).toEqual([after.id]);
          }
          yield* Fiber.interrupt(subscriber);
        }),
      ).pipe(Effect.provide(faultLayer));
    }),
);

it.effect(
  "preserves acyclicity, child counts, bounded sort keys, and live feed parity under seeded randomized SQL operations",
  () =>
    Effect.gen(function* () {
      const runSeed = (seed: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* WorkItemService.WorkItemService;
            const config = yield* ServerConfig.ServerConfig;
            const path = yield* Path.Path;
            const projectA = ProjectId.make(`project:rand-a-${seed}`);
            const projectB = ProjectId.make(`project:rand-b-${seed}`);
            const thread1 = ThreadId.make(`thread:rand-1-${seed}`);
            const thread2 = ThreadId.make(`thread:rand-2-${seed}`);
            yield* seedProject({
              projectId: projectA,
              workspaceRoot: path.resolve(config.baseDir, `repos/rand-a-${seed}`),
            });
            yield* seedProject({
              projectId: projectB,
              workspaceRoot: path.resolve(config.baseDir, `repos/rand-b-${seed}`),
            });
            yield* seedThread({ threadId: thread1, projectId: projectA });
            yield* seedThread({ threadId: thread2, projectId: projectB });

            const allEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
            const thread1Events = yield* Queue.unbounded<WorkItemFeedEvent>();
            const allFiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
              Stream.runForEach((event) => Queue.offer(allEvents, event)),
              Effect.forkScoped,
            );
            const thread1Fiber = yield* service
              .subscribe({ scope: { _tag: "thread", threadId: thread1 } })
              .pipe(
                Stream.runForEach((event) => Queue.offer(thread1Events, event)),
                Effect.forkScoped,
              );

            const foldEvent = (map: Map<WorkItemId, WorkItemSummary>, event: WorkItemFeedEvent) => {
              if (event._tag === "snapshot") {
                map.clear();
                for (const item of event.items) map.set(item.id, item);
              } else if (event._tag === "upsert") {
                for (const item of event.items) {
                  const prev = map.get(item.id);
                  if (prev === undefined || item.revision >= prev.revision) {
                    map.set(item.id, item);
                  }
                }
              } else {
                for (const id of event.ids) map.delete(id);
              }
            };

            const allState = new Map<WorkItemId, WorkItemSummary>();
            const thread1State = new Map<WorkItemId, WorkItemSummary>();
            foldEvent(allState, yield* Queue.take(allEvents));
            foldEvent(thread1State, yield* Queue.take(thread1Events));

            let rng = seed >>> 0;
            const nextInt = (max: number) => {
              rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
              return rng % max;
            };
            const homes = [
              { _tag: "environment" as const },
              { _tag: "project" as const, projectId: projectA },
              { _tag: "project" as const, projectId: projectB },
              { _tag: "thread" as const, threadId: thread1 },
              { _tag: "thread" as const, threadId: thread2 },
            ];
            const statuses = ["todo", "in_progress", "done", "canceled"] as const;
            const knownIds: Array<WorkItemId> = [];

            const executeStep = (step: number) =>
              Effect.gen(function* () {
                const roll = nextInt(100);
                if (knownIds.length < 4 || roll < 32) {
                  const parentId =
                    knownIds.length > 0 && nextInt(2) === 0
                      ? knownIds[nextInt(knownIds.length)]!
                      : null;
                  const created = yield* service
                    .create({
                      title: `Task ${seed}-${step}`,
                      status: statuses[nextInt(statuses.length)]!,
                      home: homes[nextInt(homes.length)]!,
                      parentId,
                      placement: nextInt(2) === 0 ? { _tag: "start" } : { _tag: "end" },
                    })
                    .pipe(Effect.option);
                  if (created._tag === "Some") {
                    knownIds.push(created.value.item.id);
                  }
                } else if (roll < 75) {
                  const id = knownIds[nextInt(knownIds.length)]!;
                  const candidateParent =
                    nextInt(3) === 0 ? null : knownIds[nextInt(knownIds.length)]!;
                  yield* service
                    .update({
                      id,
                      ...(nextInt(2) === 0 ? { status: statuses[nextInt(statuses.length)]! } : {}),
                      ...(nextInt(3) === 0 ? { home: homes[nextInt(homes.length)]! } : {}),
                      ...(nextInt(3) === 0 ? { parentId: candidateParent } : {}),
                      ...(nextInt(3) === 0
                        ? { placement: nextInt(2) === 0 ? { _tag: "start" } : { _tag: "end" } }
                        : {}),
                    })
                    .pipe(Effect.ignore);
                } else if (roll < 90) {
                  const id = knownIds[nextInt(knownIds.length)]!;
                  yield* service.delete({ id }).pipe(Effect.ignore);
                } else if (roll < 96) {
                  yield* service
                    .detachThread(nextInt(2) === 0 ? thread1 : thread2)
                    .pipe(Effect.ignore);
                } else {
                  yield* service.detachProject(projectB).pipe(Effect.ignore);
                }
              });

            // Run 200 operations in concurrent batches of 4 to stress write serialization + broadcaster ordering.
            for (let batch = 0; batch < 50; batch += 1) {
              yield* Effect.forEach([0, 1, 2, 3], (offset) => executeStep(batch * 4 + offset), {
                concurrency: "unbounded",
                discard: true,
              });
            }

            // Flush broadcaster deterministically via a sentinel item in thread1, then drain both queues up to it.
            const { item: sentinel } = yield* service.create({
              title: `Sentinel ${seed}`,
              home: { _tag: "thread", threadId: thread1 },
            });
            while (!allState.has(sentinel.id)) {
              foldEvent(allState, yield* Queue.take(allEvents));
            }
            while (!thread1State.has(sentinel.id)) {
              foldEvent(thread1State, yield* Queue.take(thread1Events));
            }
            yield* Fiber.interrupt(allFiber);
            yield* Fiber.interrupt(thread1Fiber);

            const dbAll = (yield* service.list({ scope: { _tag: "all" }, limit: 1_000 })).items;
            const dbThread1 = (yield* service.list({
              scope: { _tag: "thread", threadId: thread1 },
              limit: 1_000,
            })).items;
            const dbById = new Map(dbAll.map((item) => [item.id, item]));

            // 1. Exact feed-to-DB parity for both `all` and `thread` scopes.
            expect(allState.size).toBe(dbById.size);
            for (const item of dbAll) {
              const { position, homeLabel, ...summary } = item;
              expect(position).toBeGreaterThanOrEqual(1);
              expect(homeLabel.length).toBeGreaterThan(0);
              expect(allState.get(item.id)).toEqual(summary);
              expect(item.sortKey.length).toBeLessThanOrEqual(WORK_ITEM_SORT_KEY_MAX_LENGTH);
            }
            expect(thread1State.size).toBe(dbThread1.length);
            for (const item of dbThread1) {
              const { position, homeLabel, ...summary } = item;
              expect(position).toBeGreaterThanOrEqual(1);
              expect(homeLabel.length).toBeGreaterThan(0);
              expect(thread1State.get(item.id)).toEqual(summary);
            }

            // 2. Strict acyclicity, zero dangling parents, exact children.{total,closed}, and unique sibling sort keys.
            const siblingKeysByGroup = new Map<string, Set<string>>();
            for (const item of dbAll) {
              const groupKey =
                item.parentId !== null
                  ? `parent:${item.parentId}`
                  : item.home._tag === "environment"
                    ? "root:env"
                    : item.home._tag === "project"
                      ? `root:project:${item.home.projectId}`
                      : `root:thread:${item.home.threadId}`;
              const seenKeys = siblingKeysByGroup.get(groupKey) ?? new Set<string>();
              expect(seenKeys.has(item.sortKey)).toBe(false);
              seenKeys.add(item.sortKey);
              siblingKeysByGroup.set(groupKey, seenKeys);

              let cursor: WorkItemId | null = item.parentId;
              const visited = new Set<WorkItemId>([item.id]);
              while (cursor !== null) {
                expect(visited.has(cursor)).toBe(false);
                visited.add(cursor);
                const parent = dbById.get(cursor);
                expect(parent).toBeDefined();
                cursor = parent!.parentId;
              }
              const children = dbAll.filter((candidate) => candidate.parentId === item.id);
              const closed = children.filter(
                (candidate) => candidate.status === "done" || candidate.status === "canceled",
              );
              expect(item.children).toEqual({ total: children.length, closed: closed.length });
            }
          }),
        ).pipe(Effect.provide(layerTest));

      yield* runSeed(17);
      yield* runSeed(42);
    }),
);

it.effect(
  "lists 3,000 single-home tasks in linear depth-first order, enforces the snapshot byte budget, and resumes via afterCursor deltas",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const service = yield* WorkItemService.WorkItemService;
        const projectId = ProjectId.make("project:scale-dfs");

        yield* seedProject({
          projectId,
          workspaceRoot: path.resolve(config.baseDir, "repos/scale-dfs"),
        });

        // Bulk-insert 3,000 tasks in one home (every 5th task is a child of the previous root)
        // with long titles to exercise both linear DFS home listing and the 128 KiB snapshot byte cap.
        const longPrefix = "Scale task ".padEnd(180, "x");
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (let i = 0; i < 3_000; i += 1) {
              const id = `work-item:scale-${String(i).padStart(4, "0")}`;
              const isChild = i > 0 && i % 5 === 0;
              const parentId = isChild ? `work-item:scale-${String(i - 1).padStart(4, "0")}` : null;
              const sortKey = `k${String(i).padStart(4, "0")}`;
              const status = i % 3 === 0 ? "done" : "todo";
              const completedAt = status === "done" ? "2026-06-06T00:00:00.000Z" : null;
              yield* sql`
                INSERT INTO work_items (
                  id, title, notes, status, home_kind, home_project_id, home_thread_id,
                  parent_id, sort_key, origin_created_by, origin_creation_source, origin_thread_id,
                  revision, created_at, updated_at, updated_seq, completed_at
                ) VALUES (
                  ${id}, ${`${longPrefix} ${i}`}, '', ${status},
                  'project', ${projectId}, NULL, ${parentId}, ${sortKey},
                  'user', 'web', NULL, 1, '2026-06-06T00:00:00.000Z', '2026-06-06T00:00:00.000Z', ${i + 1}, ${completedAt}
                )
              `;
            }
          }),
        );

        const listed = yield* service.list({ home: { _tag: "project", projectId }, limit: 25 });
        expect(listed.order).toBe("manual");
        expect(listed.totalCount).toBe(3_000);
        expect(listed.truncated).toBe(true);
        expect(listed.items).toHaveLength(25);
        // Root 4 is immediately followed by its child 5 at sibling position 1, then root 6 at position 6.
        expect(listed.items.slice(0, 7).map((item) => [item.id, item.position])).toEqual([
          [WorkItemId.make("work-item:scale-0000"), 1],
          [WorkItemId.make("work-item:scale-0001"), 2],
          [WorkItemId.make("work-item:scale-0002"), 3],
          [WorkItemId.make("work-item:scale-0003"), 4],
          [WorkItemId.make("work-item:scale-0004"), 5],
          [WorkItemId.make("work-item:scale-0005"), 1],
          [WorkItemId.make("work-item:scale-0006"), 6],
        ]);

        // Initial subscribe snapshot enforces the byte cap without orphaning included children.
        const firstEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
        const firstFiber = yield* service.subscribe({ scope: { _tag: "all" } }).pipe(
          Stream.runForEach((event) => Queue.offer(firstEvents, event)),
          Effect.forkScoped,
        );
        const snap = yield* Queue.take(firstEvents);
        assert.strictEqual(snap._tag, "snapshot");
        if (snap._tag === "snapshot") {
          expect(snap.truncated).toBe(true);
          expect(snap.totalCount).toBe(3_000);
          expect(snap.items.length).toBeGreaterThan(0);
          expect(snap.items.length).toBeLessThan(
            WorkItemService.WORK_ITEM_SUBSCRIBE_SNAPSHOT_LIMIT,
          );
          expect(Buffer.byteLength(JSON.stringify(snap.items), "utf8")).toBeLessThanOrEqual(
            WorkItemService.WORK_ITEM_SUBSCRIBE_SNAPSHOT_MAX_BYTES + 2_048,
          );
          const idsInSnap = new Set(snap.items.map((item) => item.id));
          for (const item of snap.items) {
            if (item.parentId !== null) {
              expect(idsInSnap.has(item.parentId)).toBe(true);
            }
          }
        }
        const savedCursor = snap.cursor;
        expect(typeof savedCursor).toBe("string");
        yield* Fiber.interrupt(firstFiber);

        // Make one create and one delete while disconnected, then resume via afterCursor without a snapshot.
        const { item: createdOffline } = yield* service.create({ title: "Created offline" });
        const removedId = WorkItemId.make("work-item:scale-0001");
        yield* service.delete({ id: removedId });

        const resumedEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
        const resumedFiber = yield* service
          .subscribe({ scope: { _tag: "all" }, afterCursor: savedCursor })
          .pipe(
            Stream.runForEach((event) => Queue.offer(resumedEvents, event)),
            Effect.forkScoped,
          );
        const evA = yield* Queue.take(resumedEvents);
        const evB = yield* Queue.take(resumedEvents);
        expect(evA._tag).toBe("upsert");
        if (evA._tag === "upsert") {
          expect(evA.items.map((item) => item.id)).toEqual([createdOffline.id]);
        }
        expect(evB._tag).toBe("remove");
        if (evB._tag === "remove") {
          expect(evB.ids).toEqual([removedId]);
        }
        yield* Fiber.interrupt(resumedFiber);

        // A cursor from a previous server boot falls back cleanly to a fresh snapshot.
        const staleEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
        const staleFiber = yield* service
          .subscribe({ scope: { _tag: "all" }, afterCursor: "old-boot:0" })
          .pipe(
            Stream.runForEach((event) => Queue.offer(staleEvents, event)),
            Effect.forkScoped,
          );
        const fallback = yield* Queue.take(staleEvents);
        expect(fallback._tag).toBe("snapshot");
        yield* Fiber.interrupt(staleFiber);
      }),
    ).pipe(Effect.provide(layerTest)),
);
