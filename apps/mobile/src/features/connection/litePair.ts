import * as Schema from "effect/Schema";

import { liteEnvironmentId } from "./lite";

const request = Schema.Struct({
  operation: Schema.Literal("handoff"),
  environmentId: Schema.Literal(liteEnvironmentId),
});
export const decodeLiteRequest = Schema.decodeUnknownSync(Schema.fromJsonString(request));
export const liteHandoffRequest = Schema.encodeSync(Schema.fromJsonString(request))({
  operation: "handoff",
  environmentId: liteEnvironmentId,
});
const grant = Schema.Struct({
  environmentId: Schema.Literal(liteEnvironmentId),
  httpBaseUrl: Schema.NonEmptyString,
  credential: Schema.NonEmptyString,
});
export const decodeLiteGrant = Schema.decodeUnknownSync(Schema.fromJsonString(grant));

const errorCode = Schema.Literals(["plus_missing", "not_connected", "denied", "timeout", "failed"]);
export type LiteConnectionErrorKey = typeof errorCode.Type;
export class LiteConnectionError extends Schema.TaggedError<LiteConnectionError>()(
  "LiteConnectionError",
  { code: errorCode },
) {}

export function liteConnectionErrorKey(error: unknown): LiteConnectionErrorKey {
  const reason =
    error && typeof error === "object" && "code" in error
      ? error.code
      : error instanceof Error
        ? error.message
        : null;
  return Schema.is(errorCode)(reason) ? reason : "failed";
}
