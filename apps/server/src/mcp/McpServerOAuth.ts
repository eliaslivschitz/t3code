import {
  McpServerName,
  McpServerOAuthError,
  type McpHttpTransport,
  type McpServerConfig,
  type McpServerOAuthCompleteInput,
  type McpServerOAuthCompleteResult,
  type McpServerOAuthDisconnectInput,
  type McpServerOAuthStartInput,
  type McpServerOAuthStartResult,
  type McpServerOAuthStatusEntry,
  type McpServerOAuthStatusInput,
  type McpServerOAuthStatusResult,
  type ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { mcpOAuthSecretName } from "../mcpServerSecrets.ts";
import * as ServerSettings from "../serverSettings.ts";
import { configuredIssuerAllowed, tokenEndpointTrusted } from "./McpClientOAuth.ts";
import { isGloballyRoutable } from "./McpWebhookTransport.ts";

const MCP_CLIENT_OAUTH_CALLBACK_ROUTE = "/oauth/mcp-client/callback";

const PENDING_FLOW_TTL_MS = 15 * 60 * 1000;
const REFRESH_SKEW_MS = 5 * 60 * 1000;
const HTTP_TIMEOUT_MS = 15_000;
const REFRESH_TIMEOUT_MS = 5_000;

const PERMANENT_OAUTH_ERRORS = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

export interface McpOAuthTokenChange {
  readonly name: McpServerName;
  readonly projectId: ProjectId | null;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const CALLBACK_PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

interface StoredMcpOAuthRecord {
  readonly url: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly resource?: string;
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: string;
  readonly scope?: string;
  readonly expiresAt?: number;
  readonly needsReauth?: boolean;
  readonly connectedAt: string;
}

interface PendingOAuthFlow {
  readonly name: McpServerName;
  readonly projectId: ProjectId | null;
  readonly url: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  readonly resource?: string;
  readonly scope?: string;
  readonly createdAt: number;
}

interface DiscoveredOAuthMetadata {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  readonly scopesSupported: ReadonlyArray<string>;
  readonly resource?: string;
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderCallbackPage(input: {
  readonly title: string;
  readonly heading: string;
  readonly body: string;
  readonly ok: boolean;
}): string {
  const accent = input.ok ? "#16a34a" : "#dc2626";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)}</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; display: grid; place-items: center; min-height: 100vh; padding: 24px; background: Canvas; color: CanvasText; }
    main { max-width: 440px; width: 100%; border: 1px solid color-mix(in srgb, CanvasText 14%, transparent); border-radius: 14px; padding: 24px; box-sizing: border-box; }
    h1 { margin: 0 0 8px; font-size: 18px; color: ${accent}; }
    p { margin: 0; font-size: 14px; line-height: 1.5; opacity: 0.85; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(input.heading)}</h1>
    <p>${escapeHtml(input.body)}</p>
  </main>
</body>
</html>`;
}

function parseResourceMetadataUrl(wwwAuthenticate: string | null): string | null {
  if (!wwwAuthenticate) return null;
  const match = /resource_metadata="([^"]+)"/i.exec(wwwAuthenticate);
  return match?.[1] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function stringArrayField(record: Record<string, unknown>, key: string): ReadonlyArray<string> {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function parseStoredRecord(bytes: Uint8Array): StoredMcpOAuthRecord | null {
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!isRecord(parsed)) return null;
    const url = stringField(parsed, "url");
    const issuer = stringField(parsed, "issuer");
    const tokenEndpoint = stringField(parsed, "tokenEndpoint");
    const clientId = stringField(parsed, "clientId");
    const accessToken = stringField(parsed, "accessToken");
    const tokenType = stringField(parsed, "tokenType") ?? "Bearer";
    const connectedAt = stringField(parsed, "connectedAt");
    if (!url || !issuer || !tokenEndpoint || !clientId || !accessToken || !connectedAt) {
      return null;
    }
    const clientSecret = stringField(parsed, "clientSecret");
    const resource = stringField(parsed, "resource");
    const refreshToken = stringField(parsed, "refreshToken");
    const scope = stringField(parsed, "scope");
    const expiresAt = typeof parsed.expiresAt === "number" ? parsed.expiresAt : undefined;
    const needsReauth = parsed.needsReauth === true;
    return {
      url,
      issuer,
      tokenEndpoint,
      clientId,
      accessToken,
      tokenType,
      connectedAt,
      ...(clientSecret === undefined ? {} : { clientSecret }),
      ...(resource === undefined ? {} : { resource }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(scope === undefined ? {} : { scope }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(needsReauth ? { needsReauth: true } : {}),
    };
  } catch {
    return null;
  }
}

function isRecordExpired(record: StoredMcpOAuthRecord, nowMs: number): boolean {
  return record.expiresAt !== undefined && record.expiresAt <= nowMs;
}

function toStatusEntry(
  name: McpServerName,
  record: StoredMcpOAuthRecord | null,
  expectedUrl: string,
  nowMs: number,
  transientRefreshFailed = false,
): McpServerOAuthStatusEntry {
  const matches = record !== null && record.url === expectedUrl;
  const expired = matches && isRecordExpired(record, nowMs);
  const expiredUnusable = expired && (record.refreshToken === undefined || transientRefreshFailed);
  const needsReauth = matches && (record.needsReauth === true || expiredUnusable);
  const connected = matches && !needsReauth;
  return {
    name,
    connected,
    ...(needsReauth ? { needsReauth: true } : {}),
    connectedAt: matches ? record.connectedAt : null,
    expiresAt:
      matches && record.expiresAt !== undefined
        ? DateTime.formatIso(DateTime.makeUnsafe(record.expiresAt))
        : null,
    hasRefreshToken: matches && record.refreshToken !== undefined,
    scope: matches ? (record.scope ?? null) : null,
  };
}

function bareHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
  const bare = bareHostname(hostname);
  return (
    bare === "localhost" || bare.endsWith(".localhost") || bare === "::1" || /^127\./.test(bare)
  );
}

/**
 * Literal check only: a DNS name is not resolved here, so it is trusted as public. A private or
 * loopback address passes only as the MCP server's own host, which the owner chose to reach
 * (LAN, Tailscale, this machine).
 */
function isSafeOAuthUrl(rawUrl: string, serverHost: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username !== "" || parsed.password !== "") return false;
    if (isLoopbackHostname(parsed.hostname)) {
      return (
        bareHostname(parsed.hostname) === serverHost &&
        (parsed.protocol === "https:" || parsed.protocol === "http:")
      );
    }
    if (parsed.protocol !== "https:") return false;
    const host = bareHostname(parsed.hostname);
    // URL parsing brackets an IPv6 host and rewrites every IPv4 spelling as dotted decimal.
    const ipLiteral = parsed.hostname.startsWith("[") || /^\d+(\.\d+){3}$/.test(parsed.hostname);
    return !ipLiteral || host === serverHost || isGloballyRoutable(host);
  } catch {
    return false;
  }
}

function normalizeIssuerUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

function isResourceMatch(resource: string, serverUrl: string): boolean {
  try {
    const resourceParsed = new URL(resource);
    const serverParsed = new URL(serverUrl);
    if (resourceParsed.origin !== serverParsed.origin) return false;
    const resourcePath = resourceParsed.pathname.replace(/\/+$/, "");
    const serverPath = serverParsed.pathname.replace(/\/+$/, "");
    if (resourcePath.length === 0) return true;
    return serverPath === resourcePath || serverPath.startsWith(`${resourcePath}/`);
  } catch {
    return false;
  }
}

/** RFC 8252 requires a loopback redirect URI for cleartext http:// OAuth callbacks. */
function formatLoopbackCallbackHost(hostname: string | undefined): string {
  const trimmed =
    hostname
      ?.trim()
      .replace(/^\[|\]$/g, "")
      .toLowerCase() ?? "";
  if (trimmed === "::" || trimmed === "::1") return "[::1]";
  if (/^127\./.test(trimmed)) return trimmed;
  return "127.0.0.1";
}

function hasAuthorizationHeader(transport: McpHttpTransport): boolean {
  return transport.headers.some((header) => header.name.trim().toLowerCase() === "authorization");
}

function authorizationServerMetadataCandidates(issuer: string): ReadonlyArray<string> {
  const parsed = new URL(issuer);
  const pathSuffix = parsed.pathname.replace(/\/+$/, "");
  const candidates = new Set<string>();
  if (pathSuffix.length > 0 && pathSuffix !== "/") {
    candidates.add(`${parsed.origin}/.well-known/oauth-authorization-server${pathSuffix}`);
    candidates.add(`${parsed.origin}${pathSuffix}/.well-known/oauth-authorization-server`);
    candidates.add(`${parsed.origin}${pathSuffix}/.well-known/openid-configuration`);
  }
  candidates.add(`${parsed.origin}/.well-known/oauth-authorization-server`);
  candidates.add(`${parsed.origin}/.well-known/openid-configuration`);
  return [...candidates];
}

function protectedResourceMetadataCandidates(
  serverUrl: string,
  headerUrl: string | null,
  serverHost: string,
): ReadonlyArray<string> {
  const parsed = new URL(serverUrl);
  const pathSuffix = parsed.pathname.replace(/\/+$/, "");
  const candidates = new Set<string>();
  if (headerUrl && isSafeOAuthUrl(headerUrl, serverHost)) {
    try {
      // Restrict server-advertised metadata URLs to the MCP server's own origin (SSRF guard).
      if (new URL(headerUrl).origin === parsed.origin) {
        candidates.add(headerUrl);
      }
    } catch {
      // Ignore malformed header URLs.
    }
  }
  if (pathSuffix.length > 0 && pathSuffix !== "/") {
    candidates.add(`${parsed.origin}/.well-known/oauth-protected-resource${pathSuffix}`);
  }
  candidates.add(`${parsed.origin}/.well-known/oauth-protected-resource`);
  return [...candidates];
}

async function fetchJson(
  fetchImpl: FetchLike,
  url: string,
  init?: RequestInit,
  timeoutMs: number = HTTP_TIMEOUT_MS,
): Promise<{ readonly ok: boolean; readonly status: number; readonly json: unknown }> {
  const response = await fetchImpl(url, {
    ...init,
    // Reject HTTP redirects so validated OAuth URLs cannot bounce to private/loopback targets.
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel();
    return { ok: false, status: response.status, json: null };
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: response.ok, status: response.status, json };
}

async function discoverOAuthMetadata(
  fetchImpl: FetchLike,
  serverUrl: string,
): Promise<DiscoveredOAuthMetadata> {
  const serverHost = bareHostname(new URL(serverUrl).hostname);
  let resourceMetadataHeaderUrl: string | null = null;
  try {
    const probe = await fetchImpl(serverUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "T3 Code", version: "1.0.0" },
        },
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    resourceMetadataHeaderUrl = parseResourceMetadataUrl(probe.headers.get("www-authenticate"));
    void probe.body?.cancel();
  } catch {
    // Fall back to standard well-known locations when the probe fails.
  }

  let issuer: string | undefined;
  let resource: string | undefined;
  let resourceScopes: ReadonlyArray<string> = [];
  let refusedAuthorizationServer = false;

  for (const candidate of protectedResourceMetadataCandidates(
    serverUrl,
    resourceMetadataHeaderUrl,
    serverHost,
  )) {
    try {
      const response = await fetchJson(fetchImpl, candidate, {
        headers: { accept: "application/json" },
      });
      if (!response.ok || !isRecord(response.json)) continue;
      const candidateResource = stringField(response.json, "resource");
      if (candidateResource !== undefined && !isResourceMatch(candidateResource, serverUrl)) {
        continue;
      }
      const advertised = stringArrayField(response.json, "authorization_servers");
      const servers = advertised.filter((candidate) => isSafeOAuthUrl(candidate, serverHost));
      refusedAuthorizationServer ||= servers.length < advertised.length;
      if (servers.length > 0) {
        issuer = servers[0];
        resource = candidateResource;
        resourceScopes = stringArrayField(response.json, "scopes_supported");
        break;
      }
    } catch {
      // Try the next discovery URL.
    }
  }

  const issuerBase = issuer ?? new URL(serverUrl).origin;
  if (!isSafeOAuthUrl(issuerBase, serverHost)) {
    throw new Error("OAuth authorization server must use https:// (or http:// on localhost).");
  }
  const normalizedIssuerBase = normalizeIssuerUrl(issuerBase);
  for (const candidate of authorizationServerMetadataCandidates(issuerBase)) {
    try {
      const response = await fetchJson(fetchImpl, candidate, {
        headers: { accept: "application/json" },
      });
      if (!response.ok || !isRecord(response.json)) continue;
      const authorizationEndpoint = stringField(response.json, "authorization_endpoint");
      const tokenEndpoint = stringField(response.json, "token_endpoint");
      if (
        !authorizationEndpoint ||
        !tokenEndpoint ||
        !isSafeOAuthUrl(authorizationEndpoint, serverHost) ||
        !isSafeOAuthUrl(tokenEndpoint, serverHost)
      ) {
        continue;
      }
      const rawRegistrationEndpoint = stringField(response.json, "registration_endpoint");
      const registrationEndpoint =
        rawRegistrationEndpoint !== undefined && isSafeOAuthUrl(rawRegistrationEndpoint, serverHost)
          ? rawRegistrationEndpoint
          : undefined;
      const advertisedIssuer = stringField(response.json, "issuer");
      if (
        advertisedIssuer !== undefined &&
        normalizedIssuerBase !== null &&
        normalizeIssuerUrl(advertisedIssuer) !== normalizedIssuerBase
      ) {
        continue;
      }
      const resolvedIssuer = advertisedIssuer ?? issuerBase;
      const serverScopes = stringArrayField(response.json, "scopes_supported");
      const scopesSupported = resourceScopes.length > 0 ? resourceScopes : serverScopes;
      return {
        issuer: resolvedIssuer,
        authorizationEndpoint,
        tokenEndpoint,
        ...(registrationEndpoint === undefined ? {} : { registrationEndpoint }),
        scopesSupported,
        ...(resource === undefined ? {} : { resource }),
      };
    } catch {
      // Try the next metadata candidate.
    }
  }

  throw new Error(
    refusedAuthorizationServer
      ? "This MCP server's OAuth authorization server must use https:// on a public address or on the MCP server's own host."
      : "This MCP server did not advertise OAuth metadata. Configure headers or a custom OAuth client instead.",
  );
}

async function registerDynamicClient(
  fetchImpl: FetchLike,
  input: {
    readonly registrationEndpoint: string;
    readonly redirectUri: string;
    readonly scope?: string;
  },
): Promise<{ readonly clientId: string; readonly clientSecret?: string }> {
  const response = await fetchJson(fetchImpl, input.registrationEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      client_name: "T3 Code",
      client_uri: "https://t3.codes",
      redirect_uris: [input.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(input.scope === undefined ? {} : { scope: input.scope }),
    }),
  });
  if (!response.ok || !isRecord(response.json)) {
    const description =
      isRecord(response.json) && typeof response.json.error_description === "string"
        ? response.json.error_description
        : `OAuth client registration failed (HTTP ${response.status}).`;
    throw new Error(description);
  }
  const clientId = stringField(response.json, "client_id");
  if (!clientId) {
    throw new Error("OAuth client registration returned no client_id.");
  }
  const clientSecret = stringField(response.json, "client_secret");
  return {
    clientId,
    ...(clientSecret === undefined ? {} : { clientSecret }),
  };
}

class OAuthTokenExchangeError extends Schema.TaggedError<OAuthTokenExchangeError>()(
  "OAuthTokenExchangeError",
  {
    message: Schema.String,
    oauthError: Schema.optionalKey(Schema.String),
    status: Schema.optionalKey(Schema.Number),
  },
) {
  get isPermanent(): boolean {
    return this.oauthError !== undefined && PERMANENT_OAUTH_ERRORS.has(this.oauthError);
  }
}

const isOAuthTokenExchangeError = Schema.is(OAuthTokenExchangeError);

async function exchangeToken(
  fetchImpl: FetchLike,
  tokenEndpoint: string,
  params: Record<string, string>,
  nowMs: number,
  timeoutMs: number = HTTP_TIMEOUT_MS,
): Promise<{
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: string;
  readonly scope?: string;
  readonly expiresAt?: number;
}> {
  const body = new URLSearchParams(params);
  const response = await fetchJson(
    fetchImpl,
    tokenEndpoint,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
    },
    timeoutMs,
  );
  if (!response.ok || !isRecord(response.json)) {
    const oauthError = isRecord(response.json) ? stringField(response.json, "error") : undefined;
    const description =
      isRecord(response.json) && typeof response.json.error_description === "string"
        ? response.json.error_description
        : (oauthError ?? `Token exchange failed (HTTP ${response.status}).`);
    throw new OAuthTokenExchangeError({
      message: description,
      ...(oauthError === undefined ? {} : { oauthError }),
      status: response.status,
    });
  }
  const accessToken = stringField(response.json, "access_token");
  if (!accessToken) {
    throw new Error("Token response did not include an access_token.");
  }
  const refreshToken = stringField(response.json, "refresh_token");
  const tokenType = stringField(response.json, "token_type") ?? "Bearer";
  const scope = stringField(response.json, "scope");
  const expiresIn =
    typeof response.json.expires_in === "number" && Number.isFinite(response.json.expires_in)
      ? response.json.expires_in
      : undefined;
  const expiresAt = expiresIn !== undefined ? nowMs + expiresIn * 1000 : undefined;
  return {
    accessToken,
    tokenType,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(scope === undefined ? {} : { scope }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

export class McpServerOAuth extends Context.Service<
  McpServerOAuth,
  {
    readonly listStatuses: (
      input: McpServerOAuthStatusInput,
    ) => Effect.Effect<McpServerOAuthStatusResult, McpServerOAuthError>;
    readonly start: (
      input: McpServerOAuthStartInput,
    ) => Effect.Effect<McpServerOAuthStartResult, McpServerOAuthError>;
    readonly complete: (
      input: McpServerOAuthCompleteInput,
    ) => Effect.Effect<McpServerOAuthCompleteResult, McpServerOAuthError>;
    readonly completeFromHttpCallback: (input: {
      readonly state: string;
      readonly code: string;
    }) => Effect.Effect<{ readonly server: McpServerName }, McpServerOAuthError>;
    readonly disconnect: (
      input: McpServerOAuthDisconnectInput,
    ) => Effect.Effect<void, McpServerOAuthError>;
    readonly injectTokens: (
      servers: ReadonlyArray<ResolvedMcpServer>,
      projectId: ProjectId | null,
    ) => Effect.Effect<ReadonlyArray<ResolvedMcpServer>>;
    readonly tokenChanges: Stream.Stream<McpOAuthTokenChange>;
  }
>()("t3/mcp/McpServerOAuth") {}

// Service constructor runs once at layer startup; untraced avoids an orphan root span.
export const makeWithFetch = Effect.fnUntraced(function* (fetchImpl: FetchLike = globalThis.fetch) {
  const serviceScope = yield* Effect.scope;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const random = yield* SecureRandom.SecureRandom;
  const digester = yield* Digest.Digest;

  const resolveCallbackOrigin = (): string => {
    if (
      Option.isSome(httpServer) &&
      NetAddress.isInetAddress(httpServer.value.address) &&
      httpServer.value.address.port > 0
    ) {
      const boundIp = NetAddress.formatIp(httpServer.value.address.address);
      return `http://${formatLoopbackCallbackHost(boundIp)}:${httpServer.value.address.port}`;
    }
    return `http://${formatLoopbackCallbackHost(serverConfig.host)}:${serverConfig.port}`;
  };

  const tokenChangesPubSub = yield* PubSub.unbounded<McpOAuthTokenChange>();
  const publishTokenChange = (name: McpServerName, projectId: ProjectId | null) =>
    PubSub.publish(tokenChangesPubSub, { name, projectId }).pipe(Effect.asVoid);

  const pendingFlows = new Map<string, PendingOAuthFlow>();
  const completingStates = new Set<string>();
  const inflightRefreshes = new Map<string, Deferred.Deferred<StoredMcpOAuthRecord | null>>();
  const transientRefreshFailed = new Set<string>();
  const expiryRecycleFibers = new Map<string, Fiber.Fiber<void, never>>();

  const refreshFailureMarker = (key: string, connectedAt: string) => `${key}:${connectedAt}`;

  const clearTransientRefreshFailuresForKey = (key: string) => {
    const prefix = `${key}:`;
    for (const entry of transientRefreshFailed) {
      if (entry.startsWith(prefix)) transientRefreshFailed.delete(entry);
    }
  };

  const cancelExpiryRecycle = (key: string) =>
    Effect.suspend(() => {
      const existing = expiryRecycleFibers.get(key);
      if (existing === undefined) return Effect.void;
      expiryRecycleFibers.delete(key);
      return Fiber.interrupt(existing).pipe(Effect.ignore);
    });

  const scheduleExpiryRecycle = Effect.fnUntraced(function* (
    name: McpServerName,
    projectId: ProjectId | null,
    connectedAt: string,
    expiresAt: number,
  ) {
    const key = mcpOAuthSecretName(name, projectId);
    yield* cancelExpiryRecycle(key);
    const nowMs = yield* Clock.currentTimeMillis;
    const delayMs = expiresAt - REFRESH_SKEW_MS - nowMs;
    if (delayMs <= 0) return;
    const fiber = yield* Effect.sleep(Duration.millis(delayMs)).pipe(
      Effect.andThen(readRecord(name, projectId)),
      Effect.flatMap((latest) =>
        latest !== null && latest.connectedAt === connectedAt
          ? publishTokenChange(name, projectId)
          : Effect.void,
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (expiryRecycleFibers.get(key) === fiber) expiryRecycleFibers.delete(key);
        }),
      ),
      Effect.forkIn(serviceScope),
    );
    expiryRecycleFibers.set(key, fiber);
  });

  const fail = (server: string, detail: string) => new McpServerOAuthError({ server, detail });

  const pruneExpiredFlows = (nowMs: number) => {
    const cutoff = nowMs - PENDING_FLOW_TTL_MS;
    for (const [state, flow] of pendingFlows) {
      if (flow.createdAt < cutoff) pendingFlows.delete(state);
    }
  };

  const readRecord = (name: string, projectId: ProjectId | null) =>
    secretStore.get(mcpOAuthSecretName(name, projectId)).pipe(
      Effect.map((opt) => (Option.isSome(opt) ? parseStoredRecord(opt.value) : null)),
      Effect.orElseSucceed(() => null),
    );

  const writeRecord = (name: string, projectId: ProjectId | null, record: StoredMcpOAuthRecord) =>
    secretStore
      .set(mcpOAuthSecretName(name, projectId), textEncoder.encode(JSON.stringify(record)))
      .pipe(Effect.mapError(() => fail(name, `Couldn't save OAuth credentials for ${name}.`)));

  const resolveHttpServer = Effect.fn("McpServerOAuth.resolveHttpServer")(function* (
    name: McpServerName,
    projectId: ProjectId | null,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() => fail(name, `Couldn't read settings for ${name}.`)),
    );
    const override =
      projectId === null
        ? undefined
        : settings.projectSettingsOverrides[projectId]?.mcpServers?.[name];
    const inherited = Object.hasOwn(settings.mcpServers, name)
      ? settings.mcpServers[name]
      : undefined;
    const transport = override?.transport ?? inherited?.transport;
    if (transport === undefined) {
      return yield* fail(name, `MCP server "${name}" is not configured.`);
    }
    if (transport.type !== "http") {
      return yield* fail(name, `MCP server "${name}" uses stdio and does not support OAuth.`);
    }
    const ownerProjectId = override?.transport !== undefined ? projectId : null;
    return { transport, ownerProjectId };
  });

  const resolveOwnerProjectId = Effect.fn("McpServerOAuth.resolveOwnerProjectId")(function* (
    name: McpServerName,
    projectId: ProjectId | null,
  ) {
    if (projectId === null) return null;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() => fail(name, `Couldn't read settings for ${name}.`)),
    );
    const projectOwnsTransport =
      settings.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport !== undefined;
    return projectOwnsTransport ? projectId : null;
  });

  const listStatuses = Effect.fn("McpServerOAuth.listStatuses")(function* (
    input: McpServerOAuthStatusInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() => fail("mcp", "Couldn't read server settings.")),
    );
    const projectId = input.projectId ?? null;
    const envServers = settings.mcpServers;
    const projectOverrides =
      projectId === null ? {} : (settings.projectSettingsOverrides[projectId]?.mcpServers ?? {});
    const names = new Set<McpServerName>([
      ...(Object.keys(envServers) as McpServerName[]),
      ...(Object.keys(projectOverrides) as McpServerName[]),
    ]);

    const entries: McpServerOAuthStatusEntry[] = [];
    for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
      const override = Object.hasOwn(projectOverrides, name) ? projectOverrides[name] : undefined;
      const inherited: McpServerConfig | undefined = Object.hasOwn(envServers, name)
        ? envServers[name]
        : undefined;
      const transport = override?.transport ?? inherited?.transport;
      if (transport === undefined || transport.type !== "http") continue;
      const ownerProjectId = override?.transport !== undefined ? projectId : null;
      const record = yield* readRecord(name, ownerProjectId);
      const key = mcpOAuthSecretName(name, ownerProjectId);
      const failedRefresh =
        record !== null &&
        transientRefreshFailed.has(refreshFailureMarker(key, record.connectedAt));
      entries.push(toStatusEntry(name, record, transport.url, nowMs, failedRefresh));
    }
    return { servers: entries };
  });

  const start = Effect.fn("McpServerOAuth.start")(function* (input: McpServerOAuthStartInput) {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpiredFlows(nowMs);
    const { transport, ownerProjectId } = yield* resolveHttpServer(
      input.name,
      input.projectId ?? null,
    );
    const metadata = yield* Effect.tryPromise({
      try: () => discoverOAuthMetadata(fetchImpl, transport.url),
      catch: (error) =>
        fail(
          input.name,
          error instanceof Error
            ? error.message
            : `Couldn't discover OAuth settings for ${input.name}.`,
        ),
    });

    const redirectUri = `${resolveCallbackOrigin()}${MCP_CLIENT_OAUTH_CALLBACK_ROUTE}`;
    const requestedScope =
      metadata.scopesSupported.length > 0 ? metadata.scopesSupported.join(" ") : undefined;

    let clientId: string;
    let clientSecret: string | undefined;

    if (transport.oauth !== undefined) {
      if (!configuredIssuerAllowed({ transport }, metadata.issuer)) {
        return yield* fail(
          input.name,
          `${input.name} wants to sign in at ${new URL(metadata.issuer).host}. If that is right, set it as the issuer in the server's OAuth settings.`,
        );
      }
      const tokenEndpoint = new URL(metadata.tokenEndpoint);
      if (!tokenEndpointTrusted({ transport }, metadata.issuer, tokenEndpoint.href)) {
        return yield* fail(
          input.name,
          `${input.name} wants the client secret sent to ${tokenEndpoint.host}. If that is right, set it as the token endpoint in the server's OAuth settings.`,
        );
      }
      clientId = transport.oauth.clientId;
      clientSecret =
        transport.oauth.clientSecret && transport.oauth.clientSecret.value.length > 0
          ? transport.oauth.clientSecret.value
          : undefined;
    } else {
      const registrationEndpoint = metadata.registrationEndpoint;
      if (!registrationEndpoint) {
        return yield* fail(
          input.name,
          `${input.name} does not support dynamic OAuth registration. Add a custom OAuth client ID in server settings.`,
        );
      }
      const registered = yield* Effect.tryPromise({
        try: () =>
          registerDynamicClient(fetchImpl, {
            registrationEndpoint,
            redirectUri,
            ...(requestedScope === undefined ? {} : { scope: requestedScope }),
          }),
        catch: (error) =>
          fail(
            input.name,
            error instanceof Error
              ? error.message
              : `Couldn't register T3 Code as an OAuth client with ${input.name}.`,
          ),
      });
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
    }

    const codeVerifierBytes = yield* random
      .randomBytes(32)
      .pipe(Effect.mapError(() => fail(input.name, "Couldn't generate OAuth PKCE verifier.")));
    const codeVerifier = toBase64Url(codeVerifierBytes);
    const codeChallengeBytes = yield* digester
      .digest(Digest.sha256, textEncoder.encode(codeVerifier))
      .pipe(Effect.mapError(() => fail(input.name, "Couldn't hash OAuth PKCE challenge.")));
    const codeChallenge = toBase64Url(codeChallengeBytes);
    const stateBytes = yield* random
      .randomBytes(24)
      .pipe(Effect.mapError(() => fail(input.name, "Couldn't generate OAuth state token.")));
    const state = toBase64Url(stateBytes);

    pendingFlows.set(state, {
      name: input.name,
      projectId: ownerProjectId,
      url: transport.url,
      issuer: metadata.issuer,
      tokenEndpoint: metadata.tokenEndpoint,
      clientId,
      ...(clientSecret === undefined ? {} : { clientSecret }),
      redirectUri,
      codeVerifier,
      ...(metadata.resource === undefined ? {} : { resource: metadata.resource }),
      ...(requestedScope === undefined ? {} : { scope: requestedScope }),
      createdAt: nowMs,
    });

    const authUrl = new URL(metadata.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    if (requestedScope !== undefined) authUrl.searchParams.set("scope", requestedScope);
    if (metadata.resource !== undefined) authUrl.searchParams.set("resource", metadata.resource);

    return {
      authorizationUrl: authUrl.toString(),
      redirectUri,
      state,
    };
  });

  const finalizeFlow = Effect.fn("McpServerOAuth.finalizeFlow")(function* (
    state: string,
    flow: PendingOAuthFlow,
    code: string,
  ) {
    if (completingStates.has(state)) {
      return yield* fail(flow.name, "Sign-in is already finishing for this attempt.");
    }
    completingStates.add(state);
    return yield* Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const now = yield* DateTime.now;
      let permanentError = false;
      const tokens = yield* Effect.tryPromise({
        try: () =>
          exchangeToken(
            fetchImpl,
            flow.tokenEndpoint,
            {
              grant_type: "authorization_code",
              code,
              redirect_uri: flow.redirectUri,
              client_id: flow.clientId,
              code_verifier: flow.codeVerifier,
              ...(flow.clientSecret === undefined ? {} : { client_secret: flow.clientSecret }),
              ...(flow.resource === undefined ? {} : { resource: flow.resource }),
            },
            nowMs,
          ),
        catch: (error) => {
          if (isOAuthTokenExchangeError(error) && error.isPermanent) {
            permanentError = true;
          }
          return fail(
            flow.name,
            error instanceof Error
              ? error.message
              : `Couldn't complete OAuth sign-in for ${flow.name}.`,
          );
        },
      }).pipe(
        Effect.tapError(() =>
          permanentError ? Effect.sync(() => pendingFlows.delete(state)) : Effect.void,
        ),
      );

      const record: StoredMcpOAuthRecord = {
        url: flow.url,
        issuer: flow.issuer,
        tokenEndpoint: flow.tokenEndpoint,
        clientId: flow.clientId,
        ...(flow.clientSecret === undefined ? {} : { clientSecret: flow.clientSecret }),
        ...(flow.resource === undefined ? {} : { resource: flow.resource }),
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
        tokenType: tokens.tokenType,
        ...(tokens.scope === undefined
          ? flow.scope === undefined
            ? {}
            : { scope: flow.scope }
          : { scope: tokens.scope }),
        ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
        connectedAt: DateTime.formatIso(now),
      };
      yield* writeRecord(flow.name, flow.projectId, record);
      const key = mcpOAuthSecretName(flow.name, flow.projectId);
      clearTransientRefreshFailuresForKey(key);
      if (record.expiresAt !== undefined) {
        yield* scheduleExpiryRecycle(
          flow.name,
          flow.projectId,
          record.connectedAt,
          record.expiresAt,
        );
      } else {
        yield* cancelExpiryRecycle(key);
      }
      pendingFlows.delete(state);
      yield* publishTokenChange(flow.name, flow.projectId);
      return record;
    }).pipe(Effect.ensuring(Effect.sync(() => completingStates.delete(state))));
  });

  const completeFromHttpCallback = Effect.fn("McpServerOAuth.completeFromHttpCallback")(
    function* (input: { readonly state: string; readonly code: string }) {
      const nowMs = yield* Clock.currentTimeMillis;
      pruneExpiredFlows(nowMs);
      const flow = pendingFlows.get(input.state);
      if (flow === undefined) {
        return yield* fail("mcp", "This sign-in attempt has expired or was already completed.");
      }
      yield* finalizeFlow(input.state, flow, input.code);
      return { server: flow.name };
    },
  );

  const complete = Effect.fn("McpServerOAuth.complete")(function* (
    input: McpServerOAuthCompleteInput,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpiredFlows(nowMs);
    const trimmedCallback = input.callbackUrl.trim();
    const normalizedCallback = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmedCallback)
      ? trimmedCallback
      : `http://${trimmedCallback}`;
    const parsed = yield* Effect.try({
      try: () => new URL(normalizedCallback),
      catch: () => fail(input.name, "Paste the full callback URL from your browser."),
    });
    const oauthError = parsed.searchParams.get("error");
    if (oauthError) {
      const description = parsed.searchParams.get("error_description") ?? oauthError;
      return yield* fail(input.name, description);
    }
    const code = parsed.searchParams.get("code")?.trim() ?? "";
    const state = parsed.searchParams.get("state")?.trim() ?? "";
    if (!code || !state) {
      return yield* fail(input.name, "Callback URL is missing the authorization code or state.");
    }
    const expectedOwner = yield* resolveOwnerProjectId(input.name, input.projectId ?? null);
    const flow = pendingFlows.get(state);
    if (flow === undefined || flow.name !== input.name || flow.projectId !== expectedOwner) {
      return yield* fail(
        input.name,
        "This sign-in attempt has expired or does not match the selected server.",
      );
    }
    const record = yield* finalizeFlow(state, flow, code);
    const completedAtMs = yield* Clock.currentTimeMillis;
    return { status: toStatusEntry(flow.name, record, flow.url, completedAtMs) };
  });

  const disconnect = Effect.fn("McpServerOAuth.disconnect")(function* (
    input: McpServerOAuthDisconnectInput,
  ) {
    const ownerProjectId = yield* resolveOwnerProjectId(input.name, input.projectId ?? null);
    const key = mcpOAuthSecretName(input.name, ownerProjectId);
    yield* cancelExpiryRecycle(key);
    clearTransientRefreshFailuresForKey(key);
    for (const [state, flow] of pendingFlows) {
      if (flow.name === input.name && flow.projectId === ownerProjectId) {
        pendingFlows.delete(state);
      }
    }
    yield* secretStore
      .remove(key)
      .pipe(Effect.mapError(() => fail(input.name, `Couldn't disconnect ${input.name}.`)));
    yield* publishTokenChange(input.name, ownerProjectId);
  });

  const ensureFreshRecord = Effect.fn("McpServerOAuth.ensureFreshRecord")(function* (
    name: McpServerName,
    projectId: ProjectId | null,
    record: StoredMcpOAuthRecord,
  ): Effect.fn.Return<StoredMcpOAuthRecord | null> {
    if (record.needsReauth === true) return null;
    const nowMs = yield* Clock.currentTimeMillis;
    if (isRecordExpired(record, nowMs) && record.refreshToken === undefined) {
      return null;
    }
    const needsRefresh =
      record.expiresAt !== undefined &&
      record.expiresAt - nowMs <= REFRESH_SKEW_MS &&
      record.refreshToken !== undefined;
    if (!needsRefresh || record.refreshToken === undefined) return record;

    const key = mcpOAuthSecretName(name, projectId);
    const existingDeferred = inflightRefreshes.get(key);
    if (existingDeferred !== undefined) {
      return yield* Deferred.await(existingDeferred);
    }

    const deferred = yield* Deferred.make<StoredMcpOAuthRecord | null>();
    inflightRefreshes.set(key, deferred);
    const currentRefreshToken = record.refreshToken;
    const { expiresAt: _prevExpiresAt, needsReauth: _prevNeedsReauth, ...baseRecord } = record;

    // Run exchange + persistence in an uninterruptible service-scoped fiber so caller interruption
    // cannot drop a rotated refresh token and joiners always observe the same persisted outcome.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const outcome = yield* Effect.tryPromise({
          try: () =>
            exchangeToken(
              fetchImpl,
              record.tokenEndpoint,
              {
                grant_type: "refresh_token",
                refresh_token: currentRefreshToken,
                client_id: record.clientId,
                ...(record.clientSecret === undefined
                  ? {}
                  : { client_secret: record.clientSecret }),
                ...(record.resource === undefined ? {} : { resource: record.resource }),
              },
              nowMs,
              REFRESH_TIMEOUT_MS,
            ),
          catch: (error) => ({
            permanentFailure: isOAuthTokenExchangeError(error) && error.isPermanent,
          }),
        }).pipe(
          Effect.map((tokens) => ({ ok: true as const, tokens })),
          Effect.catch((failure) => Effect.succeed({ ok: false as const, ...failure })),
        );

        const latest = yield* readRecord(name, projectId);
        const stillMatches =
          latest !== null && latest.connectedAt === record.connectedAt && latest.url === record.url;

        if (!outcome.ok) {
          if (outcome.permanentFailure && stillMatches) {
            yield* cancelExpiryRecycle(key);
            yield* writeRecord(name, projectId, { ...latest, needsReauth: true }).pipe(
              Effect.ignore,
            );
            yield* publishTokenChange(name, projectId);
          } else if (stillMatches && isRecordExpired(record, nowMs)) {
            transientRefreshFailed.add(refreshFailureMarker(key, record.connectedAt));
          }
          return !stillMatches || outcome.permanentFailure || isRecordExpired(record, nowMs)
            ? null
            : record;
        }

        if (!stillMatches) return null;

        const nextRefreshToken = outcome.tokens.refreshToken ?? currentRefreshToken;
        const cleanRecord: StoredMcpOAuthRecord = {
          ...baseRecord,
          accessToken: outcome.tokens.accessToken,
          tokenType: outcome.tokens.tokenType,
          refreshToken: nextRefreshToken,
          ...(outcome.tokens.scope === undefined ? {} : { scope: outcome.tokens.scope }),
          ...(outcome.tokens.expiresAt === undefined
            ? {}
            : { expiresAt: outcome.tokens.expiresAt }),
        };
        yield* writeRecord(name, projectId, cleanRecord).pipe(Effect.ignore);
        clearTransientRefreshFailuresForKey(key);
        if (cleanRecord.expiresAt !== undefined) {
          yield* scheduleExpiryRecycle(
            name,
            projectId,
            cleanRecord.connectedAt,
            cleanRecord.expiresAt,
          );
        } else {
          yield* cancelExpiryRecycle(key);
        }
        yield* publishTokenChange(name, projectId);
        return cleanRecord;
      }),
    ).pipe(
      Effect.flatMap((result) => Deferred.succeed(deferred, result)),
      Effect.ensuring(
        Effect.sync(() => {
          if (inflightRefreshes.get(key) === deferred) inflightRefreshes.delete(key);
        }).pipe(Effect.andThen(Deferred.succeed(deferred, null).pipe(Effect.ignore))),
      ),
      Effect.forkIn(serviceScope),
    );

    return yield* Deferred.await(deferred);
  });

  const injectTokens = Effect.fn("McpServerOAuth.injectTokens")(function* (
    servers: ReadonlyArray<ResolvedMcpServer>,
    projectId: ProjectId | null,
  ) {
    const settings =
      projectId === null
        ? null
        : yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    // Fail closed when project settings cannot be read so env tokens aren't injected into a project override.
    if (projectId !== null && settings === undefined) return servers;
    const resolved: ResolvedMcpServer[] = [];
    for (const server of servers) {
      if (server.transport.type !== "http" || hasAuthorizationHeader(server.transport)) {
        resolved.push(server);
        continue;
      }
      const projectOwnsTransport =
        projectId !== null &&
        settings?.projectSettingsOverrides[projectId]?.mcpServers?.[server.name]?.transport !==
          undefined;
      const ownerProjectId = projectOwnsTransport ? projectId : null;
      const record = yield* readRecord(server.name, ownerProjectId);
      if (record === null || record.url !== server.transport.url) {
        resolved.push(server);
        continue;
      }
      const fresh = yield* ensureFreshRecord(server.name, ownerProjectId, record);
      if (fresh === null) {
        resolved.push(server);
        continue;
      }
      if (fresh.expiresAt !== undefined) {
        yield* scheduleExpiryRecycle(
          server.name,
          ownerProjectId,
          fresh.connectedAt,
          fresh.expiresAt,
        );
      }
      const { oauth: _omitOAuth, ...transportWithoutOAuth } = server.transport;
      resolved.push({
        name: server.name,
        transport: {
          ...transportWithoutOAuth,
          headers: [
            ...transportWithoutOAuth.headers,
            {
              name: "Authorization",
              value: `Bearer ${fresh.accessToken}`,
              sensitive: true,
            },
          ],
        },
      });
    }
    return resolved;
  });

  return McpServerOAuth.of({
    listStatuses,
    start,
    complete,
    completeFromHttpCallback,
    disconnect,
    injectTokens,
    tokenChanges: Stream.fromPubSub(tokenChangesPubSub),
  });
});

