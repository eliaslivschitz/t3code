import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  McpServerName,
  ProjectId,
  ProviderInstanceId,
  type ResolvedMcpServer,
  ServerSettings,
  ThreadId,
  type McpServerOAuthStatusEntry,
  type ServerSettings as ServerSettingsType,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcessSpawner } from "effect/process";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettingsService from "../serverSettings.ts";
import * as ExternalMcpClient from "./ExternalMcpClient.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpServerOAuth from "./McpServerOAuth.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as OnDemandMcpServers from "./OnDemandMcpServers.ts";
import * as OnDemandMcpHandlers from "./toolkits/onDemandMcp/handlers.ts";
import { OnDemandMcpToolkit } from "./toolkits/onDemandMcp/tools.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const docsName = McpServerName.make("docs");
const lovableName = McpServerName.make("lovable");
const secretOffName = McpServerName.make("blocked");
const stdioName = McpServerName.make("local_echo");
const projectId = ProjectId.make("project-1");

function makeSettings(overrides: Record<string, unknown>): ServerSettingsType {
  return decodeServerSettings(overrides);
}

const makeFakeSettingsLayer = Effect.fn("makeFakeSettingsLayer")(function* (
  initial: ServerSettingsType,
) {
  let current = initial;
  const changes = yield* Queue.unbounded<ServerSettingsType>();
  const layer = Layer.succeed(ServerSettingsService.ServerSettingsService, {
    getSettings: Effect.sync(() => current),
    updateSettings: () => Effect.die("unused"),
    updateProjectMcpServer: () => Effect.die("unused"),
    streamChanges: Stream.fromQueue(changes),
  } as unknown as ServerSettingsService.ServerSettingsService["Service"]);
  return {
    layer,
    setSettings: (next: ServerSettingsType) =>
      Effect.gen(function* () {
        current = next;
        yield* Queue.offer(changes, next);
      }),
  };
});

const makeFakeOAuthLayer = Effect.fn("makeFakeOAuthLayer")(function* (
  initialStatuses: ReadonlyArray<McpServerOAuthStatusEntry> = [],
) {
  let statuses = initialStatuses;
  let injectedToken: string | undefined;
  const changes = yield* Queue.unbounded<McpServerOAuth.McpOAuthTokenChange>();
  const layer = Layer.succeed(McpServerOAuth.McpServerOAuth, {
    listStatuses: () => Effect.sync(() => ({ servers: statuses })),
    injectTokens: (servers: ReadonlyArray<ResolvedMcpServer>) =>
      Effect.sync(() =>
        servers.map((server: ResolvedMcpServer) =>
          injectedToken !== undefined && server.transport.type === "http"
            ? {
                ...server,
                transport: {
                  ...server.transport,
                  headers: [
                    ...server.transport.headers,
                    { name: "Authorization", value: `Bearer ${injectedToken}`, sensitive: true },
                  ],
                },
              }
            : server,
        ),
      ),
    tokenChanges: Stream.fromQueue(changes),
  } as unknown as McpServerOAuth.McpServerOAuth["Service"]);
  return {
    layer,
    setToken: (token: string | undefined) => {
      injectedToken = token;
    },
    setStatuses: (next: ReadonlyArray<McpServerOAuthStatusEntry>) => {
      statuses = next;
    },
    emitChange: (change: McpServerOAuth.McpOAuthTokenChange) => Queue.offer(changes, change),
  };
});

