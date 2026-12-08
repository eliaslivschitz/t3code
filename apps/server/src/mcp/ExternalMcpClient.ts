import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type McpHttpTransport,
  type McpServerTransport,
  type McpStdioTransport,
  mcpServerVariableRecord,
} from "@t3tools/contracts";

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const INIT_TIMEOUT_MS = 15_000;
const LIST_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 1_000;
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const MAX_LIST_PAGES = 20;
const MAX_LIST_TOOLS = 2_000;

const SAFE_HOST_ENV_KEYS: ReadonlySet<string> = new Set([
  "APPDATA",
  "COMSPEC",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "PATH",
  "PATHEXT",
  "PROGRAMDATA",
  "SHELL",
  "SSL_CERT_FILE",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TERM",
  "TMP",
  "USER",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
]);

const JsonUnknown = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeUnknownExit(JsonUnknown);
const decodeJson = Schema.decodeUnknownExit(JsonUnknown);

function stringifyJson(value: unknown): string | null {
  const encoded = encodeJson(value);
  return Exit.isSuccess(encoded) ? encoded.value : null;
}

function parseJson(text: string): unknown {
  const decoded = decodeJson(text);
  return Exit.isSuccess(decoded) ? decoded.value : undefined;
}

export class ExternalMcpClientError extends Schema.TaggedError<ExternalMcpClientError>()(
  "ExternalMcpClientError",
  {
    code: Schema.Literals([
      "auth_required",
      "timeout",
      "transport",
      "protocol",
      "limit_exceeded",
      "closed",
    ]),
    message: Schema.String,
    wwwAuthenticate: Schema.optionalKey(Schema.String),
  },
) {}

const isExternalMcpClientError = Schema.is(ExternalMcpClientError);

export interface ExternalMcpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

