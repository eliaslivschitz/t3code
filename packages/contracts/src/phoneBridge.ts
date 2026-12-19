import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PhoneBridgeVariant = Schema.Literals(["plus", "host"]);
export type PhoneBridgeVariant = typeof PhoneBridgeVariant.Type;

export const PhoneBridgeSource = Schema.Literals(["ws", "local-door", "mailbox"]);
export type PhoneBridgeSource = typeof PhoneBridgeSource.Type;

export const AndroidUpdateArtifactKind = Schema.Literals(["apk", "t3update"]);
export type AndroidUpdateArtifactKind = typeof AndroidUpdateArtifactKind.Type;

export const AndroidUpdateTarget = Schema.Literals(["plus", "lite"]);
export type AndroidUpdateTarget = typeof AndroidUpdateTarget.Type;

export const AndroidUpdateJobState = Schema.Literals([
  "queued",
  "downloaded",
  "staged_notified",
  "notifications_disabled",
  "imported",
  "already_imported",
  "failed",
  "expired",
  "revoked",
]);
export type AndroidUpdateJobState = typeof AndroidUpdateJobState.Type;

export const PhoneBridgePublicJwk = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: TrimmedNonEmptyString,
  y: TrimmedNonEmptyString,
});
export type PhoneBridgePublicJwk = typeof PhoneBridgePublicJwk.Type;

export const PhoneBridgeMailboxEnrollInput = Schema.Struct({
  clientId: TrimmedNonEmptyString,
  deviceName: Schema.String,
  appVariant: Schema.Literal("plus"),
  appVersion: Schema.String,
  publicJwk: PhoneBridgePublicJwk,
  currentEnrollmentId: Schema.optional(TrimmedNonEmptyString),
});
export type PhoneBridgeMailboxEnrollInput = typeof PhoneBridgeMailboxEnrollInput.Type;

export const PhoneBridgeMailboxEnrollResult = Schema.Struct({
  enrollmentId: Schema.String,
  mailboxToken: Schema.optional(Schema.String),
  baseUrl: Schema.String,
  environmentId: Schema.String,
  clientId: Schema.String,
  expiresAt: Schema.String,
});
export type PhoneBridgeMailboxEnrollResult = typeof PhoneBridgeMailboxEnrollResult.Type;

export const PhoneBridgeMailboxRevokeInput = Schema.Struct({
  enrollmentId: Schema.optional(TrimmedNonEmptyString),
  clientId: Schema.optional(TrimmedNonEmptyString),
});
export type PhoneBridgeMailboxRevokeInput = typeof PhoneBridgeMailboxRevokeInput.Type;

export const PhoneBridgeMailboxRevokeResult = Schema.Struct({
  revokedCount: Schema.Number,
});
export type PhoneBridgeMailboxRevokeResult = typeof PhoneBridgeMailboxRevokeResult.Type;

export const AndroidUpdateJobSummary = Schema.Struct({
  jobId: Schema.String,
  enrollmentId: Schema.String,
  clientId: Schema.String,
  artifactKind: AndroidUpdateArtifactKind,
  updateTarget: AndroidUpdateTarget,
  fileName: Schema.String,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
  state: AndroidUpdateJobState,
  attemptCount: Schema.Number,
  maxAttempts: Schema.Number,
  createdAt: Schema.String,
  expiresAt: Schema.String,
  updatedAt: Schema.String,
  terminalAt: Schema.NullOr(Schema.String),
  revokedAt: Schema.NullOr(Schema.String),
  lastReceipt: Schema.optional(Schema.Unknown),
});
export type AndroidUpdateJobSummary = typeof AndroidUpdateJobSummary.Type;

export const AndroidUpdateEnrollmentSummary = Schema.Struct({
  enrollmentId: Schema.String,
  clientId: Schema.String,
  deviceName: Schema.String,
  appVariant: Schema.Literal("plus"),
  appVersion: Schema.String,
  ownerSubject: Schema.String,
  createdAt: Schema.String,
  lastSeenAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  pendingJobCount: Schema.Number,
});
export type AndroidUpdateEnrollmentSummary = typeof AndroidUpdateEnrollmentSummary.Type;

export const PhoneBridgeMailboxListResult = Schema.Struct({
  enrollments: Schema.Array(AndroidUpdateEnrollmentSummary),
  jobs: Schema.Array(AndroidUpdateJobSummary),
});
export type PhoneBridgeMailboxListResult = typeof PhoneBridgeMailboxListResult.Type;

export const PhoneBridgeMailboxRevokeJobInput = Schema.Struct({
  jobId: TrimmedNonEmptyString,
});
export type PhoneBridgeMailboxRevokeJobInput = typeof PhoneBridgeMailboxRevokeJobInput.Type;

export const PhoneBridgeMailboxRevokeJobResult = Schema.Struct({
  revoked: Schema.Boolean,
});
export type PhoneBridgeMailboxRevokeJobResult = typeof PhoneBridgeMailboxRevokeJobResult.Type;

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

/** Who is driving a phone request and why, shown on the phone's control overlay. */
export const PhoneBridgeRequestCaller = Schema.Struct({
  threadId: Schema.optional(Schema.String),
  threadTitle: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  environmentName: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  clientLabel: Schema.optional(Schema.String),
  subagent: Schema.optional(Schema.Boolean),
  reason: Schema.optional(Schema.String),
});
export type PhoneBridgeRequestCaller = typeof PhoneBridgeRequestCaller.Type;

export const PhoneBridgeRequestEvent = Schema.TaggedStruct("request", {
  requestId: Schema.String,
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  caller: Schema.optional(PhoneBridgeRequestCaller),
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
  enrollmentId: Schema.optional(Schema.String),
  mailboxEnrolled: Schema.optional(Schema.Boolean),
  pendingUpdateCount: Schema.optional(Schema.Number),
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