it.effect(
  "listServers uses local state only and reports availability and OAuth status without connecting",
  () =>
    Effect.gen(function* () {
      let connectCount = 0;
      const fakeSettings = yield* makeFakeSettingsLayer(
        makeSettings({
          mcpServers: {
            docs: {
              enabled: false,
              onDemand: true,
              transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
            },
            lovable: {
              enabled: false,
              onDemand: true,
              transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
            },
            blocked: {
              enabled: false,
              transport: {
                type: "http",
                url: "https://secret.example/mcp",
                headers: [{ name: "Authorization", value: "Bearer top-secret", sensitive: true }],
              },
            },
            local_echo: {
              enabled: false,
              onDemand: true,
              transport: { type: "stdio", command: "node", args: ["server.mjs"], env: [] },
            },
          },
          projectSettingsOverrides: {
            [projectId]: {
              mcpServers: {
                lovable: { enabled: true },
              },
            },
          },
        }),
      );
      const fakeOAuth = yield* makeFakeOAuthLayer([
        {
          name: docsName,
          connected: true,
          connectedAt: "2026-12-03T10:00:00.000Z",
          expiresAt: null,
          hasRefreshToken: true,
          scope: null,
        },
        {
          name: lovableName,
          connected: false,
          needsReauth: true,
          connectedAt: null,
          expiresAt: null,
          hasRefreshToken: false,
          scope: null,
        },
      ]);

      const layer = OnDemandMcpServers.makeLayer({
        connect: () =>
          Effect.sync(() => {
            connectCount += 1;
            return {
              listTools: () => Effect.succeed([]),
              callTool: () => Effect.succeed({ content: [], isError: false }),
              close: () => Effect.void,
            };
          }),
      }).pipe(Layer.provide(Layer.mergeAll(fakeSettings.layer, fakeOAuth.layer)));

      const result = yield* Effect.gen(function* () {
        const service = yield* OnDemandMcpServers.OnDemandMcpServers;
        return yield* service.listServers({ projectId });
      }).pipe(Effect.provide(layer));

      expect(connectCount).toBe(0);
      expect(result.servers).toEqual([
        {
          name: secretOffName,
          availability: "off",
          definedBy: "settings",
          transport: "http",
          authStatus: "connected",
          hasCustomOAuth: false,
        },
        {
          name: docsName,
          availability: "on-demand",
          definedBy: "settings",
          transport: "http",
          authStatus: "connected",
          hasCustomOAuth: false,
        },
        {
          name: stdioName,
          availability: "on-demand",
          definedBy: "settings",
          transport: "stdio",
          authStatus: "not_applicable",
          hasCustomOAuth: false,
        },
        {
          name: lovableName,
          availability: "always",
          definedBy: "settings",
          transport: "http",
          authStatus: "needs_reauth",
          hasCustomOAuth: false,
        },
      ]);
      // No URLs, headers, or command lines appear in discovery results.
      expect(JSON.stringify(result)).not.toContain("top-secret");
      expect(JSON.stringify(result)).not.toContain("docs.example");
      expect(JSON.stringify(result)).not.toContain("server.mjs");
    }),
);

it.effect(
  "refuses off and always servers, and clears inherited onDemand when overridden to false",
  () =>
    Effect.gen(function* () {
      let connectCount = 0;
      const fakeSettings = yield* makeFakeSettingsLayer(
        makeSettings({
          mcpServers: {
            docs: {
              enabled: false,
              onDemand: true,
              transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
            },
            lovable: {
              enabled: true,
              transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
            },
            blocked: {
              enabled: false,
              transport: { type: "http", url: "https://blocked.example/mcp", headers: [] },
            },
          },
          projectSettingsOverrides: {
            [projectId]: {
              mcpServers: {
                // Project turns off an environment on-demand server.
                docs: { enabled: false },
              },
            },
          },
        }),
      );

      const layer = OnDemandMcpServers.makeLayer({
        connect: () => {
          connectCount += 1;
          return Effect.die("should not connect");
        },
      }).pipe(Layer.provide(fakeSettings.layer));

      const failures = yield* Effect.gen(function* () {
        const service = yield* OnDemandMcpServers.OnDemandMcpServers;
        const offErr = yield* service
          .listTools({ providerSessionId: "sess-1", projectId: null, server: secretOffName })
          .pipe(Effect.flip);
        const projectOffErr = yield* service
          .listTools({ providerSessionId: "sess-1", projectId, server: docsName })
          .pipe(Effect.flip);
        const threadOffErr = yield* service
          .callTool({
            providerSessionId: "sess-1",
            projectId: null,
            threadOverrides: { mcpServers: { docs: false } },
            server: docsName,
            tool: "search",
            arguments: {},
          })
          .pipe(Effect.flip);
        const alwaysErr = yield* service
          .listTools({ providerSessionId: "sess-1", projectId: null, server: lovableName })
          .pipe(Effect.flip);
        return { offErr, projectOffErr, threadOffErr, alwaysErr };
      }).pipe(Effect.provide(layer));

      expect(connectCount).toBe(0);
      expect(failures.offErr.code).toBe("capability_denied");
      expect(failures.projectOffErr.code).toBe("capability_denied");
      expect(failures.threadOffErr.code).toBe("capability_denied");
      expect(failures.alwaysErr.code).toBe("invalid_request");
      expect(failures.alwaysErr.message).toContain("native tools");
    }),
);

