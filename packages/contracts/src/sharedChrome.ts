import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SHARED_CHROME_PROFILE_NAME = "shared-chrome";
export const SHARED_CHROME_APPROVED_ORIGINS_MAX = 64;

export const SharedChromeConnectionState = Schema.Literals([
  "disconnected",
  "connecting",
  "connected",
  "error",
]);
export type SharedChromeConnectionState = typeof SharedChromeConnectionState.Type;

export const SharedChromeErrorReason = Schema.Literals([
  "chrome-not-found",
  "launch-failed",
  "connect-failed",
  "invalid-origin",
  "origin-not-approved",
  "disconnected",
  "manually-disconnected",
]);
export type SharedChromeErrorReason = typeof SharedChromeErrorReason.Type;

export class SharedChromeError extends Schema.TaggedError<SharedChromeError>()(
  "SharedChromeError",
  {
    reason: SharedChromeErrorReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "chrome-not-found":
        return "My Chrome needs Google Chrome on a Windows host, and this host has none. Tell the user; no other browser has their sign-ins.";
      case "launch-failed":
        return "T3 could not launch the managed Chrome profile.";
      case "connect-failed":
        return "T3 could not connect to My Chrome. Ask the user to close that Chrome window and try again; no other browser has their sign-ins.";
      case "invalid-origin":
        return "Enter a valid http(s) origin without a path, query, or credentials.";
      case "origin-not-approved":
        return "This origin is not approved for cookie access.";
      case "disconnected":
        return "My Chrome is not connected.";
      case "manually-disconnected":
        return "The user disconnected My Chrome. Ask them to reconnect it in Settings → Browser; no other browser has their sign-ins.";
    }
  }
}

export const SharedChromeStatus = Schema.Struct({
  state: SharedChromeConnectionState,
  profileName: Schema.String,
  chromeAvailable: Schema.Boolean,
  /** The linked environment whose My Chrome agents here use, when this host has none. */
  linkedEnvironment: Schema.optional(Schema.String),
  manuallyDisconnected: Schema.Boolean,
  approvedOrigins: Schema.Array(Schema.String),
  activeAgentTabs: Schema.Int,
  error: Schema.optional(SharedChromeErrorReason),
});
export type SharedChromeStatus = typeof SharedChromeStatus.Type;

export const SharedChromeOriginInput = Schema.Struct({
  origin: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
});
export type SharedChromeOriginInput = typeof SharedChromeOriginInput.Type;

/** Strictly normalizes an http(s) origin; rejects paths, queries, fragments, and credentials. */
export function normalizeSharedChromeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes("*")) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  return parsed.origin;
}

export const ApiActionTrust = Schema.Literals(["observed", "verified"]);
export type ApiActionTrust = typeof ApiActionTrust.Type;

export const ApiActionDescriptor = Schema.Struct({
  site: TrimmedNonEmptyString,
  op: TrimmedNonEmptyString,
  origin: Schema.String,
  readOnly: Schema.Boolean,
  trust: ApiActionTrust,
  description: Schema.optional(Schema.String),
});
export type ApiActionDescriptor = typeof ApiActionDescriptor.Type;

export const ApiActionCallInput = Schema.Struct({
  site: TrimmedNonEmptyString,
  op: TrimmedNonEmptyString,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type ApiActionCallInput = typeof ApiActionCallInput.Type;

export const ApiPendingApproval = Schema.Struct({
  site: Schema.String,
  op: Schema.String,
  fingerprint: Schema.String,
  preview: Schema.Struct({
    method: Schema.String,
    url: Schema.String,
  }),
});
export type ApiPendingApproval = typeof ApiPendingApproval.Type;

export const ApiResolveApprovalInput = Schema.Struct({
  fingerprint: TrimmedNonEmptyString,
  approve: Schema.Boolean,
});
export type ApiResolveApprovalInput = typeof ApiResolveApprovalInput.Type;

export const ApiActionCallResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    site: Schema.String,
    op: Schema.String,
    trust: ApiActionTrust,
    data: Schema.Unknown,
  }),
  Schema.Struct({
    status: Schema.Literal("needs-approval"),
    site: Schema.String,
    op: Schema.String,
    fingerprint: Schema.String,
    preview: Schema.Struct({
      method: Schema.String,
      url: Schema.String,
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("fallback-browser"),
    reason: Schema.Literals([
      "unavailable",
      "not-found",
      "origin-not-approved",
      "chrome-disconnected",
      "auth-required",
      "tier-exceeded",
      "call-failed",
    ]),
    message: Schema.String,
  }),
]);
export type ApiActionCallResult = typeof ApiActionCallResult.Type;
