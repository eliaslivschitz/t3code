import type { HttpMethod } from "effect/http";
import * as Schema from "effect/Schema";

export const LiteEndpoint = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  httpBaseUrl: Schema.String,
});
export const LiteSocket = Schema.Struct({ ...LiteEndpoint.fields, socketUrl: Schema.String });
export const LiteHeaders = Schema.Struct({
  authorization: Schema.String,
  dpop: Schema.optionalKey(Schema.String),
});

const Request = Schema.Union([
  Schema.Struct({
    environmentId: Schema.String,
    operation: Schema.Literals(["describe", "socket"]),
  }),
  Schema.Struct({
    environmentId: Schema.String,
    operation: Schema.Literal("headers"),
    method: Schema.Literals([
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "HEAD",
      "OPTIONS",
      "TRACE",
      "QUERY",
    ]),
    url: Schema.String,
  }),
]);
export const decodeLiteRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Request));
export type LiteRequest = typeof Request.Type;
export type LiteConnectionErrorKey =
  | "plus_missing"
  | "not_connected"
  | "denied"
  | "timeout"
  | "failed";

export class LiteConnectionError extends Schema.TaggedError<LiteConnectionError>()(
  "LiteConnectionError",
  {
    code: Schema.Literals(["not_connected", "timeout"]),
  },
) {}

export function liteConnectionErrorKey(error: unknown): LiteConnectionErrorKey {
  const reason =
    error && typeof error === "object" && "code" in error
      ? error.code
      : error instanceof Error
        ? error.message
        : null;
  switch (reason) {
    case "plus_missing":
    case "not_connected":
    case "denied":
    case "timeout":
      return reason;
    default:
      return "failed";
  }
}

export async function answerLiteRequest(
  request: LiteRequest,
  live:
    | (typeof LiteEndpoint.Type & {
        openSocket(): Promise<string>;
        headers(method: HttpMethod.HttpMethod, url: string): Promise<typeof LiteHeaders.Type>;
      })
    | null,
) {
  if (!live || live.environmentId !== request.environmentId) throw new Error("not_connected");
  const { environmentId, label, httpBaseUrl } = live;
  switch (request.operation) {
    case "describe":
      return { environmentId, label, httpBaseUrl };
    case "socket":
      return { environmentId, label, httpBaseUrl, socketUrl: await live.openSocket() };
    case "headers": {
      const url = new URL(request.url);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.origin !== new URL(httpBaseUrl).origin
      )
        throw new Error("denied");
      return live.headers(request.method, url.toString());
    }
  }
}
