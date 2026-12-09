import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type DecisionEngineDecideResult,
  DecisionEngineError,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  WorkItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as DecisionEngine from "../../../decisionEngine/DecisionEngine.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as WorkItemService from "../../../workItems/WorkItemService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "../orchestrator/tools.ts";
import { ToolSearchToolkit } from "../toolSearch/tools.ts";
import * as WorkItemHandlers from "./handlers.ts";
import { WorkItemsToolkit } from "./tools.ts";

const envId = EnvironmentId.make("environment:work-items-mcp");
const projectId = ProjectId.make("project:work-items-mcp");
const callerThreadId = ThreadId.make("thread:work-items-caller");

const baseThreadScope: McpInvocationContext.McpInvocationScope = {
  environmentId: envId,
  requestNamespace: "thread:work-items",
  thread: {
    threadId: callerThreadId,
    providerSessionId: "session:work-items",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
};

const makeLayer = (
  scope: Partial<McpInvocationContext.McpInvocationScope> = {},
  decisionEngine: Layer.Layer<DecisionEngine.DecisionEngine> | undefined = undefined,
) =>
  McpToolAccess.HandlersLayer.layer(WorkItemHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        WorkItemService.layer.pipe(Layer.provide(decisionEngine ?? Layer.empty)),
        McpToolAccessTestkit.liveThreadsLayer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          ...baseThreadScope,
          ...scope,
        }),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-mcp-test-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const seedCallerThread = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at
    )
    VALUES (
      ${projectId}, 'Work Items Repo', ${path.resolve(config.baseDir, "repos/work-items")},
      NULL, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    )
    VALUES (
      ${callerThreadId}, ${projectId}, 'Caller Thread', 'codex', 'full-access', 'default',
      NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL, '{}'
    )
  `;
});

const callTool = (input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* WorkItemsToolkit;
    const parts = yield* toolkit
      .handle("t3_work_items", input as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    return parts.at(-1)?.result;
  });

it.effect(
  "defaults create home to the calling thread, stamps agent MCP origin, inherits parent home, and supports list/read/update",
  () =>
    Effect.gen(function* () {
      yield* seedCallerThread;

      const longNotes = "Detailed context ".repeat(1_200);
      const created = (yield* callTool({
        action: "create",
        title: "Ship phase 1A",
        notes: longNotes,
      })) as {
        readonly item: {
          readonly id: WorkItemId;
          readonly home: unknown;
          readonly homeLabel: string;
          readonly revision: number;
          readonly notes?: unknown;
        };
      };

      // Create returns a compact mutation row (with homeLabel and revision, without echoing notes).
      expect(created.item.home).toEqual({ _tag: "thread", threadId: callerThreadId });
      expect(created.item.homeLabel).toBe("Caller Thread");
      expect(Object.keys(created.item).toSorted()).toEqual([
        "children",
        "home",
        "homeLabel",
        "id",
        "parentId",
        "revision",
        "status",
        "title",
      ]);
      expect("notes" in created.item).toBe(false);

      // Child created with parentId and no home inherits the parent's home (even when parent is project-homed).
      const projectParent = (yield* callTool({
        action: "create",
        title: "Project root",
        home: { _tag: "project", projectId },
      })) as { readonly item: { readonly id: WorkItemId } };

      const inheritedChild = (yield* callTool({
        action: "create",
        title: "Inherited subtask",
        parentId: projectParent.item.id,
      })) as {
        readonly item: {
          readonly id: WorkItemId;
          readonly home: unknown;
          readonly parentId: WorkItemId | null;
        };
      };

      expect(inheritedChild.item.home).toEqual({ _tag: "project", projectId });
      expect(inheritedChild.item.parentId).toBe(projectParent.item.id);

      // Clearing parentId via null promotes the subtask back to a root item.
      const promotedToRoot = (yield* callTool({
        action: "update",
        id: inheritedChild.item.id,
        parentId: null,
      })) as { readonly item: { readonly parentId: WorkItemId | null } };
      expect(promotedToRoot.item.parentId).toBeNull();

      // Omitting threadId on scope={_tag:"thread"} defaults to the calling thread.
      const listed = (yield* callTool({
        action: "list",
        scope: { _tag: "thread" },
      })) as {
        readonly items: ReadonlyArray<Record<string, unknown>>;
        readonly order: string;
      };
      expect(listed.order).toBe("recent");
      expect(listed.items.map((entry) => entry.id)).toContain(created.item.id);
      expect(listed.items.map((entry) => entry.id)).toContain(projectParent.item.id);
      // MCP list returns compact entries with homeLabel and 1-based sibling position, without sortKey/revision/origin/timestamps.
      expect(Object.keys(listed.items[0]!).toSorted()).toEqual([
        "children",
        "home",
        "homeLabel",
        "id",
        "parentId",
        "position",
        "status",
        "title",
      ]);

      // Filtering by a single home returns manual depth-first order (A, B, C, C1, C2 — never interleaving subtasks between roots).
      const rootC = (yield* callTool({
        action: "create",
        title: "Write runbook",
        home: { _tag: "project", projectId },
      })) as { readonly item: { readonly id: WorkItemId } };
      const subC1 = (yield* callTool({
        action: "create",
        title: "Draft outline",
        parentId: rootC.item.id,
      })) as { readonly item: { readonly id: WorkItemId } };
      const subC2 = (yield* callTool({
        action: "create",
        title: "Review with ops",
        parentId: rootC.item.id,
      })) as { readonly item: { readonly id: WorkItemId } };
      const homeListed = (yield* callTool({
        action: "list",
        home: { _tag: "project", projectId },
      })) as {
        readonly items: ReadonlyArray<{
          readonly id: WorkItemId;
          readonly title: string;
          readonly homeLabel: string;
          readonly position: number;
        }>;
        readonly order: string;
      };
      expect(homeListed.order).toBe("manual");
      expect(
        homeListed.items.map((entry) => [entry.title, entry.position, entry.homeLabel]),
      ).toEqual([
        ["Project root", 1, "Work Items Repo"],
        ["Inherited subtask", 2, "Work Items Repo"],
        ["Write runbook", 3, "Work Items Repo"],
        ["Draft outline", 1, "Work Items Repo"],
        ["Review with ops", 2, "Work Items Repo"],
      ]);
      const topLevelOnly = (yield* callTool({
        action: "list",
        home: { _tag: "project", projectId },
        parentId: null,
      })) as {
        readonly items: ReadonlyArray<{ readonly id: WorkItemId; readonly title: string }>;
        readonly order: string;
      };
      expect(topLevelOnly.order).toBe("manual");
      expect(topLevelOnly.items.map((entry) => entry.title)).toEqual([
        "Project root",
        "Inherited subtask",
        "Write runbook",
      ]);
      expect(subC1.item.id).not.toBe(subC2.item.id);

      // MCP create rejects client-supplied ids to avoid silently colliding with unrelated rows.
      const createWithId = yield* callTool({
        action: "create",
        id: created.item.id,
        title: "Should reject id",
      });
      expect(createWithId).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "invalid_request",
      });

      // Default MCP list caps results at 25 most-recent open items and reports totalCount + truncated + order.
      let newestId: WorkItemId | undefined;
      for (let i = 0; i < 30; i += 1) {
        const res = (yield* callTool({ action: "create", title: `Bulk task ${i}` })) as {
          readonly item: { readonly id: WorkItemId };
        };
        newestId = res.item.id;
      }
      const defaultList = (yield* callTool({ action: "list" })) as {
        readonly items: ReadonlyArray<{ readonly id: WorkItemId; readonly position: number }>;
        readonly totalCount: number;
        readonly truncated: boolean;
        readonly order: string;
      };
      expect(defaultList.items).toHaveLength(25);
      expect(defaultList.totalCount).toBe(36);
      expect(defaultList.truncated).toBe(true);
      expect(defaultList.order).toBe("recent");
      expect(defaultList.items.map((entry) => entry.id)).toContain(newestId);

      const read = (yield* callTool({ action: "read", id: created.item.id })) as {
        readonly item: { readonly notes: string; readonly origin: unknown };
      };
      expect(read.item.notes).toBe(longNotes);
      expect(read.item.origin).toEqual({
        createdBy: "agent",
        creationSource: "mcp",
        threadId: callerThreadId,
      });

      // Update also returns the compact row without echoing 20 KB of notes back into agent context.
      const updated = (yield* callTool({
        action: "update",
        id: created.item.id,
        status: "in_progress",
        expectedRevision: created.item.revision,
      })) as {
        readonly item: {
          readonly status: string;
          readonly revision: number;
          readonly homeLabel: string;
        };
      };
      expect(updated.item.status).toBe("in_progress");
      expect(updated.item.revision).toBe(2);
      expect(updated.item.homeLabel).toBe("Caller Thread");
      expect("notes" in updated.item).toBe(false);
      expect(Buffer.byteLength(JSON.stringify(updated), "utf8")).toBeLessThan(1_024);

      const conflict = yield* callTool({
        action: "update",
        id: created.item.id,
        title: "Stale edit",
        expectedRevision: 1,
      });
      expect(conflict).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
    }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "allows read-only clients to list/read while refusing create/update, and hides the tool from subagents",
  () =>
    Effect.gen(function* () {
      const enabledWhen = Context.getOrUndefined(
        WorkItemsToolkit.tools.t3_work_items.annotations,
        McpSchema.EnabledWhen,
      );
      expect(enabledWhen).toBe(McpInvocationContext.hiddenFromSubagents);

      const subagentVisible = yield* Effect.sync(() =>
        McpInvocationContext.hiddenFromSubagents(),
      ).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...baseThreadScope,
          thread: { ...baseThreadScope.thread!, subagent: true },
        }),
      );
      expect(subagentVisible).toBe(false);

      const topLevelVisible = yield* Effect.sync(() =>
        McpInvocationContext.hiddenFromSubagents(),
      ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, baseThreadScope));
      expect(topLevelVisible).toBe(true);

      const readOnlyLayer = makeLayer({
        thread: undefined,
        client: { sessionId: "ro-1", label: "Read-only client", access: "read-only" },
      });

      const listResult = yield* callTool({ action: "list" }).pipe(Effect.provide(readOnlyLayer));
      expect(listResult).toEqual({ items: [], totalCount: 0, truncated: false, order: "recent" });

      const createResult = yield* callTool({ action: "create", title: "Blocked write" }).pipe(
        Effect.provide(readOnlyLayer),
      );
      expect(createResult).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      const updateResult = yield* callTool({
        action: "update",
        id: WorkItemId.make("work-item:missing"),
        status: "canceled",
      }).pipe(Effect.provide(readOnlyLayer));
      expect(updateResult).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });

      // Verify advertised schema exposes title maxLength, nullable parentId, and key field descriptions.
      const advertised = advertisedJsonSchema(WorkItemsToolkit.tools.t3_work_items) as {
        readonly properties: Record<string, Record<string, unknown>>;
      };
      expect(advertised.properties.title?.maxLength).toBe(240);
      expect(advertised.properties.parentId?.anyOf).toEqual(
        expect.arrayContaining([{ type: "string" }, { type: "null" }]),
      );
      expect(typeof advertised.properties.id?.description).toBe("string");
      expect(typeof advertised.properties.title?.description).toBe("string");
      expect(typeof advertised.properties.home?.description).toBe("string");
      expect(typeof advertised.properties.scope?.description).toBe("string");
      expect(typeof advertised.properties.projectId?.description).toBe("string");

      // Verify declarative SearchKeywords rank t3_work_items #1 on plain task/todo queries while
      // reminders, schedules, and background/child delegation phrases still find their own tools.
      expect(ToolSearchToolkit.tools.tool_search.description).toContain("t3_work_items");
      const competingTools = [
        WorkItemsToolkit.tools.t3_work_items,
        ...Object.values(OrchestratorToolkit.tools),
      ].map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: {},
        keywords: Context.getOrUndefined(tool.annotations, McpToolExposure.SearchKeywords),
      }));
      const exposure = McpToolExposure.make(
        () => competingTools,
        () => Effect.void,
      );
      for (const query of [
        "t3_work_items",
        "work items",
        "tasks",
        "task",
        "todo",
        "backlog",
        "add a task to my list",
        "add this to my todo list",
        "what's on my task list",
        "mark the task done",
        "track this follow-up",
        "track this as a task",
        "keep track of these follow ups",
        "what do I still need to do",
      ]) {
        const found = yield* exposure.search("session:test", query);
        expect(found[0]?.name, query).toBe("t3_work_items");
      }
      const reminderFound = yield* exposure.search("session:test", "remind me tomorrow at 9", {
        mode: "deferred-proxy",
      });
      expect(reminderFound[0]?.name).toBe("schedule_task");
      const scheduledFound = yield* exposure.search("session:test", "list scheduled tasks");
      expect(scheduledFound[0]?.name).toBe("list_scheduled_tasks");
      for (const delegationQuery of [
        "delegate a task",
        "start a background task",
        "spawn a child task",
        "hand this task to another agent",
        "run tests in a parallel task",
      ]) {
        const found = yield* exposure.search("session:test", delegationQuery);
        expect(found[0]?.name, delegationQuery).toBe("delegate_task");
      }
      for (const statusQuery of [
        "check on my background task",
        "what tasks are running",
        "are any tasks running",
      ]) {
        const found = yield* exposure.search("session:test", statusQuery);
        expect(found[0]?.name, statusQuery).toBe("task_status");
      }
    }),
);

const completionDecision = (noul: number, gap: string): DecisionEngineDecideResult => ({
  engine: "gemini",
  model: "judge-model",
  ms: 5,
  answers: {
    complete: { type: "noul", noul, confidence: 0.9 },
    gap: { type: "choice", choice: gap, probabilities: { [gap]: 0.9 }, confidence: 0.9 },
  },
});

it.effect("refuses agent done, judges submit, and reports verdict, gap, and next step", () => {
  let next: DecisionEngineDecideResult | undefined;
  const engine = Layer.succeed(DecisionEngine.DecisionEngine, {
    decide: () =>
      next === undefined
        ? Effect.fail(new DecisionEngineError({ reason: "not_configured", message: "no key" }))
        : Effect.succeed(next),
  });
  return Effect.gen(function* () {
    yield* seedCallerThread;
    const created = (yield* callTool({ action: "create", title: "Fix CSV export" })) as {
      readonly item: { readonly id: WorkItemId };
    };
    const id = created.item.id;

    for (const input of [
      { action: "update", id, status: "done" },
      { action: "create", title: "Already finished", status: "done" },
    ]) {
      const refused = yield* callTool(input);
      expect(refused).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
      expect((refused as { readonly message: string }).message).toContain("`submit`");
    }
    expect(yield* callTool({ action: "submit", id })).toMatchObject({
      _tag: "OrchestratorMcpFailure",
      code: "invalid_request",
    });

    next = completionDecision(0.1, "no_evidence");
    const rejected = (yield* callTool({ action: "submit", id, summary: "Done." })) as Record<
      string,
      unknown
    > & { readonly item: { readonly status: string } };
    expect(rejected).toMatchObject({ verdict: "rejected", gap: "no_evidence" });
    expect(rejected.item.status).toBe("in_progress");
    expect(rejected.next).toContain("does not say how the work was verified");

    next = undefined;
    const ownerCheck = (yield* callTool({ action: "submit", id, summary: "Done, tested." })) as {
      readonly verdict: string;
      readonly next: string;
    };
    expect(ownerCheck.verdict).toBe("needs_owner");
    expect(ownerCheck.next).toContain("until the user confirms");
    expect(ownerCheck.next).not.toContain("no key");

    next = completionDecision(0.95, "complete");
    const accepted = (yield* callTool({
      action: "submit",
      id,
      summary: "Formatter emits ISO UTC; csv.test.ts passes.",
    })) as { readonly verdict: string; readonly item: { readonly status: string } };
    expect(accepted.verdict).toBe("accepted");
    expect(accepted.item.status).toBe("done");

    const read = (yield* callTool({ action: "read", id })) as {
      readonly item: {
        readonly review: { readonly verdict: string } | null;
        readonly verifications: ReadonlyArray<{ readonly threadId: string | null }>;
      };
    };
    expect(read.item.review?.verdict).toBe("accepted");
    expect(read.item.verifications).toHaveLength(3);
    expect(read.item.verifications[0]?.threadId).toBe(callerThreadId);

    const canceled = (yield* callTool({ action: "create", title: "Dropped idea" })) as {
      readonly item: { readonly id: WorkItemId };
    };
    yield* callTool({ action: "update", id: canceled.item.id, status: "canceled" });
    expect(
      yield* callTool({ action: "submit", id: canceled.item.id, summary: "Did it anyway." }),
    ).toMatchObject({ _tag: "OrchestratorMcpFailure", code: "invalid_request" });
  }).pipe(Effect.provide(makeLayer({}, engine)));
});

it.effect("says plainly when create matched an existing task instead of creating one", () => {
  let next: DecisionEngineDecideResult | undefined;
  const engine = Layer.succeed(DecisionEngine.DecisionEngine, {
    decide: () =>
      next === undefined
        ? Effect.fail(new DecisionEngineError({ reason: "not_configured", message: "no key" }))
        : Effect.succeed(next),
  });
  return Effect.gen(function* () {
    yield* seedCallerThread;
    const first = (yield* callTool({ action: "create", title: "Fix CSV export" })) as unknown as {
      readonly created: boolean;
      readonly item: { readonly id: WorkItemId };
    };
    expect(first.created).toBe(true);

    next = {
      engine: "gemini",
      model: "judge-model",
      ms: 5,
      answers: {
        duplicate: {
          type: "choice",
          choice: first.item.id,
          probabilities: { [first.item.id]: 0.95, new: 0.05 },
          confidence: 0.9,
        },
      },
    };
    const again = (yield* callTool({
      action: "create",
      title: "Repair the CSV export",
    })) as unknown as {
      readonly created: boolean;
      readonly duplicateOf: string;
      readonly next: string;
      readonly item: { readonly id: WorkItemId };
    };
    expect(again.created).toBe(false);
    expect(again.duplicateOf).toBe(first.item.id);
    expect(again.item.id).toBe(first.item.id);
    expect(again.next).toContain(`matched existing task ${first.item.id}`);
    expect(again.next).toContain("No new task was created");
  }).pipe(Effect.provide(makeLayer({}, engine)));
});
