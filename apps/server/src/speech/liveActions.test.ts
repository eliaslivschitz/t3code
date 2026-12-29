import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as InProcessToolbox from "../mcp/InProcessToolbox.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isLiveActionTool, make } from "./liveActions.ts";

const threadId = ThreadId.make("thread-live");
const operator = {
  sessionId: AuthSessionId.make("session-live"),
  scopes: new Set([AuthOrchestrationOperateScope, AuthOrchestrationReadScope]),
};
const reader = {
  sessionId: AuthSessionId.make("session-read"),
  scopes: new Set([AuthOrchestrationReadScope]),
};

const shell = {
  id: threadId,
  deletedAt: null,
  archivedAt: null,
  activeRunId: null,
  pendingBackgroundTasks: [],
  runtimeMode: "approval-required",
  interactionMode: "plan",
  providerInstanceId: "codex",
} as unknown as OrchestrationV2ThreadShell;

const queueSchema = { type: "object", properties: { threadId: { type: "string" } } };
const tool = (name: string, description: string, inputSchema: unknown = {}) => ({
  name,
  description,
  inputSchema,
});

interface RecordedCall {
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

const toolbox = (
  tools: ReadonlyArray<ReturnType<typeof tool>>,
  reply: (name: string) => Effect.Effect<McpSchema.CallToolResult, McpSchema.InvalidParams>,
  calls: Array<RecordedCall> = [],
): InProcessToolbox.InProcessToolbox => ({
  visibleTools: (scope) =>
    Effect.succeed(
      tools.filter((entry) => entry.name !== "delegate_task" || scope.thread !== undefined),
    ),
  call: (scope, name, args) => {
    calls.push({ scope, name, args });
    return reply(name);
  },
});

const text = (value: string) =>
  Effect.succeed(new McpSchema.CallToolResult({ content: [{ type: "text", text: value }] }));

const environmentLayer = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-live")),
  getDescriptor: Effect.die("unused"),
});

const service = (box: InProcessToolbox.InProcessToolbox | undefined, thread = shell) =>
  make(() => Effect.succeed(thread)).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.effect(InProcessToolbox.Registry, Ref.make(box)),
        environmentLayer,
        ServerSettings.layerTest(),
      ),
    ),
  );

const catalog = [
  tool("t3_queue", "Manage a thread's queued messages", queueSchema),
  tool("delegate_task", "Start a background agent for a task"),
  tool("t3_thread_launch", "Start a separate thread"),
  tool("t3_thread_read", "Read thread progress"),
  tool("t3_thread_send", "Send a message to a thread", queueSchema),
  tool("request_secret", "Ask the user for a secret"),
  tool("t3_mcp_server_update", "Change an MCP server's queue settings and tokens"),
  tool("whatsapp_chats", "List queue of WhatsApp chats"),
  tool("t3_pending_request", "Answer the pending queue approval"),
];

it.effect("never lists a credential, approval, or server-configuration tool", () =>
  Effect.gen(function* () {
    const actions = yield* service(toolbox(catalog, () => text("ok")));
    const found = yield* actions.search({
      threadId,
      query: "queue secret approval settings tokens chats",
      caller: operator,
    });
    const names = found.map((action) => action.name);
    assert.deepStrictEqual(names, ["t3_queue"]);
    for (const denied of [
      "request_secret",
      "t3_mcp_server_update",
      "whatsapp_chats",
      "t3_pending_request",
      "tool_call",
    ]) {
      assert.isFalse(isLiveActionTool(denied));
    }
    for (const allowed of ["t3_queue", "delegate_task", "task_status", "t3_thread_send"]) {
      assert.isTrue(isLiveActionTool(allowed));
    }
  }),
);