it.effect(
  "connects lazily over HTTP (including SSE + older protocol version), pools across inspect/call, handles 401 and rejects redirects",
  () =>
    Effect.gen(function* () {
      let initCalls = 0;
      let listCalls = 0;
      let callCalls = 0;
      let closeCalls = 0;
      const closedFirst = yield* Deferred.make<void>();
      const closedSecond = yield* Deferred.make<void>();
      let seenAuthHeaders: Array<string | null> = [];
      let forceUnauthorized = false;
      let forceRedirect = false;

      const fakeFetch: typeof fetch = async (_input, init) => {
        const method = init?.method ?? "GET";
        const headers = new Headers(init?.headers);
        if (method === "DELETE") {
          closeCalls += 1;
          if (closeCalls === 1) Deferred.doneUnsafe(closedFirst, Exit.void);
          if (closeCalls === 2) Deferred.doneUnsafe(closedSecond, Exit.void);
          return new Response(null, { status: 204 });
        }
        if (forceRedirect) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/mcp" },
          });
        }
        if (forceUnauthorized) {
          return new Response("Unauthorized", {
            status: 401,
            headers: { "www-authenticate": 'Bearer error="invalid_token"' },
          });
        }
        const payload = JSON.parse(String(init?.body ?? "{}")) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
        };
        seenAuthHeaders.push(headers.get("authorization"));
        if (payload.method === "initialize") {
          initCalls += 1;
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: payload.id,
              // Real-world servers negotiate older protocol versions such as 2025-03-26.
              result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "http-sess-42",
              },
            },
          );
        }
        if (payload.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (payload.method === "tools/list") {
          listCalls += 1;
          // Respond via SSE stream to test Streamable HTTP SSE parsing.
          const sse = [
            "event: message",
            `data: ${JSON.stringify({
              jsonrpc: "2.0",
              id: payload.id,
              result: {
                tools: [
                  {
                    name: "search_docs",
                    description: "Search framework documentation.",
                    inputSchema: {
                      type: "object",
                      properties: { query: { type: "string" } },
                      required: ["query"],
                    },
                  },
                ],
              },
            })}`,
            "",
            "",
          ].join("\n");
          return new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (payload.method === "tools/call") {
          callCalls += 1;
          const args = (payload.params?.arguments ?? {}) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: payload.id,
              result: {
                content: [{ type: "text", text: `Found docs for ${String(args.query)}` }],
                isError: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Not found", { status: 404 });
      };

      const fakeSettings = yield* makeFakeSettingsLayer(
        makeSettings({
          mcpServers: {
            docs: {
              enabled: false,
              onDemand: true,
              transport: { type: "http", url: "https://docs.example/mcp", headers: [] },
            },
          },
        }),
      );
      const fakeOAuth = yield* makeFakeOAuthLayer();
      fakeOAuth.setToken("tok-1");

      const layer = OnDemandMcpServers.makeLayer({
        idleTimeoutMs: 5_000,
        connect: (transport, opts) =>
          ExternalMcpClient.connect(transport, { ...opts, fetchImpl: fakeFetch }),
      }).pipe(Layer.provide(Layer.mergeAll(fakeSettings.layer, fakeOAuth.layer)));

      yield* Effect.gen(function* () {
        const service = yield* OnDemandMcpServers.OnDemandMcpServers;

        // 1. Compact tools list (no schema yet).
        const compact = yield* service.listTools({
          providerSessionId: "sess-1",
          projectId: null,
          server: docsName,
        });
        expect(compact.tools).toEqual([
          { name: "search_docs", description: "Search framework documentation." },
        ]);

        // 2. Exact tool lookup reuses the same pooled connection & tool cache.
        const detailed = yield* service.listTools({
          providerSessionId: "sess-1",
          projectId: null,
          server: docsName,
          tool: "search_docs",
        });
        expect(detailed.tools[0]?.inputSchema).toEqual({
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        });

        // 3. Tool call reuses the same connection (initCalls stays 1!).
        const called = yield* service.callTool({
          providerSessionId: "sess-1",
          projectId: null,
          server: docsName,
          tool: "search_docs",
          arguments: { query: "Effect" },
        });
        expect(called.isError).toBe(false);
        expect(called.content).toEqual([{ type: "text", text: "Found docs for Effect" }]);
        expect(initCalls).toBe(1);
        expect(listCalls).toBe(1);
        expect(callCalls).toBe(1);
        expect(seenAuthHeaders[0]).toBe("Bearer tok-1");

        // 4. OAuth token change closes old connection and reconnects with new token.
        fakeOAuth.setToken("tok-2");
        yield* fakeOAuth.emitChange({ name: docsName, projectId: null });
        yield* Deferred.await(closedFirst);
        expect(closeCalls).toBe(1);

        yield* service.callTool({
          providerSessionId: "sess-1",
          projectId: null,
          server: docsName,
          tool: "search_docs",
          arguments: { query: "Schema" },
        });
        expect(initCalls).toBe(2);
        expect(seenAuthHeaders.at(-1)).toBe("Bearer tok-2");

        // 4b. Advancing TestClock past idleTimeoutMs evicts and closes the pooled connection.
        yield* TestClock.adjust("6 seconds");
        yield* Deferred.await(closedSecond);
        expect(closeCalls).toBe(2);

        // 5. HTTP 401 surfaces clear Sign-in guidance.
        forceUnauthorized = true;
        const authError = yield* service
          .callTool({
            providerSessionId: "sess-1",
            projectId: null,
            server: docsName,
            tool: "search_docs",
            arguments: { query: "fail" },
          })
          .pipe(Effect.flip);
        expect(authError.code).toBe("capability_denied");
        expect(authError.message).toContain("Sign in");
        forceUnauthorized = false;

        // 6. Redirects are refused to protect credentials.
        forceRedirect = true;
        const redirectError = yield* service
          .listTools({
            providerSessionId: "sess-2",
            projectId: null,
            server: docsName,
          })
          .pipe(Effect.flip);
        expect(redirectError.code).toBe("orchestration_error");
        expect(redirectError.message).toContain("redirect");
      }).pipe(Effect.provide(layer));
    }),
);