export interface ExternalMcpCallResult {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

export interface ExternalMcpConnection {
  readonly listTools: () => Effect.Effect<
    ReadonlyArray<ExternalMcpToolDescriptor>,
    ExternalMcpClientError
  >;
  readonly callTool: (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<ExternalMcpCallResult, ExternalMcpClientError>;
  readonly close: () => Effect.Effect<void>;
}

export interface ExternalMcpConnectOptions {
  readonly cwd?: string | undefined;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly initTimeoutMs?: number | undefined;
  readonly listTimeoutMs?: number | undefined;
  readonly callTimeoutMs?: number | undefined;
}

type JsonRpcId = number;

interface JsonRpcResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonRpcError(error: unknown): string {
  if (!isRecord(error)) return "MCP server returned an unknown JSON-RPC error.";
  const message = typeof error.message === "string" ? error.message : "Unknown MCP error";
  const code = typeof error.code === "number" ? ` (code ${error.code})` : "";
  return `${message}${code}`;
}

function parseToolDescriptor(entry: unknown): ExternalMcpToolDescriptor | null {
  if (!isRecord(entry) || typeof entry.name !== "string" || entry.name.length === 0) return null;
  return {
    name: entry.name,
    description: typeof entry.description === "string" ? entry.description : "",
    inputSchema: entry.inputSchema ?? { type: "object", properties: {} },
  };
}

function parseCallToolResult(result: unknown): ExternalMcpCallResult | null {
  if (!isRecord(result)) return null;
  const content = Array.isArray(result.content) ? result.content : [];
  const isError = result.isError === true;
  return {
    content,
    ...(result.structuredContent === undefined
      ? {}
      : { structuredContent: result.structuredContent }),
    isError,
  };
}

function buildStdioEnv(
  transport: McpStdioTransport,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value === undefined) continue;
    if (SAFE_HOST_ENV_KEYS.has(key.toUpperCase())) {
      env[key] = value;
    }
  }
  const configured = mcpServerVariableRecord(transport.env);
  for (const [key, value] of Object.entries(configured)) {
    env[key] = value;
  }
  return env;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ExternalMcpClientError({
          code: "limit_exceeded",
          message: `MCP response exceeded the ${maxBytes}-byte size limit.`,
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function extractResponseFromSse(sseText: string, expectedId: JsonRpcId): JsonRpcResponse | null {
  let matched: JsonRpcResponse | null = null;
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (payload.length === 0) return;
    const parsed = parseJson(payload);
    if (isRecord(parsed) && parsed.id === expectedId) {
      matched = parsed as JsonRpcResponse;
    }
  };

  for (const rawLine of sseText.split(/\r?\n/u)) {
    if (rawLine === "") {
      flushEvent();
      if (matched !== null) return matched;
      continue;
    }
    if (rawLine.startsWith("data:")) {
      const content = rawLine.slice(5);
      dataLines.push(content.startsWith(" ") ? content.slice(1) : content);
    }
  }
  flushEvent();
  return matched;
}

const connectHttp = Effect.fn("ExternalMcpClient.connectHttp")(function* (
  transport: McpHttpTransport,
  options: ExternalMcpConnectOptions,
): Effect.fn.Return<ExternalMcpConnection, ExternalMcpClientError> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const initTimeoutMs = options.initTimeoutMs ?? INIT_TIMEOUT_MS;
  const listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;
  const callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  const baseHeaders = mcpServerVariableRecord(transport.headers);

  let nextId = 1;
  let sessionId: string | undefined;
  let negotiatedProtocolVersion: string | undefined;
  let closed = false;

  const buildHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    for (const [key, value] of Object.entries(baseHeaders)) {
      headers[key] = value;
    }
    if (sessionId !== undefined) {
      headers["mcp-session-id"] = sessionId;
    }
    if (negotiatedProtocolVersion !== undefined) {
      headers["mcp-protocol-version"] = negotiatedProtocolVersion;
    }
    return headers;
  };

  const rpc = (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Effect.Effect<unknown, ExternalMcpClientError> =>
    Effect.tryPromise({
      try: async (signal) => {
        if (closed) {
          throw new ExternalMcpClientError({
            code: "closed",
            message: "MCP client connection is closed.",
          });
        }
        const id = nextId++;
        const requestBody = stringifyJson({ jsonrpc: "2.0", id, method, params });
        if (requestBody === null) {
          throw new ExternalMcpClientError({
            code: "protocol",
            message: `Could not serialize MCP '${method}' arguments as JSON.`,
          });
        }
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
        let response: Response;
        try {
          response = await fetchImpl(transport.url, {
            method: "POST",
            headers: buildHeaders(),
            body: requestBody,
            redirect: "manual",
            signal: combinedSignal,
          });
        } catch (error) {
          if (timeoutSignal.aborted) {
            throw new ExternalMcpClientError({
              code: "timeout",
              message: `MCP request '${method}' timed out after ${timeoutMs}ms.`,
            });
          }
          throw new ExternalMcpClientError({
            code: "transport",
            message: `Could not reach MCP server for '${method}': ${error instanceof Error ? error.message : String(error)}`,
          });
        }

        const returnedSessionId = response.headers.get("mcp-session-id");
        if (returnedSessionId && returnedSessionId.trim().length > 0) {
          sessionId = returnedSessionId.trim();
        }

        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined);
          throw new ExternalMcpClientError({
            code: "transport",
            message:
              "MCP server returned an HTTP redirect; redirects are not followed to protect credentials. Update the server URL to its final endpoint.",
          });
        }

        if (response.status === 401) {
          const wwwAuthenticate = response.headers.get("www-authenticate") ?? undefined;
          await response.body?.cancel().catch(() => undefined);
          throw new ExternalMcpClientError({
            code: "auth_required",
            message: "MCP server requires authentication (HTTP 401).",
            ...(wwwAuthenticate === undefined ? {} : { wwwAuthenticate }),
          });
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new ExternalMcpClientError({
            code: "transport",
            message: `MCP server responded with HTTP ${response.status} for '${method}'.`,
          });
        }

        const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
        const bodyText = await readBoundedText(response, MAX_MESSAGE_BYTES);

        let message: JsonRpcResponse | null = null;
        if (contentType.includes("text/event-stream")) {
          message = extractResponseFromSse(bodyText, id);
        } else {
          const parsed = parseJson(bodyText);
          if (parsed === undefined) {
            throw new ExternalMcpClientError({
              code: "protocol",
              message: `MCP server returned invalid JSON for '${method}'.`,
            });
          }
          if (Array.isArray(parsed)) {
            const match = parsed.find((entry) => isRecord(entry) && entry.id === id);
            message = isRecord(match) ? (match as JsonRpcResponse) : null;
          } else if (isRecord(parsed)) {
            message = parsed as JsonRpcResponse;
          }
        }

        if (message === null) {
          throw new ExternalMcpClientError({
            code: "protocol",
            message: `MCP server response for '${method}' did not include a matching JSON-RPC result.`,
          });
        }
        if (message.error !== undefined) {
          throw new ExternalMcpClientError({
            code: "protocol",
            message: parseJsonRpcError(message.error),
          });
        }
        return message.result;
      },
      catch: (error) =>
        isExternalMcpClientError(error)
          ? error
          : new ExternalMcpClientError({
              code: "transport",
              message: error instanceof Error ? error.message : String(error),
            }),
    });

