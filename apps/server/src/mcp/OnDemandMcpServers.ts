import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type {
  McpServerAvailabilityMode,
  McpServerName,
  McpServerTransport,
  ResolvedMcpServer,
  ThreadToolOverrides,
} from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { MemoryOverview } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { readMemoryOverview } from "./readMemoryOverview.ts";
import { readLoginShellVariables } from "../os-jank.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ExternalMcpClient from "./ExternalMcpClient.ts";
import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "./mcpEnvironmentReferences.ts";
import * as McpServerOAuth from "./McpServerOAuth.ts";
import {
  buildGortexMcpServer,
  findGortexExecutable,
  GORTEX_MCP_SERVER_NAME,
  prepareGortex,
} from "./gortex.ts";
import { resolveEffectiveMcpServers } from "./resolveAgentTools.ts";

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const MAX_POOL_ENTRIES = 16;
const SERVERS_PAGE_SIZE = 50;
const TOOLS_PAGE_SIZE = 25;
const MAX_TOOL_SCHEMA_BYTES = 16_000;
const MAX_TOOL_DESCRIPTION_CHARS = 240;
const MAX_CALL_OUTPUT_BYTES = 24_000;
const isExternalMcpClientError = Schema.is(ExternalMcpClient.ExternalMcpClientError);

export type OnDemandMcpAuthStatus =
  | "connected"
  | "needs_reauth"
  | "not_connected"
  | "not_applicable";

export interface OnDemandMcpServerSummary {
  readonly name: McpServerName;
  readonly availability: McpServerAvailabilityMode;
  readonly definedBy: "settings" | "project";
  readonly transport: "http" | "stdio";
  readonly authStatus: OnDemandMcpAuthStatus;
  readonly hasCustomOAuth: boolean;
}

export interface OnDemandMcpToolSummary {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
  readonly schemaTruncated?: boolean;
}

export interface OnDemandMcpCallOutput {
  readonly server: McpServerName;
  readonly tool: string;
  readonly isError: boolean;
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly truncated?: boolean;
}

