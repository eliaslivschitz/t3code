import {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppError,
  WhatsAppMessage,
  type WhatsAppHistoryInput,
  type WhatsAppSendInput,
  type WhatsAppHistoryHeadInput,
  type WhatsAppSyncChatsInput,
} from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash each sidebar row synchronously while traversing the gateway page.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as FileSystem from "effect/FileSystem";
import { ThreadId } from "@t3tools/contracts";

const Binding = Schema.Struct({
  ...WhatsAppAccount.fields,
  allowAgentReadAndDraft: Schema.optionalKey(Schema.Boolean),
  agentThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  apiUrl: Schema.String,
  apiKey: Schema.NonEmptyString,
});
const FileBinding = Schema.Struct({
  ...Binding.fields,
  apiKey: Schema.optionalKey(Schema.NonEmptyString),
  apiKeyFile: Schema.optionalKey(Schema.NonEmptyString),
  clientApiKeyFile: Schema.optionalKey(Schema.NonEmptyString),
});
const Session = Schema.Struct({
  id: Schema.String,
  phone: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.String,
});
const decodeChatPage = Schema.decodeUnknownEffect(Schema.Array(WhatsAppChat));
const Messages = Schema.Struct({ messages: Schema.Array(WhatsAppMessage) });
const isWhatsAppError = Schema.is(WhatsAppError);
const encodeSendBody = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ chatId: Schema.String, text: Schema.String })),
);
const Receipt = Schema.Struct({ messageId: Schema.NonEmptyString });
const fail = (reason: WhatsAppError["reason"]) => new WhatsAppError({ reason });
export const MAX_AGENT_DRAFTS = 256;

