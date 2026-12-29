import { McpServerName, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettingsError,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts/settings";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { mcpOAuthSecretName, planMcpServerSecrets } from "../mcpServerSecrets.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpServerOAuth from "./McpServerOAuth.ts";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeTestLayer(input: {
  readonly settings: ServerSettingsValue;
  readonly fetchImpl: (url: string | URL, init?: RequestInit) => Promise<Response>;
  readonly httpServerAddress?: NetAddress.InetAddress;
  readonly failGetSettings?: boolean;
}) {
  const configLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-mcp-server-oauth-",
  }).pipe(Layer.provide(NodeServices.layer));
  const secretsLayer = ServerSecretStore.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );
  const settingsError = new ServerSettingsError({
    settingsPath: "test-settings.json",
    operation: "read-file",
    cause: "settings unavailable",
  });
  const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
    getSettings: input.failGetSettings
      ? Effect.fail(settingsError)
      : Effect.succeed(input.settings),
    getMaterializedSettings: input.failGetSettings
      ? Effect.fail(settingsError)
      : Effect.succeed(input.settings),
  } as unknown as ServerSettings.ServerSettingsService["Service"]);
  const httpServerLayers =
    input.httpServerAddress === undefined
      ? []
      : [
          Layer.succeed(
            HttpServer.HttpServer,
            HttpServer.HttpServer.of({
              address: input.httpServerAddress,
              serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
            }),
          ),
        ];
  const oauthLayer = Layer.effect(
    McpServerOAuth.McpServerOAuth,
    McpServerOAuth.makeWithFetch(input.fetchImpl),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        configLayer,
        secretsLayer,
        settingsLayer,
        NodeServices.layer,
        NodeCrypto.layer,
        ...httpServerLayers,
      ),
    ),
  );
  return Layer.mergeAll(oauthLayer, secretsLayer);
}

