// Live mode: a loopback helper serves an empty lab shell and, to holders of its printed lab key
// only, the lab's data and `t3_magic_route` dry runs for the lab's own prompts, within a fixed
// budget. The MCP bearer stays in the helper; the browser only ever holds the lab key.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes a node:http server.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MagicComposerAssessResult } from "@t3tools/contracts";

import { mcpToolSession } from "../../apps/server/src/mcp/AcpMcpStdioBridge.ts";

export const LIVE_BUDGET = 12;
export const LIVE_BUDGET_MAX = 50;
/** Replaces the snapshot in the served shell, then the helper's origin replaces it; the written
 * lab.html never carries it. */
export const LIVE_SHELL_DATA = '{"live":true,"origin":"__LIVE_ORIGIN__"}';
const LIVE_CALL_TIMEOUT = Duration.seconds(30);

export class LiveRouteError extends Schema.TaggedError<LiveRouteError>()("LiveRouteError", {
  message: Schema.String,
  timedOut: Schema.optionalKey(Schema.Boolean),
}) {}

export interface LiveLab {
  readonly port: number;
  /** What the page presents: random per run, printed at startup. */
  readonly key: Redacted.Redacted<string>;
  /** The MCP bearer: never sent to the page, and blanked from anything that echoes it. */
  readonly token: Redacted.Redacted<string>;
  /** Decision Engine calls this helper may start, counted when a call starts. */
  readonly budget: number;
  /** lab.html with `LIVE_SHELL_DATA` in place of the snapshot. */
  readonly page: string;
  readonly snapshot: unknown;
  /** The lab's prompts by thread key: the page picks a thread, never the text. */
  readonly prompts: ReadonlyMap<string, string>;
  readonly route: (text: string) => Effect.Effect<MagicComposerAssessResult, LiveRouteError>;
}

const ToolResult = Schema.Struct({
  isError: Schema.optionalKey(Schema.Boolean),
  content: Schema.optionalKey(
    Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
  ),
  structuredContent: Schema.optionalKey(Schema.Unknown),
});
const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);
const decodeAssess = Schema.decodeUnknownEffect(MagicComposerAssessResult);
const decodeAsk = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }));

// Ending the MCP session is an uninterruptible finalizer, so a stalled server must not hold it.
const fetchEndingQuickly = (url: string, init: RequestInit = {}) =>
  // oxlint-disable-next-line effecttsgo/global-fetch -- mcpToolSession takes a fetch function.
  fetch(url, init.method === "DELETE" ? { ...init, signal: AbortSignal.timeout(2_000) } : init);

/**
 * One `t3_magic_route` dry run, as a new-thread draft in the project of the thread that owns the
 * token. The tool is read-only: it sends nothing and creates no thread, bead, branch or worktree.
 */
export const routeOverMcp = (endpoint: string, token: Redacted.Redacted<string>) =>
  Effect.fn("replayLab.routeOverMcp")(
    function* (text: string) {
      const raw = yield* mcpToolSession({
        endpoint,
        authorization: `Bearer ${Redacted.value(token)}`,
        clientName: "t3-replay-lab",
        fetchImplementation: fetchEndingQuickly,
      }).pipe(
        Effect.flatMap((session) => session.call("t3_magic_route", { text, asNewThread: true })),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: LIVE_CALL_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new LiveRouteError({
                message: "The server did not answer within 30 seconds.",
                timedOut: true,
              }),
            ),
        }),
      );
      const result = yield* decodeToolResult(raw);
      if (result.isError === true) {
        return yield* new LiveRouteError({
          message:
            result.content?.find((part) => part.text !== undefined)?.text ??
            "The tool call failed.",
        });
      }
      return yield* decodeAssess(result.structuredContent);
    },
    Effect.mapError((error) =>
      error._tag === "LiveRouteError" ? error : new LiveRouteError({ message: error.message }),
    ),
  );