it.effect("runs an action as the caller's client, narrowed to the thread's modes", () =>
  Effect.gen(function* () {
    const calls: Array<RecordedCall> = [];
    const actions = yield* service(toolbox(catalog, () => text("queued: 2"), calls));
    const result = yield* actions.run({
      threadId,
      action: "t3_queue",
      arguments: '{"action":"list"}',
      caller: operator,
    });
    assert.deepStrictEqual(result, { success: true, output: "queued: 2" });
    const call = calls[0];
    assert.isDefined(call);
    assert.strictEqual(call?.name, "t3_queue");
    assert.deepStrictEqual(call?.args, { action: "list", threadId });
    assert.isUndefined(call?.scope.thread);
    assert.deepStrictEqual(call?.scope.client?.narrowedTo, {
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
  }),
);

it.effect("refuses a denied action, a read-only caller, and arguments that are not an object", () =>
  Effect.gen(function* () {
    const calls: Array<RecordedCall> = [];
    const actions = yield* service(toolbox(catalog, () => text("ok"), calls));
    const denied = yield* actions.run({
      threadId,
      action: "request_secret",
      arguments: "{}",
      caller: operator,
    });
    const readOnly = yield* actions.run({
      threadId,
      action: "t3_queue",
      arguments: "{}",
      caller: reader,
    });
    const array = yield* actions.run({
      threadId,
      action: "t3_queue",
      arguments: "[1]",
      caller: operator,
    });
    const broken = yield* actions.run({
      threadId,
      action: "t3_queue",
      arguments: "{nope",
      caller: operator,
    });
    for (const result of [denied, readOnly, array, broken]) assert.isFalse(result.success);
    assert.lengthOf(calls, 0);
  }),
);

it.effect("reports a tool that rejects its arguments with the schema, and bounds the output", () =>
  Effect.gen(function* () {
    const actions = yield* service(
      toolbox(catalog, (name) =>
        name === "t3_queue"
          ? Effect.fail(new McpSchema.InvalidParams({ message: "action is required" }))
          : text(`Bearer abcdefghijklmnop ${"x".repeat(20_000)}`),
      ),
    );
    const invalid = yield* actions.run({
      threadId,
      action: "t3_queue",
      arguments: "{}",
      caller: operator,
    });
    assert.isFalse(invalid.success);
    assert.include(invalid.error ?? "", "action is required");
    assert.include(invalid.error ?? "", "Expected inputSchema");
    const long = yield* actions.run({
      threadId,
      action: "t3_thread_send",
      arguments: "{}",
      caller: operator,
    });
    assert.isTrue(long.success);
    assert.isBelow(long.output.length, 6_100);
    assert.notInclude(long.output, "abcdefghijklmnop");
  }),
);

it.effect("is unavailable until the toolbox is registered", () =>
  Effect.gen(function* () {
    const actions = yield* service(undefined);
    const error = yield* Effect.flip(
      actions.search({ threadId, query: "queue", caller: operator }),
    );
    assert.strictEqual(error._tag, "LiveActionsUnavailableError");
  }),
);

it.effect("lists and calls delegation only while the parent runs within the session ceiling", () =>
  Effect.gen(function* () {
    const registry = yield* McpSessionRegistry.__testing.make({}).pipe(
      Effect.provideService(
        HttpServer.HttpServer,
        HttpServer.HttpServer.of({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
          serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
        }),
      ),
      Effect.provide(Layer.mergeAll(environmentLayer, NodeServices.layer, NodeCrypto.layer)),
    );
    const calls: Array<RecordedCall> = [];
    const prepare = (thread: OrchestrationV2ThreadShell) =>
      service(
        toolbox(catalog, () => text("started"), calls),
        thread,
      ).pipe(Effect.provideService(McpSessionRegistry.McpSessionRegistry, registry));
    const args = {
      threadId,
      action: "delegate_task",
      arguments: '{"task":"Read build log"}',
      caller: operator,
    };
    const idle = yield* prepare(shell);
    const unavailable = yield* idle.run(args);
    assert.isFalse(unavailable.success);
    assert.include(unavailable.error ?? "", "active parent");
    for (const name of ["t3_thread_launch", "t3_thread_read"]) {
      const available = yield* idle.search({ threadId, query: name, caller: operator });
      assert.include(
        available.map((tool) => tool.name),
        name,
      );
    }
    const active = { ...shell, activeRunId: RunId.make("active") };
    const privileged = yield* prepare({ ...active, runtimeMode: "full-access" });
    assert.isFalse((yield* privileged.run(args)).success);
    assert.lengthOf(calls, 0);
    const allowed = yield* prepare(active);
    const visible = yield* allowed.search({ threadId, query: "delegate_task", caller: operator });
    assert.include(
      visible.map((tool) => tool.name),
      "delegate_task",
    );
    assert.isTrue((yield* allowed.run(args)).success);
    assert.strictEqual(calls[0]?.scope.thread?.threadId, threadId);
    assert.strictEqual(calls[0]?.args.mode, "async");
    assert.isUndefined(calls[0]?.scope.client);
  }),
);