it.live(
  "connects lazily to a real stdio MCP server, calls a tool, and closes cleanly on idle",
  () =>
    Effect.gen(function* () {
      const serverScript = [
        'const rl = require("node:readline").createInterface({ input: process.stdin });',
        'rl.on("line", (line) => {',
        "  const msg = JSON.parse(line);",
        '  if (msg.method === "initialize") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } }) + "\\n");',
        '  } else if (msg.method === "tools/list") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "Echo input", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } }) + "\\n");',
        '  } else if (msg.method === "tools/call") {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong:" + msg.params.arguments.text + ":" + (process.env.DEMO_TAG || "") }], isError: false } }) + "\\n");',
        "  }",
        "});",
      ].join("\n");

      const fakeSettings = yield* makeFakeSettingsLayer(
        makeSettings({
          mcpServers: {
            local_echo: {
              enabled: false,
              onDemand: true,
              transport: {
                type: "stdio",
                command: process.execPath,
                args: ["-e", serverScript],
                env: [{ name: "DEMO_TAG", value: "ok", sensitive: false }],
              },
            },
          },
        }),
      );

      const layer = OnDemandMcpServers.makeLayer({ idleTimeoutMs: 150 }).pipe(
        Layer.provide(Layer.mergeAll(fakeSettings.layer, NodeServices.layer)),
      );

      const called = yield* Effect.gen(function* () {
        const service = yield* OnDemandMcpServers.OnDemandMcpServers;
        const tools = yield* service.listTools({
          providerSessionId: "stdio-sess",
          projectId: null,
          server: stdioName,
        });
        expect(tools.tools).toEqual([{ name: "ping", description: "Echo input" }]);
        const result = yield* service.callTool({
          providerSessionId: "stdio-sess",
          projectId: null,
          server: stdioName,
          tool: "ping",
          arguments: { text: "hello" },
        });
        return result;
      }).pipe(Effect.provide(layer));

      expect(called.isError).toBe(false);
      expect(called.content).toEqual([{ type: "text", text: "pong:hello:ok" }]);
    }),
);

