import { expect, it } from "@effect/vitest";
import {
  BeadsError,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as BeadsService from "../../../beads/BeadsService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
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
  } = {},
) => {
  const sent: Array<Sent> = [];
  const thread = "thread" in options ? options.thread : threadId;
  const layer = McpToolAccess.HandlersLayer.layer(BeadsHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(McpInvocationContext.McpInvocationContext, scopeFor(thread)),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed({
              ...liveThreadShell(id),
              projectId: id === otherThreadId ? otherProjectId : projectId,
            }),
        }),
        Layer.mock(BeadsService.BeadsService)({
          request: (project, request) => {
            sent.push({ projectId: project, request });
            return options.answer?.(project) ?? Effect.succeed({});
          },
        }),
      ),
    ),
  );
  return { sent, layer };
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
          method: "POST",
          path: "/issues",
          body: {
            actor: `t3:${threadId}`,
            title: "Fix login",
            issue_type: "task",
            priority: 2,
            dependencies: [{ depends_on_id: "app-z9", type: "blocks" }],
            metadata: { t3_thread: threadId },
          },
        },
      },
    ]);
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