export interface OnDemandMcpServersShape {
  readonly memoryOverview: (
    service: "lobu" | "honcho",
  ) => Effect.Effect<typeof MemoryOverview.Type, OrchestratorMcpFailure>;
  readonly withMemoryConnection: <A, E = never>(
    service: "lobu" | "honcho",
    use: (
      connection: ExternalMcpClient.ExternalMcpConnection,
    ) => Effect.Effect<A, ExternalMcpClient.ExternalMcpClientError | OrchestratorMcpFailure | E>,
  ) => Effect.Effect<
    A,
    OrchestratorMcpFailure | Exclude<E, ExternalMcpClient.ExternalMcpClientError>
  >;
  readonly listServers: (input: {
    readonly projectId: ProjectId | null;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly query?: string | undefined;
    readonly cursor?: number | undefined;
  }) => Effect.Effect<
    {
      readonly servers: ReadonlyArray<OnDemandMcpServerSummary>;
      readonly nextCursor: number | null;
    },
    OrchestratorMcpFailure
  >;
  readonly listTools: (input: {
    readonly providerSessionId: string;
    readonly projectId: ProjectId | null;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly cwd?: string | undefined;
    readonly server: McpServerName;
    readonly query?: string | undefined;
    readonly tool?: string | undefined;
    readonly cursor?: number | undefined;
  }) => Effect.Effect<
    {
      readonly server: McpServerName;
      readonly tools: ReadonlyArray<OnDemandMcpToolSummary>;
      readonly totalTools: number;
      readonly nextCursor: number | null;
    },
    OrchestratorMcpFailure
  >;
  readonly callTool: (input: {
    readonly providerSessionId: string;
    readonly projectId: ProjectId | null;
    readonly threadOverrides?: ThreadToolOverrides | undefined;
    readonly cwd?: string | undefined;
    readonly server: McpServerName;
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<OnDemandMcpCallOutput, OrchestratorMcpFailure>;
}

export class OnDemandMcpServers extends Context.Service<
  OnDemandMcpServers,
  OnDemandMcpServersShape
>()("t3/mcp/OnDemandMcpServers") {}

export interface OnDemandMcpServersOptions {
  readonly idleTimeoutMs?: number | undefined;
  readonly connect?: typeof ExternalMcpClient.connect | undefined;
}

interface PoolEntry {
  readonly key: string;
  readonly serverName: McpServerName;
  readonly projectId: ProjectId | null;
  readonly connection: ExternalMcpClient.ExternalMcpConnection;
  cachedTools: ReadonlyArray<ExternalMcpClient.ExternalMcpToolDescriptor> | undefined;
  activeOps: number;
  lastUsedAt: number;
  idleTimer: Fiber.Fiber<void, never> | undefined;
  closed: boolean;
}

function failMcp(code: OrchestratorMcpFailure["code"], message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

const encodeJson = Schema.encodeUnknownExit(Schema.fromJsonString(Schema.Unknown));

function utf8Bytes(value: unknown): number {
  const encoded = encodeJson(value);
  return Exit.isSuccess(encoded)
    ? Buffer.byteLength(encoded.value, "utf8")
    : Number.POSITIVE_INFINITY;
}

function fingerprintTransport(transport: McpServerTransport): string {
  const encoded = encodeJson(transport);
  return Exit.isSuccess(encoded) ? encoded.value : transport.type;
}

function hasExplicitAuthHeader(transport: McpServerTransport): boolean {
  if (transport.type !== "http") return false;
  return transport.headers.some(
    (header) =>
      header.name.toLowerCase() === "authorization" &&
      (header.value.length > 0 || header.valueRedacted === true),
  );
}

function compactDescription(description: string): string {
  const trimmed = description.trim().replace(/\s+/g, " ");
  if (trimmed.length <= MAX_TOOL_DESCRIPTION_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_TOOL_DESCRIPTION_CHARS - 1)}…`;
}

function boundCallContent(
  content: ReadonlyArray<unknown>,
  structuredContent: unknown,
): {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly truncated: boolean;
} {
  let remaining = MAX_CALL_OUTPUT_BYTES;
  let truncated = false;
  const bounded: unknown[] = [];

  for (const item of content) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const itemBytes = utf8Bytes(item);
    if (itemBytes <= remaining) {
      bounded.push(item);
      remaining -= itemBytes;
      continue;
    }
    if (
      typeof item === "object" &&
      item !== null &&
      !Array.isArray(item) &&
      (item as Record<string, unknown>).type === "text" &&
      typeof (item as Record<string, unknown>).text === "string"
    ) {
      const rawText = (item as { readonly text: string }).text;
      const sliceChars = Math.max(0, Math.floor(remaining / 2));
      bounded.push({
        type: "text",
        text: `${rawText.slice(0, sliceChars)}\n… (truncated to fit output budget)`,
      });
      truncated = true;
      remaining = 0;
      break;
    }
    bounded.push({
      type: "text",
      text: "[Omitted MCP content block: exceeded output size budget]",
    });
    truncated = true;
    remaining = 0;
    break;
  }

  let boundedStructured: unknown;
  if (structuredContent !== undefined) {
    if (utf8Bytes(structuredContent) <= remaining) {
      boundedStructured = structuredContent;
    } else {
      truncated = true;
    }
  }

  return {
    content: bounded,
    ...(boundedStructured === undefined ? {} : { structuredContent: boundedStructured }),
    truncated,
  };
}

function mapClientError(
  serverName: McpServerName,
  error: ExternalMcpClient.ExternalMcpClientError,
): OrchestratorMcpFailure {
  switch (error.code) {
    case "auth_required":
      return failMcp(
        "capability_denied",
        `MCP server "${serverName}" requires authentication. Ask the user to open T3 Code Settings → MCP and click Sign in on "${serverName}", then retry.`,
      );
    case "timeout":
      return failMcp("orchestration_error", error.message);
    case "limit_exceeded":
      return failMcp("invalid_request", error.message);
    case "protocol":
    case "transport":
    case "closed":
      return failMcp("orchestration_error", `MCP server "${serverName}" error: ${error.message}`);
  }
}

export const makeLayer = (
  options: OnDemandMcpServersOptions = {},
): Layer.Layer<OnDemandMcpServers, never, ServerSettings.ServerSettingsService> =>
  Layer.effect(
    OnDemandMcpServers,
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
      const mcpServerOAuth = yield* Effect.serviceOption(McpServerOAuth.McpServerOAuth);
      const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
      const serviceScope = yield* Effect.scope;
      const connectImpl = options.connect ?? ExternalMcpClient.connect;
      const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;

      interface OpeningEntry {
        readonly serverName: McpServerName;
        readonly projectId: ProjectId | null;
        readonly gate: Deferred.Deferred<PoolEntry, ExternalMcpClient.ExternalMcpClientError>;
        fiber: Fiber.Fiber<void, never> | undefined;
      }

      const pool = new Map<string, PoolEntry>();
      const opening = new Map<string, OpeningEntry>();

      const closeEntry = Effect.fn("OnDemandMcpServers.closeEntry")(function* (entry: PoolEntry) {
        if (entry.closed) return;
        entry.closed = true;
        if (pool.get(entry.key) === entry) {
          pool.delete(entry.key);
        }
        const timer = entry.idleTimer;
        entry.idleTimer = undefined;
        if (timer !== undefined) {
          yield* Fiber.interrupt(timer).pipe(Effect.ignore);
        }
        yield* entry.connection.close().pipe(Effect.ignore);
      });

      const scheduleIdleClose = Effect.fn("OnDemandMcpServers.scheduleIdleClose")(function* (
        entry: PoolEntry,
      ) {
        if (entry.closed || entry.activeOps > 0) return;
        const previousTimer = entry.idleTimer;
        entry.idleTimer = undefined;
        if (previousTimer !== undefined) {
          yield* Fiber.interrupt(previousTimer).pipe(Effect.ignore);
        }
        const fiber = yield* Effect.sleep(Duration.millis(idleTimeoutMs)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (entry.closed || entry.activeOps > 0) return Effect.void;
              // Clear before closeEntry so the timer fiber does not interrupt itself before connection.close().
              entry.idleTimer = undefined;
              return closeEntry(entry);
            }),
          ),
          Effect.forkIn(serviceScope),
        );
        entry.idleTimer = fiber;
      });

      const evictOverflowIfNeeded = Effect.gen(function* () {
        while (pool.size >= MAX_POOL_ENTRIES) {
          let oldestIdle: PoolEntry | undefined;
          for (const candidate of pool.values()) {
            if (candidate.activeOps > 0 || candidate.closed) continue;
            if (oldestIdle === undefined || candidate.lastUsedAt < oldestIdle.lastUsedAt) {
              oldestIdle = candidate;
            }
          }
          if (oldestIdle === undefined) break;
          yield* closeEntry(oldestIdle);
        }
      });

      const closeMatching = Effect.fn("OnDemandMcpServers.closeMatching")(function* (
        predicate: (entry: Pick<PoolEntry, "serverName" | "projectId">) => boolean,
      ) {
        const matchingOpening = [...opening.values()].filter(predicate);
        for (const inflight of matchingOpening) {
          if (inflight.fiber !== undefined) {
            yield* Fiber.interrupt(inflight.fiber).pipe(Effect.ignore);
          }
        }
        yield* Effect.forEach([...pool.values()].filter(predicate), (entry) => closeEntry(entry), {
          discard: true,
        });
      });

      // Invalidate pooled connections when OAuth tokens change or settings update.
      if (Option.isSome(mcpServerOAuth)) {
        yield* mcpServerOAuth.value.tokenChanges.pipe(
          Stream.runForEach((change) =>
            closeMatching(
              (entry) =>
                entry.serverName === change.name &&
                (change.projectId === null || entry.projectId === change.projectId),
            ),
          ),
          Effect.forkIn(serviceScope),
        );
      }

      yield* serverSettings.streamChanges.pipe(
        Stream.runForEach(() => closeMatching(() => true)),
        Effect.forkIn(serviceScope),
      );

      yield* Scope.addFinalizer(serviceScope, closeMatching(() => true).pipe(Effect.ignore));

      const prepareOnDemandServer = Effect.fn("OnDemandMcpServers.prepareOnDemandServer")(
        function* (input: {
          readonly server: McpServerName;
          readonly settingsOverview?: boolean;
          readonly projectId: ProjectId | null;
          readonly threadOverrides?: ThreadToolOverrides | undefined;
          readonly cwd?: string | undefined;
        }) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) =>
              failMcp(
                "orchestration_error",
                `Could not read MCP server settings: ${cause.message}`,
              ),
            ),
          );
          const catalog = resolveEffectiveMcpServers(
            settings,
            input.projectId,
            input.threadOverrides,
          );
          const target = catalog.find((entry) => entry.name === input.server);
          if (target === undefined) {
            const gortexMode = input.threadOverrides?.mcpServers?.[GORTEX_MCP_SERVER_NAME];
            if (
              input.server === GORTEX_MCP_SERVER_NAME &&
              gortexMode === "on-demand" &&
              Option.isSome(fileSystem)
            ) {
              const executable = yield* findGortexExecutable().pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem.value),
              );
              if (executable !== undefined) {
                if (input.cwd && Option.isSome(spawner)) {
                  yield* prepareGortex(executable, input.cwd, serviceScope).pipe(
                    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
                    Effect.catch((cause) =>
                      Effect.logWarning("Could not prepare on-demand Gortex", {
                        cwd: input.cwd,
                        cause,
                      }),
                    ),
                  );
                }
                return {
                  resolved: buildGortexMcpServer(executable),
                  definedBy: "settings" as const,
                };
              }
            }
            return yield* failMcp(
              "invalid_request",
              `No MCP server named "${input.server}" is configured for this thread. Call t3_mcp_servers_list to see available servers.`,
            );
          }
          if (target.availability === "always" && !input.settingsOverview) {
            return yield* failMcp(
              "invalid_request",
              `MCP server "${input.server}" is already attached natively in this session; call its native tools directly instead of using the on-demand proxy.`,
            );
          }
          if (target.availability === "off") {
            return yield* failMcp(
              "capability_denied",
              `MCP server "${input.server}" is turned off for this thread. Ask the user to set it to On demand or Always in T3 Code Settings → MCP.`,
            );
          }

          let resolved: ResolvedMcpServer = { name: target.name, transport: target.transport };
          const envNames = environmentReferenceNames([resolved]);
          if (envNames.length > 0) {
            const hostEnv = yield* HostProcess.Environment;
            const unset = envNames.filter((name) => hostEnv[name] === undefined);
            const shell: Partial<Record<string, string>> =
              unset.length === 0 || Option.isNone(spawner)
                ? {}
                : yield* readLoginShellVariables(unset).pipe(
                    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
                  );
            const expanded = expandEnvironmentReferences(
              [resolved],
              (name) => hostEnv[name] ?? shell[name],
            );
            if (expanded.servers.length === 0) {
              return yield* failMcp(
                "invalid_request",
                `MCP server "${input.server}" references unset environment variable(s): ${expanded.missing.join(", ")}.`,
              );
            }
            resolved = expanded.servers[0]!;
          }

          if (Option.isSome(mcpServerOAuth)) {
            const injected = yield* mcpServerOAuth.value.injectTokens([resolved], input.projectId);
            if (injected.length > 0) {
              resolved = injected[0]!;
            }
          }

          return { resolved, definedBy: target.definedBy };
        },
      );

      const claimEntry = Effect.fn("OnDemandMcpServers.claimEntry")(function* (entry: PoolEntry) {
        if (entry.closed) {
          return yield* new ExternalMcpClient.ExternalMcpClientError({
            code: "closed",
            message: "MCP connection closed while opening.",
          });
        }
        entry.activeOps += 1;
        entry.lastUsedAt = yield* Clock.currentTimeMillis;
        if (entry.idleTimer !== undefined) {
          const timer = entry.idleTimer;
          entry.idleTimer = undefined;
          yield* Fiber.interrupt(timer).pipe(Effect.ignore);
        }
        return entry;
      });

      const waitForEntry = Effect.fn("OnDemandMcpServers.waitForEntry")(function* (input: {
        readonly providerSessionId: string;
        readonly projectId: ProjectId | null;
        readonly cwd?: string | undefined;
        readonly resolved: ResolvedMcpServer;
      }) {
        const fp = fingerprintTransport(input.resolved.transport);
        const key = `${input.providerSessionId}\0${input.cwd ?? ""}\0${input.resolved.name}\0${fp}`;

        const existing = pool.get(key);
        if (existing !== undefined && !existing.closed) {
          return existing;
        }

        let openingEntry = opening.get(key);
        if (openingEntry === undefined) {
          const gate = yield* Deferred.make<PoolEntry, ExternalMcpClient.ExternalMcpClientError>();
          const nextOpening: OpeningEntry = {
            serverName: input.resolved.name,
            projectId: input.projectId,
            gate,
            fiber: undefined,
          };
          opening.set(key, nextOpening);
          // Run connection setup in serviceScope so caller timeouts do not trigger repeated cold spawns or orphan children.
          const openFiber = yield* Effect.gen(function* () {
            yield* evictOverflowIfNeeded;
            const connection = yield* connectImpl(input.resolved.transport, {
              cwd: input.cwd,
              spawner: Option.getOrUndefined(spawner),
            });
            const entry: PoolEntry = {
              key,
              serverName: input.resolved.name,
              projectId: input.projectId,
              connection,
              cachedTools: undefined,
              activeOps: 0,
              lastUsedAt: yield* Clock.currentTimeMillis,
              idleTimer: undefined,
              closed: false,
            };
            pool.set(key, entry);
            yield* scheduleIdleClose(entry);
            yield* Deferred.done(gate, Exit.succeed(entry)).pipe(Effect.ignore);
          }).pipe(
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (opening.get(key) === nextOpening) {
                  opening.delete(key);
                }
                if (Exit.isSuccess(exit)) return;
                const failure = Cause.findErrorOption(exit.cause);
                const error = Option.isSome(failure)
                  ? failure.value
                  : new ExternalMcpClient.ExternalMcpClientError({
                      code: "closed",
                      message: "MCP connection closed while opening.",
                    });
                yield* Deferred.done(gate, Exit.fail(error)).pipe(Effect.ignore);
              }),
            ),
            Effect.ignore,
            Effect.forkIn(serviceScope),
          );
          nextOpening.fiber = openFiber;
          openingEntry = nextOpening;
        }

        return yield* Deferred.await(openingEntry.gate);
      });

      const withPooledEntry = Effect.fn("OnDemandMcpServers.withPooledEntry")(function* <
        A,
        E = never,
      >(
        input: {
          readonly providerSessionId: string;
          readonly projectId: ProjectId | null;
          readonly cwd?: string | undefined;
          readonly resolved: ResolvedMcpServer;
        },
        use: (
          entry: PoolEntry,
        ) => Effect.Effect<
          A,
          ExternalMcpClient.ExternalMcpClientError | OrchestratorMcpFailure | E
        >,
      ) {
        const rawEntry = yield* waitForEntry(input).pipe(
          Effect.mapError((error) => mapClientError(input.resolved.name, error)),
        );
        let shouldClose = false;
        return yield* Effect.acquireUseRelease(
          claimEntry(rawEntry).pipe(
            Effect.mapError((error) => mapClientError(input.resolved.name, error)),
          ),
          (entry) =>
            use(entry).pipe(
              Effect.catch((error) => {
                if (isExternalMcpClientError(error)) {
                  if (
                    error.code === "auth_required" ||
                    error.code === "closed" ||
                    error.code === "transport"
                  ) {
                    shouldClose = true;
                  }
                  return Effect.fail(mapClientError(input.resolved.name, error));
                }
                return Effect.fail(
                  error as
                    | OrchestratorMcpFailure
                    | Exclude<E, ExternalMcpClient.ExternalMcpClientError>,
                );
              }),
            ),
          (entry) =>
            Effect.gen(function* () {
              entry.activeOps = Math.max(0, entry.activeOps - 1);
              entry.lastUsedAt = yield* Clock.currentTimeMillis;
              if (shouldClose) {
                yield* closeEntry(entry);
              } else {
                yield* scheduleIdleClose(entry);
              }
            }),
        );
      });

      const listServers: OnDemandMcpServersShape["listServers"] = Effect.fn(
        "OnDemandMcpServers.listServers",
      )(function* (input) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) =>
            failMcp("orchestration_error", `Could not read MCP server settings: ${cause.message}`),
          ),
        );
        const oauthStatuses = Option.isSome(mcpServerOAuth)
          ? yield* mcpServerOAuth.value
              .listStatuses(input.projectId === null ? {} : { projectId: input.projectId })
              .pipe(
                Effect.map((result) => result.servers),
                Effect.orElseSucceed(() => []),
              )
          : [];
        const statusByName = new Map(oauthStatuses.map((entry) => [entry.name, entry]));

        const query = input.query?.trim().toLowerCase() ?? "";
        const catalog = resolveEffectiveMcpServers(
          settings,
          input.projectId,
          input.threadOverrides,
        );
        const gortexMode = input.threadOverrides?.mcpServers?.[GORTEX_MCP_SERVER_NAME];
        const syntheticGortex: OnDemandMcpServerSummary[] = [];
        if (
          !catalog.some((entry) => entry.name === GORTEX_MCP_SERVER_NAME) &&
          (gortexMode === "on-demand" || gortexMode === true) &&
          Option.isSome(fileSystem)
        ) {
          const executable = yield* findGortexExecutable().pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem.value),
          );
          if (executable !== undefined) {
            syntheticGortex.push({
              name: GORTEX_MCP_SERVER_NAME,
              availability: gortexMode === true ? "always" : "on-demand",
              definedBy: "settings",
              transport: "stdio",
              authStatus: "not_applicable",
              hasCustomOAuth: false,
            });
          }
        }
        const filtered = [
          ...catalog
            .filter((entry) =>
              query.length === 0
                ? true
                : entry.name.toLowerCase().includes(query) ||
                  entry.availability.includes(query) ||
                  entry.transport.type.includes(query),
            )
            .map((entry): OnDemandMcpServerSummary => {
              const oauth = statusByName.get(entry.name);
              let authStatus: OnDemandMcpAuthStatus;
              if (entry.transport.type === "stdio") {
                authStatus = "not_applicable";
              } else if (oauth?.needsReauth === true) {
                authStatus = "needs_reauth";
              } else if (oauth?.connected === true || hasExplicitAuthHeader(entry.transport)) {
                authStatus = "connected";
              } else {
                authStatus = "not_connected";
              }
              return {
                name: entry.name,
                availability: entry.availability,
                definedBy: entry.definedBy,
                transport: entry.transport.type,
                authStatus,
                hasCustomOAuth:
                  entry.transport.type === "http" && entry.transport.oauth !== undefined,
              };
            }),
          ...syntheticGortex.filter((entry) =>
            query.length === 0
              ? true
              : entry.name.toLowerCase().includes(query) ||
                entry.availability.includes(query) ||
                entry.transport.includes(query),
          ),
        ].toSorted((left, right) => left.name.localeCompare(right.name));

        const start = Math.max(0, input.cursor ?? 0);
        const page = filtered.slice(start, start + SERVERS_PAGE_SIZE);
        const nextCursor = start + page.length < filtered.length ? start + page.length : null;
        return { servers: page, nextCursor };
      });

      const listTools: OnDemandMcpServersShape["listTools"] = Effect.fn(
        "OnDemandMcpServers.listTools",
      )(function* (input) {
        const { resolved } = yield* prepareOnDemandServer({
          server: input.server,
          projectId: input.projectId,
          threadOverrides: input.threadOverrides,
          cwd: input.cwd,
        });
        return yield* withPooledEntry(
          {
            providerSessionId: input.providerSessionId,
            projectId: input.projectId,
            cwd: input.cwd,
            resolved,
          },
          (entry) =>
            Effect.gen(function* () {
              const allTools =
                entry.cachedTools ??
                (yield* entry.connection.listTools().pipe(
                  Effect.tap((tools) =>
                    Effect.sync(() => {
                      entry.cachedTools = tools;
                    }),
                  ),
                ));

              const exactToolName = input.tool?.trim();
              if (exactToolName !== undefined && exactToolName.length > 0) {
                const match = allTools.find((candidate) => candidate.name === exactToolName);
                if (match === undefined) {
                  return yield* failMcp(
                    "invalid_request",
                    `MCP server "${input.server}" has no tool named "${exactToolName}". Call t3_mcp_tools_list without \`tool\` to list its tools.`,
                  );
                }
                const schemaBytes = utf8Bytes(match.inputSchema);
                const summary: OnDemandMcpToolSummary =
                  schemaBytes <= MAX_TOOL_SCHEMA_BYTES
                    ? {
                        name: match.name,
                        description: match.description,
                        inputSchema: match.inputSchema,
                      }
                    : {
                        name: match.name,
                        description: match.description,
                        schemaTruncated: true,
                      };
                return {
                  server: input.server,
                  tools: [summary],
                  totalTools: allTools.length,
                  nextCursor: null,
                };
              }

              const query = input.query?.trim().toLowerCase() ?? "";
              const filtered =
                query.length === 0
                  ? allTools
                  : allTools.filter(
                      (candidate) =>
                        candidate.name.toLowerCase().includes(query) ||
                        candidate.description.toLowerCase().includes(query),
                    );
              const start = Math.max(0, input.cursor ?? 0);
              const page = filtered
                .slice(start, start + TOOLS_PAGE_SIZE)
                .map((candidate): OnDemandMcpToolSummary => ({
                  name: candidate.name,
                  description: compactDescription(candidate.description),
                }));
              const nextCursor = start + page.length < filtered.length ? start + page.length : null;
              return {
                server: input.server,
                tools: page,
                totalTools: filtered.length,
                nextCursor,
              };
            }),
        );
      });

      const callTool: OnDemandMcpServersShape["callTool"] = Effect.fn(
        "OnDemandMcpServers.callTool",
      )(function* (input) {
        const { resolved } = yield* prepareOnDemandServer({
          server: input.server,
          projectId: input.projectId,
          threadOverrides: input.threadOverrides,
          cwd: input.cwd,
        });
        return yield* withPooledEntry(
          {
            providerSessionId: input.providerSessionId,
            projectId: input.projectId,
            cwd: input.cwd,
            resolved,
          },
          (entry) =>
            Effect.gen(function* () {
              const allTools =
                entry.cachedTools ??
                (yield* entry.connection.listTools().pipe(
                  Effect.tap((tools) =>
                    Effect.sync(() => {
                      entry.cachedTools = tools;
                    }),
                  ),
                ));
              if (!allTools.some((candidate) => candidate.name === input.tool)) {
                return yield* failMcp(
                  "invalid_request",
                  `MCP server "${input.server}" has no tool named "${input.tool}". Call t3_mcp_tools_list first to see available tool names.`,
                );
              }
              const result = yield* entry.connection.callTool(input.tool, input.arguments);
              const bounded = boundCallContent(result.content, result.structuredContent);
              return {
                server: input.server,
                tool: input.tool,
                isError: result.isError,
                content: bounded.content,
                ...(bounded.structuredContent === undefined
                  ? {}
                  : { structuredContent: bounded.structuredContent }),
                ...(bounded.truncated ? { truncated: true } : {}),
              };
            }),
        );
      });

      const withMemoryConnection: OnDemandMcpServersShape["withMemoryConnection"] = Effect.fn(
        "OnDemandMcpServers.withMemoryConnection",
      )(function* (service, use) {
        const { resolved } = yield* prepareOnDemandServer({
          server: service,
          projectId: null,
          settingsOverview: true,
        });
        return yield* withPooledEntry(
          { providerSessionId: `continuity-memory:${service}`, projectId: null, resolved },
          (entry) => use(entry.connection),
        );
      });

      const memoryOverview: OnDemandMcpServersShape["memoryOverview"] = Effect.fn(
        "OnDemandMcpServers.memoryOverview",
      )(function* (service) {
        return yield* withMemoryConnection(service, (connection) =>
          readMemoryOverview(service, connection),
        );
      });
      return OnDemandMcpServers.of({
        memoryOverview,
        withMemoryConnection,
        listServers,
        listTools,
        callTool,
      });
    }),
  );

export const layer = makeLayer();