export const layer = Layer.effect(McpServerOAuth, makeWithFetch());

export const httpLayer = HttpRouter.add(
  "GET",
  MCP_CLIENT_OAUTH_CALLBACK_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
    const oauthError = params.get("error");
    if (oauthError) {
      const description = params.get("error_description") ?? oauthError;
      return HttpServerResponse.text(
        renderCallbackPage({
          title: "T3 Code: Connection failed",
          heading: "Connection cancelled or failed",
          body: description,
          ok: false,
        }),
        { status: 400, headers: CALLBACK_PAGE_HEADERS },
      );
    }
    const code = params.get("code")?.trim() ?? "";
    const state = params.get("state")?.trim() ?? "";
    if (!code || !state) {
      return HttpServerResponse.text(
        renderCallbackPage({
          title: "T3 Code: Invalid callback",
          heading: "Missing OAuth parameters",
          body: "The callback URL is missing a code or state parameter. Try connecting again from T3 Code Settings.",
          ok: false,
        }),
        { status: 400, headers: CALLBACK_PAGE_HEADERS },
      );
    }
    const service = yield* McpServerOAuth;
    return yield* service.completeFromHttpCallback({ state, code }).pipe(
      Effect.map(({ server }) =>
        HttpServerResponse.text(
          renderCallbackPage({
            title: `T3 Code: Connected to ${server}`,
            heading: `Connected to ${server}`,
            body: "T3 Code saved the connection for all providers. You can close this tab and return to T3 Code.",
            ok: true,
          }),
          { status: 200, headers: CALLBACK_PAGE_HEADERS },
        ),
      ),
      Effect.catch((error) =>
        Effect.succeed(
          HttpServerResponse.text(
            renderCallbackPage({
              title: "T3 Code: Connection failed",
              heading: "Could not complete sign-in",
              body: error.detail,
              ok: false,
            }),
            { status: 400, headers: CALLBACK_PAGE_HEADERS },
          ),
        ),
      ),
    );
  }),
);
