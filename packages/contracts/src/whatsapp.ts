import * as Schema from "effect/Schema";
import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const WhatsAppAccount = Schema.Struct({
  sessionId: Schema.String.check(Schema.isUUID()),
  phone: Schema.String.check(Schema.isPattern(/^\+[1-9]\d{6,14}$/)),
});
export type WhatsAppAccount = typeof WhatsAppAccount.Type;

export const WhatsAppAccountInfo = Schema.Struct({
  ...WhatsAppAccount.fields,
  supportsChatSync: Schema.optionalKey(Schema.Boolean),
});

export const WhatsAppConversation = Schema.Struct({
  ...WhatsAppAccount.fields,
  chatId: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
});
export type WhatsAppConversation = typeof WhatsAppConversation.Type;

export const WhatsAppConversationReference = Schema.Struct({
  ...WhatsAppConversation.fields,
  environmentId: EnvironmentId,
});

export const WhatsAppChat = Schema.Struct({
  id: WhatsAppConversation.fields.chatId,
  name: Schema.String,
  unreadCount: Schema.Int,
  phone: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(
    Schema.Literals(["individual", "group", "channel", "status", "broadcast", "unknown"]),
  ),
  isGroup: Schema.optionalKey(Schema.Boolean),
  timestamp: Schema.optionalKey(Schema.Number),
  lastMessage: Schema.optionalKey(Schema.String),
  lastMessageType: Schema.optionalKey(Schema.String),
  archived: Schema.optionalKey(Schema.Boolean),
  muted: Schema.optionalKey(Schema.Boolean),
  pinned: Schema.optionalKey(Schema.Boolean),
});

const ChatSyncCursor = Schema.NonEmptyString.check(Schema.isMaxLength(128));
export const WhatsAppSyncChatsInput = Schema.Struct({
  ...WhatsAppAccount.fields,
  cursor: Schema.optionalKey(ChatSyncCursor),
});
export const WhatsAppSyncChatsResult = Schema.Struct({
  cursor: ChatSyncCursor,
  reset: Schema.Boolean,
  upsert: Schema.Array(WhatsAppChat),
  removed: Schema.Array(WhatsAppConversation.fields.chatId),
});

export const WhatsAppMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  chatId: WhatsAppConversation.fields.chatId,
  direction: Schema.Literals(["incoming", "outgoing"]),
  body: Schema.NullOr(Schema.String),
  type: Schema.String,
  createdAt: Schema.String,
  waMessageId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  chatName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  author: Schema.optionalKey(Schema.NullOr(Schema.String)),
  from: Schema.optionalKey(Schema.NullOr(Schema.String)),
  to: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

export const WhatsAppHistoryHeadInput = Schema.Struct({
  ...WhatsAppConversation.fields,
  etag: Schema.optionalKey(ChatSyncCursor),
});
export const WhatsAppHistoryHeadResult = Schema.Struct({
  etag: ChatSyncCursor,
  messages: Schema.NullOr(Schema.Array(WhatsAppMessage)),
});

export const WhatsAppHistoryInput = Schema.Struct({
  ...WhatsAppConversation.fields,
  after: Schema.optionalKey(TrimmedNonEmptyString),
});
export const WhatsAppSendInput = Schema.Struct({
  ...WhatsAppConversation.fields,
  requestId: Schema.String.check(Schema.isUUID()),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
});

export class WhatsAppError extends Schema.TaggedError<WhatsAppError>()("WhatsAppError", {
  reason: Schema.Literals([
    "unconfigured",
    "disconnected",
    "wrongAccount",
    "forbidden",
    "unavailable",
    "sendUncertain",
  ]),
}) {}

/** What `openwa.json` sets, without key values. */
export const OpenWaBindingSummary = Schema.Struct({
  ...WhatsAppAccount.fields,
  apiUrl: Schema.String,
  /** The gateway's own dashboard, served from the API's origin. */
  dashboardUrl: Schema.NullOr(Schema.String),
  agentKey: Schema.Literals(["file", "inline", "none"]),
  clientKey: Schema.Literals(["file", "agentKey"]),
  keepsGatewayRunning: Schema.Boolean,
  agentAccess: Schema.Literals(["allThreads", "listedThreads", "none"]),
  agentThreadCount: Schema.Int,
});

export const OpenWaSessionState = Schema.Struct({
  status: Schema.String,
  phone: Schema.NullOr(Schema.String),
  pushName: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  connectedAt: Schema.NullOr(Schema.String),
  lastActive: Schema.NullOr(Schema.String),
});

export const OpenWaGatewayStatus = Schema.Struct({
  configPath: Schema.String,
  binding: Schema.NullOr(OpenWaBindingSummary),
  /** `missingSession`: the gateway answers but has no session with the bound ID. */
  gateway: Schema.Literals([
    "unconfigured",
    "invalid",
    "unreachable",
    "forbidden",
    "missingSession",
    "ok",
  ]),
  session: Schema.NullOr(OpenWaSessionState),
});
export type OpenWaGatewayStatus = typeof OpenWaGatewayStatus.Type;
