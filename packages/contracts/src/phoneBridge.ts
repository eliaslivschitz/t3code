import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PhoneBridgeVariant = Schema.Literals(["plus", "host"]);
export type PhoneBridgeVariant = typeof PhoneBridgeVariant.Type;

export const PhoneBridgeSource = Schema.Literals(["ws", "local-door"]);
export type PhoneBridgeSource = typeof PhoneBridgeSource.Type;

export const PhoneBridgeConnectInput = Schema.Struct({
  clientId: TrimmedNonEmptyString,
  deviceName: Schema.String,
  appVariant: PhoneBridgeVariant,
  platform: Schema.Literal("android"),
  appVersion: Schema.String,
  capabilities: Schema.optional(Schema.Array(Schema.String)),
});
export type PhoneBridgeConnectInput = typeof PhoneBridgeConnectInput.Type;

export const PhoneBridgeConnectedEvent = Schema.TaggedStruct("connected", {
  connectionId: Schema.String,
});
export type PhoneBridgeConnectedEvent = typeof PhoneBridgeConnectedEvent.Type;

export const PhoneBridgeRequestEvent = Schema.TaggedStruct("request", {
  requestId: Schema.String,
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type PhoneBridgeRequestEvent = typeof PhoneBridgeRequestEvent.Type;

export const PhoneBridgeStreamEvent = Schema.Union([
  PhoneBridgeConnectedEvent,
  PhoneBridgeRequestEvent,
]);
export type PhoneBridgeStreamEvent = typeof PhoneBridgeStreamEvent.Type;

export const PhoneBridgeResponseInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  ok: Schema.Boolean,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
});
export type PhoneBridgeResponseInput = typeof PhoneBridgeResponseInput.Type;

export const PhoneBridgeDeviceSummary = Schema.Struct({
  clientId: Schema.String,
  deviceName: Schema.String,
  appVariant: PhoneBridgeVariant,
  platform: Schema.Literal("android"),
  appVersion: Schema.String,
  source: PhoneBridgeSource,
  connectedAt: Schema.String,
  capabilities: Schema.Array(Schema.String),
});
export type PhoneBridgeDeviceSummary = typeof PhoneBridgeDeviceSummary.Type;

export const PhoneBridgeListResult = Schema.Struct({
  devices: Schema.Array(PhoneBridgeDeviceSummary),
});
export type PhoneBridgeListResult = typeof PhoneBridgeListResult.Type;

export class PhoneBridgeError extends Schema.TaggedError<PhoneBridgeError>()("PhoneBridgeError", {
  code: Schema.Literals([
    "no_device",
    "device_not_found",
    "device_disconnected",
    "timeout",
    "bridge_error",
  ]),
  message: Schema.String,
}) {}