it.live(
  "kills stdio MCP child process if interrupted during initialize",
  () =>
    Effect.gen(function* () {
      const serverScript = "setInterval(() => {}, 60_000);";
      const realSpawner = yield* Effect.provide(
        ChildProcessSpawner.ChildProcessSpawner,
        NodeServices.layer,
      );
      const spawned = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>();
      const trackingSpawner = ChildProcessSpawner.make((command) =>
        realSpawner.spawn(command).pipe(
          Effect.tap((handle) => Deferred.succeed(spawned, handle).pipe(Effect.ignore)),
        ),
      );

      const outcome = yield* ExternalMcpClient.connect(
        {
          type: "stdio",
          command: process.execPath,
          args: ["-e", serverScript],
          env: [],
        },
        { spawner: trackingSpawner, initTimeoutMs: 10_000 },
      ).pipe(Effect.timeoutOption(Duration.millis(400)));

      expect(Option.isNone(outcome)).toBe(true);
      const handle = yield* Deferred.await(spawned);
      const exitCode = yield* handle.exitCode.pipe(Effect.timeoutOption(Duration.seconds(5)));
      expect(Option.isSome(exitCode)).toBe(true);
    }),
);

it.live(
  "withMemoryConnection deduplicates cold connects across caller timeouts and reuses the warm entry",
  () =>
    Effect.gen(function* () {
      let connectCalls = 0;
      let closeCalls = 0;
      const allowConnect = yield* Deferred.make<void>();
      const connectStarted = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();

      const fakeSettings = yield* makeFakeSettingsLayer(
        makeSettings({
          mcpServers: {
            honcho: {
              enabled: true,
              onDemand: false,
              transport: {
                type: "stdio",
                command: process.execPath,
                args: ["-e", ""],
                env: [],
              },
            },
          },
        }),
      );

      const layer = OnDemandMcpServers.makeLayer({
        idleTimeoutMs: 60_000,
        connect: () =>
          Effect.gen(function* () {
            connectCalls += 1;
            yield* Deferred.succeed(connectStarted, undefined).pipe(Effect.ignore);
            yield* Deferred.await(allowConnect);
            return {
              listTools: () => Effect.succeed([]),
              callTool: () =>
                Effect.succeed({ content: [{ type: "text", text: "ok" }], isError: false }),
              close: () =>
                Effect.sync(() => {
                  closeCalls += 1;
                }).pipe(Effect.tap(() => Deferred.succeed(closed, undefined).pipe(Effect.ignore))),
            };
          }),
      }).pipe(Layer.provide(fakeSettings.layer));

      const result = yield* Effect.gen(function* () {
        const service = yield* OnDemandMcpServers.OnDemandMcpServers;

        const first = yield* service
          .withMemoryConnection("honcho", (conn) => conn.callTool("recall", {}))
          .pipe(Effect.timeoutOption(Duration.millis(50)));
        expect(Option.isNone(first)).toBe(true);
        yield* Deferred.await(connectStarted);

        // Second caller arrives while cold connect is still in flight; it must reuse the same open.
        yield* Deferred.succeed(allowConnect, undefined);
        return yield* service.withMemoryConnection("honcho", (conn) => conn.callTool("recall", {}));
      }).pipe(Effect.provide(layer));

      expect(connectCalls).toBe(1);
      expect(result.isError).toBe(false);
      yield* Deferred.await(closed);
      expect(closeCalls).toBe(1);
    }),
);