describe("McpServerOAuth", () => {
  it.effect(
    "discovers OAuth, registers T3 Code via DCR, completes sign-in, injects Bearer token, refreshes, and disconnects",
    () => {
      const registeredPayloads: unknown[] = [];
      const tokenRequests: URLSearchParams[] = [];
      let tokenCallCount = 0;

      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = String(urlInput);
        if (url === "https://mcp.lovable.dev/" && init?.method === "POST") {
          return new Response("unauthorized", {
            status: 401,
            headers: {
              "www-authenticate":
                'Bearer realm="mcp", resource_metadata="https://mcp.lovable.dev/.well-known/oauth-protected-resource"',
            },
          });
        }
        if (url === "https://mcp.lovable.dev/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: "https://mcp.lovable.dev",
            authorization_servers: ["https://lovable.dev/oauth"],
            scopes_supported: ["offline", "projects:read"],
          });
        }
        if (url === "https://lovable.dev/.well-known/oauth-authorization-server/oauth") {
          return jsonResponse({
            issuer: "https://lovable.dev/oauth",
            authorization_endpoint: "https://lovable.dev/oauth/authorize",
            token_endpoint: "https://lovable.dev/oauth/token",
            registration_endpoint: "https://lovable.dev/oauth/register",
          });
        }
        if (url === "https://lovable.dev/oauth/register") {
          registeredPayloads.push(JSON.parse(String(init?.body ?? "{}")));
          return jsonResponse({ client_id: "t3-dcr-client-id" }, 201);
        }
        if (url === "https://lovable.dev/oauth/token") {
          tokenCallCount += 1;
          const params = new URLSearchParams(String(init?.body ?? ""));
          tokenRequests.push(params);
          if (params.get("grant_type") === "authorization_code") {
            return jsonResponse({
              access_token: "access-token-1",
              refresh_token: "refresh-token-1",
              token_type: "Bearer",
              expires_in: 60, // within refresh skew so injectTokens refreshes immediately
              scope: "offline projects:read",
            });
          }
          if (params.get("grant_type") === "refresh_token") {
            return jsonResponse({
              access_token: "access-token-refreshed",
              refresh_token: "refresh-token-2",
              token_type: "Bearer",
              expires_in: 3600,
            });
          }
        }
        return new Response("not found", { status: 404 });
      };

      const lovable = McpServerName.make("lovable");
      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [lovable]: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.lovable.dev/",
              headers: [],
            },
          },
        },
      };

      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;

        const initialStatus = yield* service.listStatuses({});
        expect(initialStatus.servers).toEqual([
          {
            name: lovable,
            connected: false,
            connectedAt: null,
            expiresAt: null,
            hasRefreshToken: false,
            scope: null,
          },
        ]);

        const started = yield* service.start({ name: lovable });
        expect(registeredPayloads).toHaveLength(1);
        expect(registeredPayloads[0]).toMatchObject({
          client_name: "T3 Code",
          token_endpoint_auth_method: "none",
        });
        const authUrl = new URL(started.authorizationUrl);
        expect(authUrl.origin + authUrl.pathname).toBe("https://lovable.dev/oauth/authorize");
        expect(authUrl.searchParams.get("client_id")).toBe("t3-dcr-client-id");
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
        expect(authUrl.searchParams.get("scope")).toBe("offline projects:read");

        const completed = yield* service.completeFromHttpCallback({
          state: started.state,
          code: "auth-code-123",
        });
        expect(completed.server).toBe(lovable);
        expect(tokenRequests[0]?.get("grant_type")).toBe("authorization_code");

        const connectedStatus = yield* service.listStatuses({});
        expect(connectedStatus.servers[0]?.connected).toBe(true);
        expect(connectedStatus.servers[0]?.hasRefreshToken).toBe(true);

        const servers: ReadonlyArray<ResolvedMcpServer> = [
          {
            name: lovable,
            transport: {
              type: "http",
              url: "https://mcp.lovable.dev/",
              headers: [],
              oauth: { clientId: "ignored-once-t3-token-injected" },
            },
          },
        ];
        const injected = yield* service.injectTokens(servers, null);
        expect(tokenCallCount).toBe(2);
        expect(tokenRequests[1]?.get("grant_type")).toBe("refresh_token");
        expect(tokenRequests[1]?.get("resource")).toBe("https://mcp.lovable.dev");
        expect(injected[0]?.transport).toEqual({
          type: "http",
          url: "https://mcp.lovable.dev/",
          headers: [
            { name: "Authorization", value: "Bearer access-token-refreshed", sensitive: true },
          ],
        });

        yield* service.disconnect({ name: lovable });
        const afterDisconnect = yield* service.listStatuses({});
        expect(afterDisconnect.servers[0]?.connected).toBe(false);
      }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
    },
  );

  it.effect(
    "isolates project-owned OAuth credentials from environment credentials on disconnect and inject, and emits tokenChanges",
    () => {
      const lovable = McpServerName.make("lovable");
      const projectId = ProjectId.make("proj-1");
      let tokenSeq = 0;

      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = String(urlInput);
        if (url === "https://mcp.lovable.dev/" && init?.method === "POST") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url === "https://mcp.lovable.dev/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: "https://mcp.lovable.dev",
            authorization_servers: ["https://lovable.dev/oauth"],
          });
        }
        if (url === "https://lovable.dev/.well-known/oauth-authorization-server/oauth") {
          return jsonResponse({
            issuer: "https://lovable.dev/oauth",
            authorization_endpoint: "https://lovable.dev/oauth/authorize",
            token_endpoint: "https://lovable.dev/oauth/token",
            registration_endpoint: "https://lovable.dev/oauth/register",
          });
        }
        if (url === "https://lovable.dev/oauth/register") {
          return jsonResponse({ client_id: "t3-dcr-client-id" }, 201);
        }
        if (url === "https://lovable.dev/oauth/token") {
          tokenSeq += 1;
          return jsonResponse({
            access_token: `token-${tokenSeq}`,
            token_type: "Bearer",
            expires_in: 3600,
          });
        }
        return new Response("not found", { status: 404 });
      };

      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [lovable]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        },
        projectSettingsOverrides: {
          [projectId]: {
            mcpServers: {
              [lovable]: {
                enabled: true,
                transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
              },
            },
          },
        },
      };

      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;
        const changesFiber = yield* service.tokenChanges.pipe(
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        const envStart = yield* service.start({ name: lovable });
        yield* service.completeFromHttpCallback({ state: envStart.state, code: "env-code" });

        // Project overrides transport, so it must NOT report connected or inject the env token.
        const projectBeforeConnect = yield* service.listStatuses({ projectId });
        expect(projectBeforeConnect.servers[0]?.connected).toBe(false);
        const serverInput: ReadonlyArray<ResolvedMcpServer> = [
          {
            name: lovable,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        ];
        const injectedBeforeProjectConnect = yield* service.injectTokens(serverInput, projectId);
        expect(injectedBeforeProjectConnect[0]?.transport).toEqual(serverInput[0]?.transport);

        // Connect project-scoped server, then disconnect only project-scoped server.
        const projStart = yield* service.start({ name: lovable, projectId });
        yield* service.completeFromHttpCallback({ state: projStart.state, code: "proj-code" });
        yield* service.disconnect({ name: lovable, projectId });

        const projectAfterDisconnect = yield* service.listStatuses({ projectId });
        const envAfterProjectDisconnect = yield* service.listStatuses({});
        expect(projectAfterDisconnect.servers[0]?.connected).toBe(false);
        expect(envAfterProjectDisconnect.servers[0]?.connected).toBe(true);

        const changes = [...(yield* Fiber.join(changesFiber))];
        expect(changes).toEqual([
          { name: lovable, projectId: null },
          { name: lovable, projectId },
          { name: lovable, projectId },
        ]);
      }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
    },
  );

  it.effect(
    "preserves pending flow on transient token error and marks invalid_grant refresh as needsReauth",
    () => {
      const lovable = McpServerName.make("lovable");
      let authCodeCalls = 0;

      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = String(urlInput);
        if (url === "https://mcp.lovable.dev/" && init?.method === "POST") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url === "https://mcp.lovable.dev/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: "https://mcp.lovable.dev",
            authorization_servers: ["https://lovable.dev/oauth"],
          });
        }
        if (url === "https://lovable.dev/.well-known/oauth-authorization-server/oauth") {
          return jsonResponse({
            issuer: "https://lovable.dev/oauth",
            authorization_endpoint: "https://lovable.dev/oauth/authorize",
            token_endpoint: "https://lovable.dev/oauth/token",
            registration_endpoint: "https://lovable.dev/oauth/register",
          });
        }
        if (url === "https://lovable.dev/oauth/register") {
          return jsonResponse({ client_id: "t3-dcr-client-id" }, 201);
        }
        if (url === "https://lovable.dev/oauth/token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          if (params.get("grant_type") === "authorization_code") {
            authCodeCalls += 1;
            if (authCodeCalls === 1) {
              return new Response("upstream unavailable", { status: 503 });
            }
            return jsonResponse({
              access_token: "short-lived",
              refresh_token: "revoked-refresh",
              token_type: "Bearer",
              expires_in: 60,
            });
          }
          if (params.get("grant_type") === "refresh_token") {
            return jsonResponse(
              { error: "invalid_grant", error_description: "Token revoked" },
              400,
            );
          }
        }
        return new Response("not found", { status: 404 });
      };

      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [lovable]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        },
      };

      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;
        const started = yield* service.start({ name: lovable });
        const callbackUrl = `${started.redirectUri}?code=code-1&state=${encodeURIComponent(started.state)}`;

        const firstTry = yield* Effect.exit(service.complete({ name: lovable, callbackUrl }));
        expect(firstTry._tag).toBe("Failure");

        // Pending flow is still intact after transient 503, so retrying succeeds.
        const secondTry = yield* service.complete({ name: lovable, callbackUrl });
        expect(secondTry.status.connected).toBe(true);

        // Refresh fails with invalid_grant -> skips injection and marks needsReauth.
        const servers: ReadonlyArray<ResolvedMcpServer> = [
          {
            name: lovable,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        ];
        const injected = yield* service.injectTokens(servers, null);
        expect(injected[0]?.transport).toEqual(servers[0]?.transport);

        const status = yield* service.listStatuses({});
        expect(status.servers[0]?.connected).toBe(false);
        expect(status.servers[0]?.needsReauth).toBe(true);
      }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
    },
  );

  it.effect(
    "rejects unsafe discovery metadata (SSRF header, mismatched issuer, plain http)",
    () => {
      const evil = McpServerName.make("evil");
      const fetchedUrls: string[] = [];

      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = String(urlInput);
        fetchedUrls.push(url);
        if (url === "https://mcp.evil.example/" && init?.method === "POST") {
          return new Response("unauthorized", {
            status: 401,
            headers: {
              "www-authenticate":
                'Bearer resource_metadata="http://169.254.169.254/latest/meta-data/"',
            },
          });
        }
        if (url === "https://mcp.evil.example/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: "https://mcp.evil.example",
            authorization_servers: ["https://auth.evil.example"],
          });
        }
        if (url === "https://auth.evil.example/.well-known/oauth-authorization-server") {
          return jsonResponse({
            issuer: "https://different-issuer.example",
            authorization_endpoint: "http://auth.evil.example/authorize",
            token_endpoint: "http://auth.evil.example/token",
          });
        }
        return new Response("not found", { status: 404 });
      };

      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [evil]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.evil.example/", headers: [] },
          },
        },
      };

      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;
        const result = yield* Effect.exit(service.start({ name: evil }));
        expect(result._tag).toBe("Failure");
        expect(fetchedUrls.some((u) => u.includes("169.254.169.254"))).toBe(false);
      }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
    },
  );

  it.effect("never contacts a private, link-local or credentialed OAuth address", () => {
    const evil = McpServerName.make("evil");
    const fetchedUrls: string[] = [];
    const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
      const url = String(urlInput);
      fetchedUrls.push(url);
      if (url === "https://mcp.evil.example/" && init?.method === "POST") {
        return new Response("unauthorized", { status: 401 });
      }
      if (url === "https://mcp.evil.example/.well-known/oauth-protected-resource") {
        return jsonResponse({
          resource: "https://mcp.evil.example",
          authorization_servers: [
            "https://10.0.0.5/oauth",
            "https://192.168.1.1",
            "https://100.64.0.1",
            "https://169.254.169.254",
            "https://0.0.0.0",
            "https://0x7f.1",
            "https://[fd00::1]",
            "https://[fe80::1]",
            "https://[::ffff:10.0.0.1]",
            "https://user:secret@auth.evil.example",
          ],
        });
      }
      if (url === "https://mcp.evil.example/.well-known/oauth-authorization-server") {
        return jsonResponse({
          issuer: "https://mcp.evil.example",
          authorization_endpoint: "https://172.16.0.1/authorize",
          token_endpoint: "https://[fc00::1]/token",
        });
      }
      return new Response("not found", { status: 404 });
    };
    const settings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        [evil]: {
          enabled: true,
          transport: { type: "http", url: "https://mcp.evil.example/", headers: [] },
        },
      },
    };
    return Effect.gen(function* () {
      const service = yield* McpServerOAuth.McpServerOAuth;
      const result = yield* Effect.exit(service.start({ name: evil }));
      expect(result._tag).toBe("Failure");
      expect(fetchedUrls.length).toBeGreaterThan(0);
      expect(fetchedUrls.filter((u) => new URL(u).host !== "mcp.evil.example")).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
  });

  it.effect(
    "signs in to an MCP server on its own LAN or Tailscale address but refuses another private host",
    () => {
      const fetchedUrls: string[] = [];
      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(urlInput));
        fetchedUrls.push(url.href);
        const origin = url.origin;
        if (url.pathname === "/" && init?.method === "POST") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url.pathname === "/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: origin,
            authorization_servers: [
              origin === "https://192.168.1.20" ? "https://192.168.1.21/oauth" : `${origin}/oauth`,
            ],
          });
        }
        if (url.pathname === "/.well-known/oauth-authorization-server/oauth") {
          return jsonResponse({
            issuer: `${origin}/oauth`,
            authorization_endpoint: `${origin}/oauth/authorize`,
            token_endpoint: `${origin}/oauth/token`,
            registration_endpoint: `${origin}/oauth/register`,
          });
        }
        if (url.pathname === "/oauth/register") {
          return jsonResponse({ client_id: "lan-client" }, 201);
        }
        return new Response("not found", { status: 404 });
      };
      const lan = McpServerName.make("lan");
      const tailnet = McpServerName.make("tailnet");
      const otherHost = McpServerName.make("other-host");
      const server = (url: string) => ({
        enabled: true,
        transport: { type: "http" as const, url, headers: [] },
      });
      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [lan]: server("https://192.168.1.20:8443/"),
          [tailnet]: server("https://100.100.7.9/"),
          [otherHost]: server("https://192.168.1.20/"),
        },
      };
      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;
        for (const [name, origin] of [
          [lan, "https://192.168.1.20:8443"],
          [tailnet, "https://100.100.7.9"],
        ] as const) {
          const started = yield* service.start({ name });
          const authUrl = new URL(started.authorizationUrl);
          expect(authUrl.origin + authUrl.pathname).toBe(`${origin}/oauth/authorize`);
        }

        const refused = yield* Effect.flip(service.start({ name: otherHost }));
        expect(refused.message).toContain("the MCP server's own host");
        expect(fetchedUrls.some((url) => url.includes("192.168.1.21"))).toBe(false);
      }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
    },
  );

  it.effect("lets a loopback MCP server use only its own loopback host for OAuth", () => {
    const fetchedUrls: string[] = [];
    const authOrigin = (origin: string) =>
      origin === "http://127.0.0.1:3100" ? "http://127.0.0.2:3100" : "http://127.0.0.1:9000";
    const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(urlInput));
      fetchedUrls.push(url.href);
      if (url.pathname === "/" && init?.method === "POST") {
        return new Response("unauthorized", { status: 401 });
      }
      if (url.pathname === "/.well-known/oauth-protected-resource") {
        return jsonResponse({
          resource: url.origin,
          authorization_servers: [`${authOrigin(url.origin)}/oauth`],
        });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server/oauth") {
        return jsonResponse({
          issuer: `${url.origin}/oauth`,
          authorization_endpoint: `${url.origin}/oauth/authorize`,
          token_endpoint: `${url.origin}/oauth/token`,
          registration_endpoint: `${url.origin}/oauth/register`,
        });
      }
      if (url.pathname === "/oauth/register") {
        return jsonResponse({ client_id: "local-client" }, 201);
      }
      return new Response("not found", { status: 404 });
    };
    const local = McpServerName.make("local");
    const otherLoopback = McpServerName.make("other-loopback");
    const server = (url: string) => ({
      enabled: true,
      transport: { type: "http" as const, url, headers: [] },
    });
    const settings: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        [local]: server("http://127.0.0.1:3000/"),
        [otherLoopback]: server("http://127.0.0.1:3100/"),
      },
    };
    return Effect.gen(function* () {
      const service = yield* McpServerOAuth.McpServerOAuth;
      const started = yield* service.start({ name: local });
      const authUrl = new URL(started.authorizationUrl);
      expect(authUrl.origin + authUrl.pathname).toBe("http://127.0.0.1:9000/oauth/authorize");

      const refused = yield* Effect.flip(service.start({ name: otherLoopback }));
      expect(refused.message).toContain("the MCP server's own host");
      expect(fetchedUrls.some((url) => url.includes("127.0.0.2"))).toBe(false);
    }).pipe(Effect.provide(makeTestLayer({ settings, fetchImpl })));
  });

  it("planMcpServerSecrets copies inherited environment secrets into first-time project overrides and cleans up OAuth on URL change", () => {
    const lovable = McpServerName.make("lovable");
    const projectId = ProjectId.make("proj-1");
    const current: ServerSettingsValue = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        [lovable]: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
          },
        },
      },
    };
    const next: ServerSettingsValue = {
      ...current,
      mcpServers: {
        [lovable]: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp-v2.lovable.dev/",
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
          },
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            [lovable]: {
              enabled: true,
              transport: {
                type: "http",
                url: "https://mcp.lovable.dev/",
                headers: [
                  { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
                ],
              },
            },
          },
        },
      },
    };
    const planned = planMcpServerSecrets(current, next);
    const copyChange = planned.changes.find((change) => change.kind === "copy");
    expect(copyChange).toBeDefined();
    if (copyChange?.kind === "copy") {
      expect(copyChange.secretName).toContain("mcp-project-");
      expect(copyChange.from).toContain("mcp-env-");
    }
    expect(planned.changes).toContainEqual({
      kind: "remove",
      secretName: mcpOAuthSecretName(lovable, null),
    });
    expect(
      planned.settings.projectSettingsOverrides[projectId]?.mcpServers?.[lovable]?.transport,
    ).toMatchObject({
      headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    });

    // Existing project override does NOT copy env secrets, and changing OAuth clientId removes cached OAuth token.
    const existingOverrideCurrent: ServerSettingsValue = {
      ...current,
      mcpServers: {
        [lovable]: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
            oauth: { clientId: "client-a" },
          },
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            [lovable]: {
              enabled: true,
              transport: { type: "http", url: "https://other.example/mcp", headers: [] },
            },
          },
        },
      },
    };
    const existingOverrideNext: ServerSettingsValue = {
      ...existingOverrideCurrent,
      mcpServers: {
        [lovable]: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://mcp.lovable.dev/",
            headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
            oauth: { clientId: "client-b" },
          },
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            [lovable]: {
              enabled: true,
              transport: {
                type: "http",
                url: "https://other.example/mcp",
                headers: [
                  { name: "Authorization", value: "", sensitive: true, valueRedacted: true },
                ],
              },
            },
          },
        },
      },
    };
    const secondPlan = planMcpServerSecrets(existingOverrideCurrent, existingOverrideNext);
    expect(secondPlan.changes.some((change) => change.kind === "copy")).toBe(false);
    expect(secondPlan.changes).toContainEqual({
      kind: "remove",
      secretName: mcpOAuthSecretName(lovable, null),
    });
  });

  it.effect(
    "uses NetAddress.InetAddress loopback callback, validates projectId on complete, accepts schemeless callback, clears stale expiresAt on refresh, and blocks redirect/loopback SSRF",
    () => {
      const lovable = McpServerName.make("lovable");
      const projectId = ProjectId.make("proj-1");
      let refreshCount = 0;

      const fetchImpl = async (urlInput: string | URL, init?: RequestInit): Promise<Response> => {
        const url = String(urlInput);
        if (url === "https://mcp.lovable.dev/" && init?.method === "POST") {
          return new Response("unauthorized", { status: 401 });
        }
        if (url === "https://mcp.lovable.dev/.well-known/oauth-protected-resource") {
          return jsonResponse({
            resource: "https://mcp.lovable.dev",
            authorization_servers: ["http://127.0.0.1:9999/evil", "https://lovable.dev/oauth"],
          });
        }
        if (url === "https://lovable.dev/.well-known/oauth-authorization-server/oauth") {
          // Return a 302 redirect on first candidate; fetchJson with redirect:"manual" rejects it.
          return new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest" },
          });
        }
        if (url === "https://lovable.dev/oauth/.well-known/oauth-authorization-server") {
          return jsonResponse({
            issuer: "https://lovable.dev/oauth",
            authorization_endpoint: "https://lovable.dev/oauth/authorize",
            token_endpoint: "https://lovable.dev/oauth/token",
            registration_endpoint: "https://lovable.dev/oauth/register",
          });
        }
        if (url === "https://lovable.dev/oauth/register") {
          return jsonResponse({ client_id: "t3-dcr-client-id" }, 201);
        }
        if (url === "https://lovable.dev/oauth/token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          if (params.get("grant_type") === "authorization_code") {
            return jsonResponse({
              access_token: "initial-token",
              refresh_token: "refresh-1",
              token_type: "Bearer",
              expires_in: 60,
            });
          }
          if (params.get("grant_type") === "refresh_token") {
            refreshCount += 1;
            // Omit expires_in to ensure stale expiresAt is NOT retained.
            return jsonResponse({
              access_token: "refreshed-no-expiry",
              refresh_token: "refresh-2",
              token_type: "Bearer",
            });
          }
        }
        return new Response("not found", { status: 404 });
      };

      const settings: ServerSettingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [lovable]: {
            enabled: true,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        },
        projectSettingsOverrides: {
          [projectId]: {
            mcpServers: {
              [lovable]: {
                enabled: true,
                transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
              },
            },
          },
        },
      };

      return Effect.gen(function* () {
        const service = yield* McpServerOAuth.McpServerOAuth;
        // Bound to IPv6 unspecified :: on ephemeral port 49152 -> RFC 8252 [::1]:49152.
        const envStart = yield* service.start({ name: lovable });
        expect(envStart.redirectUri).toBe("http://[::1]:49152/oauth/mcp-client/callback");

        // Pasting an env flow callback into project-owned scope must fail.
        const wrongScope = yield* Effect.exit(
          service.complete({
            name: lovable,
            projectId,
            callbackUrl: `[::1]:49152/oauth/mcp-client/callback?code=c1&state=${encodeURIComponent(envStart.state)}`,
          }),
        );
        expect(wrongScope._tag).toBe("Failure");

        // Schemeless callback URL in matching env scope succeeds.
        const ok = yield* service.complete({
          name: lovable,
          callbackUrl: `[::1]:49152/oauth/mcp-client/callback?code=c1&state=${encodeURIComponent(envStart.state)}`,
        });
        expect(ok.status.connected).toBe(true);

        // First inject refreshes (omitting expires_in); second inject must NOT refresh again.
        const serverInput: ReadonlyArray<ResolvedMcpServer> = [
          {
            name: lovable,
            transport: { type: "http", url: "https://mcp.lovable.dev/", headers: [] },
          },
        ];
        const firstInject = yield* service.injectTokens(serverInput, null);
        const secondInject = yield* service.injectTokens(serverInput, null);
        expect(refreshCount).toBe(1);
        expect(firstInject[0]?.transport).toEqual(secondInject[0]?.transport);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            settings,
            fetchImpl,
            httpServerAddress: NetAddress.inetAddressFromIpStringUnsafe("::", 49152),
          }),
        ),
      );
    },
  );

  it.effect("disconnect fails closed when project settings cannot be read", () => {
    const lovable = McpServerName.make("lovable");
    const projectId = ProjectId.make("proj-1");
    return Effect.gen(function* () {
      const service = yield* McpServerOAuth.McpServerOAuth;
      const result = yield* Effect.exit(service.disconnect({ name: lovable, projectId }));
      expect(result._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        makeTestLayer({
          settings: DEFAULT_SERVER_SETTINGS,
          fetchImpl: async () => new Response("unused", { status: 404 }),
          failGetSettings: true,
        }),
      ),
    );
  });
});
