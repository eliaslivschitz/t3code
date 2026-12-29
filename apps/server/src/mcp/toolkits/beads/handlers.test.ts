import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { BeadsError, type BeadsState } from "@t3tools/contracts/beads";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as BeadBranchStatus from "../../../beads/BeadBranchStatus.ts";
import * as BeadsService from "../../../beads/BeadsService.ts";
import { OrchestratorProjectionError } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as BeadsHandlers from "./handlers.ts";
import { BeadsToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:beads");
const threadId = ThreadId.make("thread:beads");
const otherThreadId = ThreadId.make("thread:other");
const projectId = ProjectId.make("project:mcp-test");
const otherProjectId = ProjectId.make("project:other");
const runId = RunId.make("run:mcp-test");
const sourceMessageId = MessageId.make("message:beads-source");

const scopeFor = (thread: ThreadId | undefined): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider:beads",
  thread:
    thread === undefined
      ? undefined
      : {
          threadId: thread,
          providerSessionId: "provider:beads",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
  client: undefined,
  beads: true,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

interface Sent {
  readonly projectId: ProjectId;
  readonly request: BeadsService.BeadsHttpRequest;
}

const harness = (
  options: {
    readonly thread?: ThreadId | undefined;
    readonly answer?: (projectId: ProjectId) => Effect.Effect<unknown, BeadsError>;
    readonly enabled?: boolean;
    readonly runtimeMode?: RuntimeMode;
    /** The caller's active run, which a new bead records as its source; null for none. */
    readonly activeRunId?: RunId | null;
    /** A background subagent of the caller's provider keeps a run-less thread a live caller. */
    readonly pendingBackgroundSubagent?: boolean;
    readonly runLookupFails?: boolean;
    /** The caller's branch and worktree; a root thread has neither. */
    readonly branch?: string;
    readonly linkFails?: boolean;
  } = {},
) => {
  const sent: Array<Sent> = [];
  const linked: Array<Parameters<BeadBranchStatus.BeadBranchStatus["Service"]["link"]>[0]> = [];
  const initialized: Array<ProjectId> = [];
  const thread = "thread" in options ? options.thread : threadId;
  const layer = McpToolAccess.HandlersLayer.layer(BeadsHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, scopeFor(thread)),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed({
              ...liveThreadShell(id, {
                ...(options.runtimeMode === undefined ? {} : { runtimeMode: options.runtimeMode }),
                ...(options.activeRunId === undefined ? {} : { activeRunId: options.activeRunId }),
              }),
              ...(options.pendingBackgroundSubagent === true
                ? {
                    pendingBackgroundTasks: [
                      {
                        kind: "subagent" as const,
                        taskId: "task:beads-background",
                        providerInstanceId: ProviderInstanceId.make("codex"),
                      },
                    ],
                  }
                : {}),
              projectId: id === otherThreadId ? otherProjectId : projectId,
              ...(options.branch === undefined
                ? {}
                : { branch: options.branch, worktreePath: `/work/${options.branch}` }),
            }),
          // Only the caller's active run is looked up; it is the one run this harness knows.
          // Only the runs are read here, so the projection's other fields are left out.
          getThreadRecords: ((
            threadId: ThreadId,
            _fields: ReadonlyArray<string>,
            filter: { readonly runIds?: ReadonlyArray<RunId> } | undefined,
          ) =>
            options.runLookupFails
              ? Effect.fail(new OrchestratorProjectionError({ threadId }))
              : Effect.succeed({
                  runs: [{ id: runId, userMessageId: sourceMessageId }].filter((run) =>
                    filter?.runIds?.includes(run.id),
                  ),
                })) as unknown as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
        }),
        Layer.mock(BeadBranchStatus.BeadBranchStatus)({
          link: (input) => {
            linked.push(input);
            return options.linkFails === true
              ? Effect.fail(new BeadsError({ message: "database is locked" }))
              : Effect.void;
          },
        }),
        Layer.unwrap(
          Effect.map(ServerSettings.ServerSettingsService, (settings) =>
            Layer.mock(BeadsService.BeadsService)({
              // `projectStatus`, `restart` and `request` start a `bd serve`; `status` must call none.
              status: settings.getSettings.pipe(
                Effect.orDie,
                Effect.map((settings) => {
                  const state: BeadsState = settings.beads.enabled ? "not-initialized" : "off";
                  return {
                    enabled: settings.beads.enabled,
                    binary: { path: "/bin/bd", version: "1.3.4", doltFound: true },
                    projects: [otherProjectId, projectId].map((id) => ({
                      projectId: id,
                      name: id,
                      state,
                      error: null,
                      beadsDir: `/work/${id}/.beads`,
                    })),
                  };
                }),
              ),
              dolt: Effect.succeed({ path: "/bin/dolt", version: "1.9.0" }),
              initialize: (project) => {
                initialized.push(project);
                return Effect.succeed({
                  projectId: project,
                  state: "running",
                  error: null,
                  beadsDir: null,
                  counts: null,
                  ready: [],
                  thread: [],
                });
              },
              request: (project, request) => {
                sent.push({ projectId: project, request });
                return options.answer?.(project) ?? Effect.succeed({});
              },
            }),
          ),
        ).pipe(
          Layer.provideMerge(
            ServerSettings.layerTest({ beads: { enabled: options.enabled ?? true } }),
          ),
        ),
      ),
    ),
  );
  return { sent, initialized, linked, layer };
};