it.effect(
  "toolkit allows t3_mcp_servers_list in plan mode but blocks t3_mcp_tools_list and t3_mcp_tool_call outside full-access/default",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-plan");
      const providerInstanceId = ProviderInstanceId.make("claudeAgent");
      const envId = EnvironmentId.make("env-local");
      let executed = false;

      const fakeThreadManagement = Layer.succeed(ThreadManagementService.ThreadManagementService, {
        getThreadShell: () =>
          Effect.succeed({
            id: threadId,
            projectId,
            archivedAt: null,
            deletedAt: null,
            activeRunId: "run-1",
            providerInstanceId,
            runtimeMode: "approval-required",
            interactionMode: "plan",
            worktreePath: null,
            pendingBackgroundTasks: [],
            toolOverrides: undefined,
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

      const fakeProjects = Layer.succeed(ProjectService.ProjectService, {
        getById: () => Effect.succeedNone,
      } as unknown as ProjectService.ProjectService["Service"]);

      const fakeOnDemand = Layer.succeed(OnDemandMcpServers.OnDemandMcpServers, {
        memoryOverview: () => Effect.die("Unexpected settings request"),
        withMemoryConnection: () => Effect.die("Unexpected continuity memory request"),
        listServers: () =>
          Effect.succeed({
            servers: [
              {
                name: docsName,
                availability: "on-demand",
                definedBy: "settings",
                transport: "http",
                authStatus: "connected",
                hasCustomOAuth: false,
              },
            ],
            nextCursor: null,
          }),
        listTools: () =>
          Effect.sync(() => {
            executed = true;
            return { server: docsName, tools: [], totalTools: 0, nextCursor: null };
          }),
        callTool: () =>
          Effect.sync(() => {
            executed = true;
            return { server: docsName, tool: "x", isError: false, content: [] };
          }),
      });

      const scope = McpInvocationContext.McpInvocationContext.of({
        environmentId: envId,
        issuedAt: Date.UTC(2026, 11, 3, 12, 0, 0),
        requestNamespace: "test",
        client: undefined,
        thread: {
          threadId,
          providerInstanceId,
          providerSessionId: "sess-plan",
        },
        capabilities: new Set(["orchestration"]),
        toolExposure: "deferred",
      });

      const handlerLayer = McpToolAccess.HandlersLayer.layer(OnDemandMcpHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            fakeThreadManagement,
            fakeProjects,
            fakeOnDemand,
            Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
          ),
        ),
      );

      const results = yield* Effect.gen(function* () {
        const toolkit = yield* OnDemandMcpToolkit;
        const listed = yield* toolkit
          .handle("t3_mcp_servers_list", {})
          .pipe(Stream.unwrap, Stream.runCollect);
        const inspectResult = yield* toolkit
          .handle("t3_mcp_tools_list", { server: docsName })
          .pipe(Stream.unwrap, Stream.runCollect);
        const callResult = yield* toolkit
          .handle("t3_mcp_tool_call", {
            server: docsName,
            tool: "search",
          })
          .pipe(Stream.unwrap, Stream.runCollect);
        return {
          listed: listed.at(-1),
          inspectResult: inspectResult.at(-1),
          callResult: callResult.at(-1),
        };
      }).pipe(Effect.provide(handlerLayer));

      assert.isFalse(results.listed?.isFailure);
      assert.isTrue(results.inspectResult?.isFailure);
      assert.isTrue(results.callResult?.isFailure);
      expect(executed).toBe(false);
    }),
);