  const notifyInitialized = Effect.tryPromise({
    try: async (signal) => {
      const body = stringifyJson({ jsonrpc: "2.0", method: "notifications/initialized" });
      if (body === null) return;
      const timeoutSignal = AbortSignal.timeout(5_000);
      const response = await fetchImpl(transport.url, {
        method: "POST",
        headers: buildHeaders(),
        body,
        redirect: "manual",
        signal: AbortSignal.any([signal, timeoutSignal]),
      });
      await response.body?.cancel().catch(() => undefined);
    },
    catch: () => undefined,
  }).pipe(Effect.ignore);

  const close = Effect.fn("ExternalMcpClient.http.close")(function* () {
    if (closed) return;
    closed = true;
    const activeSessionId = sessionId;
    if (activeSessionId === undefined) return;
    yield* Effect.tryPromise({
      try: async () => {
        const headers: Record<string, string> = {
          ...baseHeaders,
          "mcp-session-id": activeSessionId,
        };
        const response = await fetchImpl(transport.url, {
          method: "DELETE",
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(3_000),
        });
        await response.body?.cancel().catch(() => undefined);
      },
      catch: () => undefined,
    }).pipe(Effect.ignore);
  });

  yield* Effect.gen(function* () {
    const initResult = yield* rpc(
      "initialize",
      {
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "t3-code", version: "1.0.0" },
      },
      initTimeoutMs,
    );
    if (isRecord(initResult) && typeof initResult.protocolVersion === "string") {
      negotiatedProtocolVersion = initResult.protocolVersion;
    }
    yield* notifyInitialized;
  }).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : close())));

  const listTools = Effect.fn("ExternalMcpClient.http.listTools")(function* () {
    const tools: ExternalMcpToolDescriptor[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = yield* rpc(
        "tools/list",
        cursor === undefined ? {} : { cursor },
        listTimeoutMs,
      );
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        return yield* new ExternalMcpClientError({
          code: "protocol",
          message: "MCP server returned an invalid tools/list response.",
        });
      }
      for (const entry of result.tools) {
        const descriptor = parseToolDescriptor(entry);
        if (descriptor === null) continue;
        tools.push(descriptor);
        if (tools.length > MAX_LIST_TOOLS) {
          return yield* new ExternalMcpClientError({
            code: "limit_exceeded",
            message: `MCP server advertised more than ${MAX_LIST_TOOLS} tools.`,
          });
        }
      }
      const nextCursor =
        typeof result.nextCursor === "string" && result.nextCursor.length > 0
          ? result.nextCursor
          : undefined;
      if (nextCursor === undefined) break;
      if (seenCursors.has(nextCursor)) {
        return yield* new ExternalMcpClientError({
          code: "protocol",
          message: "MCP server returned a cyclic tools/list pagination cursor.",
        });
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return tools;
  });

  const callTool = Effect.fn("ExternalMcpClient.http.callTool")(function* (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const result = yield* rpc("tools/call", { name, arguments: args }, callTimeoutMs);
    const parsed = parseCallToolResult(result);
    if (parsed === null) {
      return yield* new ExternalMcpClientError({
        code: "protocol",
        message: `MCP server returned an invalid tools/call result for '${name}'.`,
      });
    }
    return parsed;
  });

  return { listTools, callTool, close };
});