export function makePersonalWhatsApp(
  loadBinding: Effect.Effect<unknown, WhatsAppError>,
  transport = fetch,
  loadClientBinding = loadBinding,
) {
  const snapshotKey = NodeCrypto.randomBytes(32);
  const snapshots = new Map<string, { bindingId: string; hashes: Map<string, string> }>();
  const fingerprint = (value: unknown) =>
    NodeCrypto.createHmac("sha256", snapshotKey).update(JSON.stringify(value)).digest("base64url");
  const drafts = new Map<string, string>();
  const open = Effect.fn("PersonalWhatsApp.open")(function* (
    expected?: WhatsAppAccount,
    agent?: ThreadId,
  ) {
    const readBinding = (agent === undefined ? loadClientBinding : loadBinding).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Binding)),
      Effect.mapError(() => fail("unconfigured")),
    );
    const binding = yield* readBinding;
    if (
      agent !== undefined &&
      binding.allowAgentReadAndDraft !== true &&
      !binding.agentThreadIds?.includes(agent)
    )
      return yield* fail("forbidden");
    if (
      expected &&
      (binding.phone !== expected.phone || binding.sessionId !== expected.sessionId)
    ) {
      return yield* fail("wrongAccount");
    }
    const base = URL.parse(binding.apiUrl);
    if (
      !base ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !(
        base.protocol === "https:" ||
        (base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
      )
    ) {
      return yield* fail("unconfigured");
    }
    const endpoint = base.href.replace(/\/$/, "") + "/sessions/" + binding.sessionId;
    const request = (path: string, init?: RequestInit) =>
      Effect.tryPromise({
        try: async (signal) => {
          const response = await transport(endpoint + path, {
            ...init,
            headers: { ...init?.headers, "X-API-Key": binding.apiKey },
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            redirect: "error",
            cache: "no-store",
          });
          if (!response.ok) {
            await response.body?.cancel();
            throw fail(
              response.status === 401 || response.status === 403
                ? "forbidden"
                : init?.method === "POST"
                  ? "sendUncertain"
                  : "unavailable",
            );
          }
          return (await response.json()) as unknown;
        },
        catch: (err) =>
          isWhatsAppError(err)
            ? err
            : fail(init?.method === "POST" ? "sendUncertain" : "unavailable"),
      });
    const verify = Effect.gen(function* () {
      const current = yield* readBinding;
      if (
        current.sessionId !== binding.sessionId ||
        current.phone !== binding.phone ||
        current.apiUrl !== binding.apiUrl
      )
        return yield* fail("wrongAccount");
      if (
        current.apiKey !== binding.apiKey ||
        (agent !== undefined &&
          !current.allowAgentReadAndDraft &&
          !current.agentThreadIds?.includes(agent))
      )
        return yield* fail("forbidden");
      const session = yield* request("").pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Session)),
        Effect.mapError((err) => (isWhatsAppError(err) ? err : fail("unavailable"))),
      );
      if (session.id !== binding.sessionId) return yield* fail("wrongAccount");
      if (session.status !== "ready") return yield* fail("disconnected");
      if (session.phone?.replace(/^\+/, "") !== binding.phone.slice(1))
        return yield* fail("wrongAccount");
    });
    yield* verify;
    const readChatPage = (start: number, limit: number) =>
      request("/chats?limit=" + limit + "&offset=" + start).pipe(
        Effect.flatMap(decodeChatPage),
        Effect.mapError((err) => (isWhatsAppError(err) ? err : fail("unavailable"))),
      );
    return {
      account: { sessionId: binding.sessionId, phone: binding.phone },
      request,
      verify,
      readChatPage,
      bindingId: () => fingerprint([endpoint, binding.phone, binding.apiKey]),
    };
  });

  const account = Effect.fn("PersonalWhatsApp.account")(function* (agent?: ThreadId) {
    return (yield* open(undefined, agent)).account;
  });
  const chats = Effect.fn("PersonalWhatsApp.chats")(function* (
    expected: WhatsAppAccount,
    offset: number,
    agent?: ThreadId,
    search?: string,
  ) {
    const client = yield* open(expected, agent);
    const readPage = client.readChatPage;
    const term = search?.trim().toLocaleLowerCase();
    if (!term) {
      const page = yield* readPage(offset, 50);
      yield* client.verify;
      return page;
    }
    const matches: Array<typeof WhatsAppChat.Type> = [];
    let skipped = 0;
    for (let start = 0; matches.length < 50; start += 250) {
      const page = yield* readPage(start, 250);
      for (const chat of page) {
        if (![chat.name, chat.phone, chat.id].join(" ").toLocaleLowerCase().includes(term))
          continue;
        if (skipped++ >= offset) matches.push(chat);
        if (matches.length === 50) break;
      }
      if (page.length < 250) break;
    }
    yield* client.verify;
    return matches;
  });
  const syncChats = Effect.fn("PersonalWhatsApp.syncChats")(function* (
    input: typeof WhatsAppSyncChatsInput.Type,
  ) {
    const client = yield* open(input);
    const bindingId = client.bindingId();
    const baseline = input.cursor ? snapshots.get(input.cursor) : undefined;
    const previous = baseline?.bindingId === bindingId ? baseline.hashes : undefined;
    const hashes = new Map<string, string>();
    const changed = new Map<string, typeof WhatsAppChat.Type>();
    // OpenWA applies the key's chat allowlist before pagination; every sync must read current membership.
    for (let offset = 0; ; offset += 1000) {
      const page = yield* client.readChatPage(offset, 1000);
      for (const row of page) {
        const hash = fingerprint(row);
        hashes.set(row.id, hash);
        if (previous?.get(row.id) !== hash) changed.set(row.id, row);
        else changed.delete(row.id);
      }
      if (page.length < 1000) break;
    }
    yield* client.verify;
    const cursor = fingerprint([bindingId, Array.from(hashes.values()).sort()]);
    if (input.cursor === cursor) return { cursor, reset: false, upsert: [], removed: [] };

    // Keep only ids and hashes. Oversized lists can still use their content cursor for unchanged syncs.
    if (hashes.size <= 8192 && !snapshots.has(cursor)) {
      if (snapshots.size >= 8) {
        const oldest = snapshots.keys().next();
        if (!oldest.done) snapshots.delete(oldest.value);
      }
      snapshots.set(cursor, { bindingId, hashes });
    }
    return {
      cursor,
      reset: previous === undefined,
      upsert: Array.from(changed.values()),
      removed: previous ? Array.from(previous.keys()).filter((id) => !hashes.has(id)) : [],
    };
  });

  const history = Effect.fn("PersonalWhatsApp.history")(function* (
    input: typeof WhatsAppHistoryInput.Type,
    agent?: ThreadId,
  ) {
    const client = yield* open(input, agent);
    const query = new URLSearchParams({ chatId: input.chatId, limit: "50", inlineMedia: "false" });
    if (input.after) query.set("after", input.after);
    const page = yield* client.request("/messages?" + query).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Messages)),
      Effect.mapError((err) => (isWhatsAppError(err) ? err : fail("unavailable"))),
    );
    if (page.messages.some((row) => row.chatId !== input.chatId)) return yield* fail("unavailable");
    yield* client.verify;
    return page.messages;
  });
  const historyHead = Effect.fn("PersonalWhatsApp.historyHead")(function* (
    input: typeof WhatsAppHistoryHeadInput.Type,
  ) {
    const messages = yield* history(input);
    const etag = fingerprint([input.sessionId, input.phone, input.chatId, messages]);
    return { etag, messages: input.etag === etag ? null : messages };
  });
  const send = Effect.fn("PersonalWhatsApp.send")(function* (input: typeof WhatsAppSendInput.Type) {
    const client = yield* open(input);
    const result = yield* client
      .request("/messages/send-text", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": input.requestId },
        body: yield* encodeSendBody({ chatId: input.chatId, text: input.text }).pipe(
          Effect.mapError(() => fail("unavailable")),
        ),
      })
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Receipt)),
        Effect.mapError((err) => (isWhatsAppError(err) ? err : fail("sendUncertain"))),
      );
    return result.messageId;
  });
  const draft = Effect.fn("PersonalWhatsApp.draft")(function* (
    input: typeof WhatsAppHistoryInput.Type,
    agent?: ThreadId,
    text?: string,
  ) {
    const client = yield* open(input, agent);
    const key = [input.sessionId, input.phone, input.chatId].join("/");
    if (text === undefined && !drafts.has(key)) return "";
    // OpenWA enforces its chat allowlist on message reads. Session metadata alone cannot authorize a draft.
    const query = new URLSearchParams({ chatId: input.chatId, limit: "1", inlineMedia: "false" });
    yield* client.request("/messages?" + query);
    yield* client.verify;
    if (text !== undefined) {
      // Agents may draft into every chat the gateway allows; keep only the newest drafts.
      drafts.delete(key);
      drafts.set(key, text);
      if (drafts.size > MAX_AGENT_DRAFTS) {
        const oldest = drafts.keys().next();
        if (!oldest.done) drafts.delete(oldest.value);
      }
    }
    return drafts.get(key) ?? "";
  });
  // The client RPC only reads; agent drafts are written through `draft` with text.
  const readDraft = (input: typeof WhatsAppHistoryInput.Type) => draft(input);
  return { account, chats, syncChats, history, historyHead, send, draft, readDraft };
}

export class PersonalWhatsApp extends Context.Service<
  PersonalWhatsApp,
  ReturnType<typeof makePersonalWhatsApp>
>()("t3/whatsapp/PersonalWhatsApp") {}

export const layer = Layer.effect(
  PersonalWhatsApp,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig;
    const path = yield* Path.Path;
    const binding = (client: boolean) =>
      Effect.suspend(() => {
        const file = path.join(config.stateDir, "openwa.json");
        return fs.readFileString(file).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(FileBinding))),
          Effect.flatMap(
            Effect.fnUntraced(function* (stored) {
              const keyFile = (client && stored.clientApiKeyFile) || stored.apiKeyFile;
              const apiKey = keyFile ? (yield* fs.readFileString(keyFile)).trim() : stored.apiKey;
              return { ...stored, apiKey };
            }),
          ),
          Effect.mapError(() => fail("unconfigured")),
        );
      });
    return makePersonalWhatsApp(binding(false), fetch, binding(true));
  }),
);