const sameSecret = (given: string, expected: string) => {
  if (expected.length === 0 || given.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < given.length; i++) {
    difference |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
};

const NO_STORE = { "cache-control": "no-store" };
const PAGE_HEADERS = {
  ...NO_STORE,
  "content-security-policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; object-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export const makeLiveHandler = (lab: LiveLab) => {
  const host = `127.0.0.1:${lab.port}`;
  const origin = `http://${host}`;
  const page = lab.page.replace("__LIVE_ORIGIN__", origin);
  const running = new Set<string>();
  let used = 0;
  // The engine's answers are text from elsewhere, so every reply is checked for the bearer.
  const reply = (status: number, body: Readonly<Record<string, unknown>> = {}) =>
    HttpServerResponse.text(
      JSON.stringify({ ...body, budget: lab.budget, remaining: lab.budget - used }).replaceAll(
        Redacted.value(lab.token),
        "[token]",
      ),
      { status, contentType: "application/json", headers: NO_STORE },
    );

  return Effect.fn("replayLab.live")(function* (request: HttpServerRequest.HttpServerRequest) {
    // A rebound DNS name reaches this socket with its own Host.
    if (request.headers.host !== host) return HttpServerResponse.empty({ status: 421 });
    const path = request.url.split("?", 1)[0];
    if (request.method === "GET" && path === "/") {
      return HttpServerResponse.text(page, {
        contentType: "text/html; charset=utf-8",
        headers: PAGE_HEADERS,
      });
    }
    if (request.method !== "POST" || (path !== "/live/status" && path !== "/live/route")) {
      return HttpServerResponse.empty({ status: 404 });
    }
    // Browsers send Origin with every POST, so another site or frame cannot spend the budget.
    const site = request.headers["sec-fetch-site"];
    if (request.headers.origin !== origin || (site !== undefined && site !== "same-origin")) {
      return HttpServerResponse.empty({ status: 403 });
    }
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    if (!sameSecret(bearer, Redacted.value(lab.key))) {
      return HttpServerResponse.jsonUnsafe({ error: "token" }, { status: 401, headers: NO_STORE });
    }
    if (path === "/live/status") return reply(200, { snapshot: lab.snapshot });

    const ask = decodeAsk(yield* request.json.pipe(Effect.orElseSucceed(() => null)));
    const key = Option.isSome(ask) ? ask.value.key : "";
    const prompt = lab.prompts.get(key);
    if (prompt === undefined) return reply(404, { error: "thread" });
    if (prompt.trim() === "") return reply(422, { error: "empty" });
    if (running.has(key)) return reply(409, { error: "busy" });
    if (used >= lab.budget) return reply(429, { error: "budget" });
    // Counted up front: an abandoned or failed call may still have reached the engine.
    used += 1;
    running.add(key);
    return yield* lab.route(prompt).pipe(
      Effect.ensuring(Effect.sync(() => running.delete(key))),
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.succeed(
            reply(502, {
              error: error.timedOut === true ? "timeout" : "failed",
              detail: error.message.replaceAll(Redacted.value(lab.token), "[token]").slice(0, 400),
            }),
          ),
        onSuccess: (result) =>
          DateTime.now.pipe(
            Effect.map((now) => reply(200, { result, at: DateTime.formatIso(now) })),
          ),
      }),
    );
  });
};

/** Serves the lab on an ephemeral 127.0.0.1 port until interrupted. */
export const serveLive = Effect.fn("replayLab.serveLive")(function* (
  lab: Omit<LiveLab, "port">,
  ready: (url: string) => Effect.Effect<void>,
) {
  return yield* Effect.gen(function* () {
    const { address } = yield* HttpServer.HttpServer;
    const port = address._tag === "UnixPathAddress" ? 0 : address.port;
    const handler = makeLiveHandler({ ...lab, port });
    // Interruptible, so a closed request or Ctrl+C stops its call and frees its thread.
    yield* HttpServer.serveEffect(
      Effect.flatMap(HttpServerRequest.HttpServerRequest, handler).pipe(Effect.interruptible),
    );
    yield* ready(`http://127.0.0.1:${port}/`);
    return yield* Effect.never;
  }).pipe(
    // Request fibers end with this scope, before the server below closes.
    Effect.scoped,
    Effect.provide(
      NodeHttpServer.layer(() => NodeHttp.createServer(), {
        host: "127.0.0.1",
        port: 0,
        disablePreemptiveShutdown: true,
      }),
    ),
  );
});