const connectStdio = Effect.fn("ExternalMcpClient.connectStdio")(function* (
  transport: McpStdioTransport,
  options: ExternalMcpConnectOptions,
): Effect.fn.Return<ExternalMcpConnection, ExternalMcpClientError> {
  const spawner = options.spawner;
  if (spawner === undefined) {
    return yield* new ExternalMcpClientError({
      code: "transport",
      message: "Child process spawning is unavailable in this environment.",
    });
  }
  const initTimeoutMs = options.initTimeoutMs ?? INIT_TIMEOUT_MS;
  const listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;
  const callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;

  const connScope = yield* Scope.make();

  const command = ChildProcess.make(transport.command, [...transport.args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: buildStdioEnv(transport),
    extendEnv: false,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    shell: false,
  });

  const handle = yield* spawner.spawn(command).pipe(
    Effect.provideService(Scope.Scope, connScope),
    Effect.mapError(
      (cause) =>
        new ExternalMcpClientError({
          code: "transport",
          message: `Could not start MCP stdio server '${transport.command}': ${cause.message}`,
        }),
    ),
    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : Scope.close(connScope, Exit.void))),
  );

  let nextId = 1;
  let failed: ExternalMcpClientError | undefined;
  const pending = new Map<JsonRpcId, Deferred.Deferred<unknown, ExternalMcpClientError>>();
  const fatal = yield* Deferred.make<never, ExternalMcpClientError>();
  const input = yield* Queue.unbounded<string, Cause.Done>();

  const failTransport = Effect.fn("ExternalMcpClient.stdio.failTransport")(function* (
    error: ExternalMcpClientError,
  ) {
    failed ??= error;
    yield* Deferred.fail(fatal, failed).pipe(Effect.ignore);
    for (const [id, deferred] of pending) {
      pending.delete(id);
      yield* Deferred.fail(deferred, failed).pipe(Effect.ignore);
    }
  });

  const writeLine = Effect.fn("ExternalMcpClient.stdio.writeLine")(function* (message: unknown) {
    if (failed !== undefined) return yield* failed;
    const encoded = stringifyJson(message);
    if (encoded === null) {
      return yield* new ExternalMcpClientError({
        code: "protocol",
        message: "Could not serialize MCP stdio message as JSON.",
      });
    }
    yield* Queue.offer(input, `${encoded}\n`).pipe(Effect.asVoid);
  });

  yield* Stream.fromQueue(input).pipe(
    Stream.encodeText,
    Stream.run(handle.stdin),
    Effect.catch((cause) =>
      failTransport(
        new ExternalMcpClientError({
          code: "transport",
          message: `MCP stdio stdin failed: ${String(cause)}`,
        }),
      ),
    ),
    Effect.forkIn(connScope),
  );

  yield* Stream.runDrain(handle.stderr).pipe(Effect.ignore, Effect.forkIn(connScope));

  const drained = yield* Deferred.make<void>();
  let buffer = "";
  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.runForEach(
      Effect.fnUntraced(function* (chunk) {
        buffer += chunk;
        let start = 0;
        let index: number;
        while ((index = buffer.indexOf("\n", start)) >= 0) {
          const line = buffer.slice(start, index);
          start = index + 1;
          if (Buffer.byteLength(line, "utf8") > MAX_MESSAGE_BYTES) {
            return yield* new ExternalMcpClientError({
              code: "limit_exceeded",
              message: `MCP stdio message exceeded the ${MAX_MESSAGE_BYTES}-byte size limit.`,
            });
          }
          const trimmed = line.trim();
          if (!trimmed.startsWith("{")) continue;
          const parsed = parseJson(trimmed);
          if (!isRecord(parsed) || typeof parsed.id !== "number") continue;
          const responseDeferred = pending.get(parsed.id);
          if (responseDeferred === undefined) continue;
          pending.delete(parsed.id);
          if (parsed.error !== undefined) {
            yield* Deferred.fail(
              responseDeferred,
              new ExternalMcpClientError({
                code: "protocol",
                message: parseJsonRpcError(parsed.error),
              }),
            ).pipe(Effect.ignore);
          } else {
            yield* Deferred.succeed(responseDeferred, parsed.result).pipe(Effect.ignore);
          }
        }
        buffer = buffer.slice(start);
        if (Buffer.byteLength(buffer, "utf8") > MAX_MESSAGE_BYTES) {
          return yield* new ExternalMcpClientError({
            code: "limit_exceeded",
            message: `MCP stdio message exceeded the ${MAX_MESSAGE_BYTES}-byte size limit.`,
          });
        }
      }),
    ),
    Effect.mapError((cause) =>
      isExternalMcpClientError(cause)
        ? cause
        : new ExternalMcpClientError({
            code: "transport",
            message: `MCP stdio stdout failed: ${String(cause)}`,
          }),
    ),
    Effect.andThen(
      Effect.fail(
        new ExternalMcpClientError({
          code: "transport",
          message: "MCP stdio server closed stdout.",
        }),
      ),
    ),
    Effect.catch((error) => failTransport(error)),
    Effect.ensuring(Deferred.succeed(drained, undefined).pipe(Effect.ignore)),
    Effect.forkIn(connScope),
  );

  yield* handle.exitCode.pipe(
    Effect.map((code) => `MCP stdio server exited (code ${code}).`),
    Effect.orElseSucceed(() => "MCP stdio server exited."),
    Effect.tap(() =>
      Deferred.await(drained).pipe(Effect.timeoutOption(Duration.millis(CLOSE_TIMEOUT_MS))),
    ),
    Effect.flatMap((message) =>
      failTransport(new ExternalMcpClientError({ code: "transport", message })),
    ),
    Effect.forkIn(connScope),
  );

  let closed = false;
  const close = Effect.fn("ExternalMcpClient.stdio.close")(function* () {
    if (closed) return;
    closed = true;
    yield* failTransport(
      new ExternalMcpClientError({ code: "closed", message: "MCP stdio connection closed." }),
    );
    yield* Queue.end(input).pipe(Effect.ignore);
    const exited = yield* handle.exitCode.pipe(
      Effect.timeoutOption(Duration.millis(CLOSE_TIMEOUT_MS)),
      Effect.option,
    );
    if (Option.isNone(exited) || Option.isNone(exited.value)) {
      yield* handle
        .kill({ killSignal: "SIGTERM", forceKillAfter: CLOSE_TIMEOUT_MS })
        .pipe(Effect.ignore);
    }
    yield* Scope.close(connScope, Exit.void).pipe(Effect.ignore);
  });

  const rpc = Effect.fn("ExternalMcpClient.stdio.rpc")(function* (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ) {
    if (failed !== undefined) return yield* failed;
    const id = nextId++;
    const response = yield* Deferred.make<unknown, ExternalMcpClientError>();
    pending.set(id, response);
    const result = yield* writeLine({ jsonrpc: "2.0", id, method, params }).pipe(
      Effect.andThen(Effect.raceFirst(Deferred.await(response), Deferred.await(fatal))),
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.ensuring(Effect.sync(() => pending.delete(id))),
    );
    if (Option.isNone(result)) {
      return yield* new ExternalMcpClientError({
        code: "timeout",
        message: `MCP stdio request '${method}' timed out after ${timeoutMs}ms.`,
      });
    }
    return result.value;
  });

  // Clean up on interruption as well as failure so caller timeouts cannot leak stdio child trees.
  yield* Effect.gen(function* () {
    yield* rpc(
      "initialize",
      {
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "t3-code", version: "1.0.0" },
      },
      initTimeoutMs,
    );
    yield* writeLine({ jsonrpc: "2.0", method: "notifications/initialized" }).pipe(Effect.ignore);
  }).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : close())));

  const listTools = Effect.fn("ExternalMcpClient.stdio.listTools")(function* () {
    const tools: ExternalMcpToolDescriptor[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = yield* rpc(
        "tools/list",
        cursor === undefined ? {} : { cursor },
        listTimeoutMs,
      );
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        return yield* new ExternalMcpClientError({
          code: "protocol",
          message: "MCP server returned an invalid tools/list response.",
        });
      }
      for (const entry of result.tools) {
        const descriptor = parseToolDescriptor(entry);
        if (descriptor === null) continue;
        tools.push(descriptor);
        if (tools.length > MAX_LIST_TOOLS) {
          return yield* new ExternalMcpClientError({
            code: "limit_exceeded",
            message: `MCP server advertised more than ${MAX_LIST_TOOLS} tools.`,
          });
        }
      }
      const nextCursor =
        typeof result.nextCursor === "string" && result.nextCursor.length > 0
          ? result.nextCursor
          : undefined;
      if (nextCursor === undefined) break;
      if (seenCursors.has(nextCursor)) {
        return yield* new ExternalMcpClientError({
          code: "protocol",
          message: "MCP server returned a cyclic tools/list pagination cursor.",
        });
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    return tools;
  });

  const callTool = Effect.fn("ExternalMcpClient.stdio.callTool")(function* (
    name: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const result = yield* rpc("tools/call", { name, arguments: args }, callTimeoutMs);
    const parsed = parseCallToolResult(result);
    if (parsed === null) {
      return yield* new ExternalMcpClientError({
        code: "protocol",
        message: `MCP server returned an invalid tools/call result for '${name}'.`,
      });
    }
    return parsed;
  });

  return { listTools, callTool, close };
});

export const connect = (
  transport: McpServerTransport,
  options: ExternalMcpConnectOptions = {},
): Effect.Effect<ExternalMcpConnection, ExternalMcpClientError> =>
  transport.type === "http" ? connectHttp(transport, options) : connectStdio(transport, options);