const callTool = Effect.fn("callTool")(function* (name: string, params: unknown) {
  const toolkit = yield* BeadsToolkit;
  const handle = toolkit.handle as (
    name: string,
    params: unknown,
  ) => ReturnType<typeof toolkit.handle<"beads_ready">>;
  return yield* handle(name, params).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((parts) => parts.at(-1)?.result),
  );
});

it.effect("stamps the creating thread on a new bead, with bd's required fields", () => {
  const { sent, layer } = harness({
    answer: () => Effect.succeed({ id: "app-a1", title: "Fix login" }),
  });
  return Effect.gen(function* () {
    const result = yield* callTool("beads_create", { title: "Fix login", dependsOn: ["app-z9"] });
    expect(result).toEqual({ id: "app-a1", title: "Fix login" });
    expect(sent).toEqual([
      {
        projectId,
        request: {
          byAgent: true,
          method: "POST",
          path: "/issues",
          body: {
            actor: `t3:${threadId}`,
            title: "Fix login",
            issue_type: "task",
            priority: 2,
            dependencies: [{ depends_on_id: "app-z9", type: "blocks" }],
            metadata: { t3_thread: threadId, t3_message: sourceMessageId },
          },
        },
      },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("leaves the source message off a bead made outside any active run", () => {
  // No run, yet a live caller: its background subagent is still pending.
  const { sent, layer } = harness({
    activeRunId: null,
    pendingBackgroundSubagent: true,
    answer: () => Effect.succeed({ id: "app-a2", title: "Tidy up" }),
  });
  return Effect.gen(function* () {
    yield* callTool("beads_create", { title: "Tidy up" });
    expect(sent[0]?.request.body).toMatchObject({ metadata: { t3_thread: threadId } });
    expect(sent[0]?.request.body).not.toHaveProperty(["metadata", "t3_message"]);
  }).pipe(Effect.provide(layer));
});

it.effect(
  "marks only a bare create from an active source message for Composer deduplication",
  () => {
    const { sent, layer } = harness({
      activeRunId: runId,
      answer: () => Effect.succeed({ id: "app-a4", title: "Continue work" }),
    });
    return Effect.gen(function* () {
      yield* callTool("beads_create", { title: "Continue work" });
      expect(sent[0]?.request.dedupeMessageCreate).toBe(true);
      expect(sent[0]?.request.body).toMatchObject({
        metadata: { t3_thread: threadId, t3_message: sourceMessageId },
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect("still creates the bead when the active run cannot be read", () => {
  const { sent, layer } = harness({
    runLookupFails: true,
    answer: () => Effect.succeed({ id: "app-a3", title: "Tidy up" }),
  });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_create", { title: "Tidy up" })).toEqual({
      id: "app-a3",
      title: "Tidy up",
    });
    expect(sent[0]?.request.body).toMatchObject({ metadata: { t3_thread: threadId } });
    expect(sent[0]?.request.body).not.toHaveProperty(["metadata", "t3_message"]);
  }).pipe(Effect.provide(layer));
});

it.effect("sends every call to the calling thread's own project database", () => {
  const mine = harness();
  const other = harness({ thread: otherThreadId });
  return Effect.gen(function* () {
    yield* callTool("beads_ready", {}).pipe(Effect.provide(mine.layer));
    yield* callTool("beads_show", { id: "app-a1" }).pipe(Effect.provide(mine.layer));
    yield* callTool("beads_close", { id: "app-a1" }).pipe(Effect.provide(mine.layer));
    yield* callTool("beads_ready", {}).pipe(Effect.provide(other.layer));
    yield* callTool("beads_claim", { id: "other-b2" }).pipe(Effect.provide(other.layer));
    expect(mine.sent.map((entry) => entry.projectId)).toEqual([projectId, projectId, projectId]);
    expect(other.sent.map((entry) => entry.projectId)).toEqual([otherProjectId, otherProjectId]);
  });
});

it.effect("reads the whole project database by default and the thread's beads when asked", () => {
  const { sent, layer } = harness({
    answer: () => Effect.succeed({ items: [], has_more: false }),
  });
  return Effect.gen(function* () {
    yield* callTool("beads_ready", {});
    yield* callTool("beads_ready", { scope: "thread", limit: 5 });
    yield* callTool("beads_list", { scope: "project", status: ["closed"] });
    expect(sent.map((entry) => entry.request.query?.metadata_field)).toEqual([
      [],
      [`t3_thread=${threadId}`],
      [],
    ]);
    expect(sent[1]?.request.query?.limit).toBe(5);
    expect(sent[2]?.request).toMatchObject({ path: "/issues", query: { status: ["closed"] } });
    expect(sent).toHaveLength(3);
  }).pipe(Effect.provide(layer));
});

it.effect("searches text here, because bd serve's list takes none, and answers brief rows", () => {
  const { sent, layer } = harness({
    answer: () =>
      Effect.succeed({
        items: [
          { id: "app-a1", title: "Camera", description: "the Video is black" },
          { id: "app-a2", title: "Picker" },
          { id: "app-a3", title: "Video upload" },
        ],
        has_more: false,
      }),
  });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_list", { query: "video", status: ["open"], limit: 1 })).toEqual({
      items: [{ id: "app-a1", title: "Camera" }],
      has_more: true,
    });
    expect(sent[0]?.request.query).toEqual({ metadata_field: [], status: ["open"], limit: 0 });
  }).pipe(Effect.provide(layer));
});

it.effect("maps claim, update, close, reopen, dep, and comment onto bd serve's routes", () => {
  const { sent, layer } = harness();
  return Effect.gen(function* () {
    yield* callTool("beads_claim", { id: "app-a1" });
    yield* callTool("beads_update", { id: "app-a1", priority: 1, appendNotes: "found it" });
    yield* callTool("beads_close", { id: "app-a1", reason: "fixed" });
    yield* callTool("beads_reopen", { id: "app-a1" });
    yield* callTool("beads_dep", { action: "add", issueId: "app-a1", dependsOnId: "app-b2" });
    yield* callTool("beads_dep", { action: "remove", issueId: "app-a1", dependsOnId: "app-b2" });
    yield* callTool("beads_comment", { id: "app-a1", text: "looks good" });
    const actor = `t3:${threadId}`;
    expect(sent.map(({ request: { method, path, body } }) => ({ method, path, body }))).toEqual([
      { method: "POST", path: "/issues/app-a1:claim", body: { actor } },
      {
        method: "PATCH",
        path: "/issues/app-a1",
        body: { actor, patch: { append_notes: "found it", priority: 1 } },
      },
      { method: "POST", path: "/issues/app-a1:close", body: { actor, reason: "fixed" } },
      { method: "POST", path: "/issues/app-a1:reopen", body: { actor } },
      {
        method: "POST",
        path: "/dependencies:add",
        body: { actor, edges: [{ issue_id: "app-a1", depends_on_id: "app-b2", type: "blocks" }] },
      },
      {
        method: "POST",
        path: "/dependencies:remove",
        body: { actor, issue_id: "app-a1", depends_on_id: "app-b2" },
      },
      {
        method: "POST",
        path: "/issues/app-a1/comments",
        body: { author: actor, text: "looks good" },
      },
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("links a bead claimed from a branch thread to that branch, under bd's full id", () => {
  const onBranch = harness({
    branch: "t3/fix-login",
    answer: () => Effect.succeed({ id: "app-a1b2", status: "in_progress" }),
  });
  const failingLink = harness({ branch: "t3/fix-login", linkFails: true });
  const root = harness();
  const refused = harness({
    branch: "t3/fix-login",
    answer: () => Effect.fail(new BeadsError({ message: "already claimed" })),
  });
  return Effect.gen(function* () {
    yield* callTool("beads_claim", { id: "a1b2" }).pipe(Effect.provide(onBranch.layer));
    expect(onBranch.linked).toEqual([
      {
        projectId,
        beadId: "app-a1b2",
        branch: "t3/fix-login",
        threadId,
        cwd: "/work/t3/fix-login",
      },
    ]);

    expect(
      yield* callTool("beads_claim", { id: "app-a1" }).pipe(Effect.provide(failingLink.layer)),
    ).toEqual({});
    expect(failingLink.linked).toHaveLength(1);

    yield* callTool("beads_claim", { id: "app-a1" }).pipe(Effect.provide(root.layer));
    yield* callTool("beads_claim", { id: "app-a1" }).pipe(Effect.provide(refused.layer));
    yield* callTool("beads_create", { title: "Fix login" }).pipe(Effect.provide(onBranch.layer));
    expect(root.linked).toEqual([]);
    expect(refused.linked).toEqual([]);
    expect(onBranch.linked).toHaveLength(1);
  });
});

it.effect("tells a thread whose project has no database where to create it", () => {
  const { sent, layer } = harness({
    answer: () =>
      Effect.fail(
        new BeadsError({
          message: 'Project "app" has no Beads database yet. Create it in Settings → Beads.',
        }),
      ),
  });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_ready", {})).toMatchObject({
      code: "orchestration_error",
      message: 'Project "app" has no Beads database yet. Create it in Settings → Beads.',
    });
    // Asked of its own project only; nothing falls through to another database.
    expect(sent.map((entry) => entry.projectId)).toEqual([projectId]);
  }).pipe(Effect.provide(layer));
});

it.effect("refuses a caller with no thread, and so no project, before reaching Beads", () => {
  const { sent, layer } = harness({ thread: undefined });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_ready", {})).toMatchObject({
      code: "thread_credential_required",
    });
    expect(sent).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("returns Beads failures to the agent instead of failing the turn", () => {
  const { sent, layer } = harness({
    answer: () => Effect.fail(new BeadsError({ message: "Beads is not running: dolt went away" })),
  });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_show", { id: "app-a1" })).toMatchObject({
      code: "orchestration_error",
      message: "Beads is not running: dolt went away",
    });
    expect(yield* callTool("beads_update", { id: "app-a1" })).toMatchObject({
      code: "invalid_request",
    });
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});

it.effect("lists only beads_setup while Beads is off", () =>
  Effect.sync(() => {
    const listed = Object.values(BeadsToolkit.tools).filter((tool) => {
      const enabledWhen = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
      return (
        enabledWhen?.({
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "0" },
        }) !== false
      );
    });
    expect(listed.map((tool) => tool.name)).toEqual(["beads_setup"]);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      ...scopeFor(threadId),
      beads: false,
    }),
  ),
);

it.effect("reports Beads setup for the caller's project without starting or changing it", () => {
  const { sent, initialized, layer } = harness({
    enabled: false,
    runtimeMode: "approval-required",
  });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_setup", { action: "status" })).toEqual({
      enabled: false,
      bd: { path: "/bin/bd", version: "1.3.4" },
      dolt: { path: "/bin/dolt", version: "1.9.0" },
      project: {
        name: projectId,
        state: "off",
        beadsDir: `/work/${projectId}/.beads`,
        error: null,
      },
    });
    expect(sent).toEqual([]);
    expect(initialized).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("turns the Beads setting on and off", () => {
  const { initialized, layer } = harness({ enabled: false });
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    expect(yield* callTool("beads_setup", { action: "enable" })).toMatchObject({ enabled: true });
    expect((yield* settings.getSettings).beads.enabled).toBe(true);
    expect(yield* callTool("beads_setup", { action: "disable" })).toMatchObject({ enabled: false });
    expect((yield* settings.getSettings).beads.enabled).toBe(false);
    expect(initialized).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("refuses init while Beads is off and leaves it off", () => {
  const { initialized, layer } = harness({ enabled: false });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_setup", { action: "init" })).toMatchObject({
      code: "invalid_request",
      message: 'Beads is off on this environment. Call beads_setup with action "enable" first.',
    });
    const settings = yield* ServerSettings.ServerSettingsService;
    expect((yield* settings.getSettings).beads.enabled).toBe(false);
    expect(initialized).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("creates the database of the calling thread's own project", () => {
  const { initialized, layer } = harness({ thread: otherThreadId });
  return Effect.gen(function* () {
    expect(yield* callTool("beads_setup", { action: "init" })).toMatchObject({
      project: { name: otherProjectId },
    });
    expect(initialized).toEqual([otherProjectId]);
  }).pipe(Effect.provide(layer));
});

it.effect("changes nothing for a thread without full access", () => {
  const { initialized, layer } = harness({ runtimeMode: "approval-required" });
  return Effect.gen(function* () {
    for (const action of ["disable", "init"]) {
      expect(yield* callTool("beads_setup", { action })).toMatchObject({
        code: "capability_denied",
      });
    }
    const settings = yield* ServerSettings.ServerSettingsService;
    expect((yield* settings.getSettings).beads.enabled).toBe(true);
    expect(initialized).toEqual([]);
  }).pipe(Effect.provide(layer));
});
