import * as Effect from "effect/Effect";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as TestClock from "effect/testing/TestClock";
import { MAX_AGENT_DRAFTS, makeGatewayKeeper, makePersonalWhatsApp } from "./PersonalWhatsApp.ts";

const account = { sessionId: "2766afda-dc04-4f43-a345-be2c34dbf131", phone: "+12025550101" };
const binding = { ...account, apiUrl: "https://fixture.invalid/api", apiKey: "fixture" };
const session = { id: account.sessionId, phone: account.phone.slice(1), status: "ready" };

describe("WhatsApp gateway keeper", () => {
  const down = vi.fn<typeof fetch>(async () => {
    throw new TypeError("fetch failed");
  });
  const startCommand = ["fixture-host", "start"];

  it.effect("starts a gateway that does not answer, once per cooldown", () =>
    Effect.gen(function* () {
      const started: Array<ReadonlyArray<string>> = [];
      const check = makeGatewayKeeper(
        Effect.succeed({ ...binding, startCommand }),
        (command) => Effect.sync(() => void started.push(command)),
        down,
      );
      yield* check;
      yield* check;
      yield* TestClock.adjust("299 seconds");
      yield* check;
      expect(started).toEqual([startCommand]);
      yield* TestClock.adjust("1 second");
      yield* check;
      expect(started).toEqual([startCommand, startCommand]);
    }),
  );
  it.effect("leaves a gateway alone when it answers, even with an error status", () =>
    Effect.gen(function* () {
      const start = vi.fn(() => Effect.void);
      yield* makeGatewayKeeper(
        Effect.succeed({ ...binding, startCommand }),
        start,
        vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })),
      );
      yield* makeGatewayKeeper(
        Effect.succeed({ ...binding, startCommand }),
        start,
        vi.fn<typeof fetch>(async (_url, init) => {
          expect(init?.redirect).toBe("manual");
          return new Response(null, {
            status: 302,
            headers: { location: "https://other.invalid" },
          });
        }),
      );
      expect(start).not.toHaveBeenCalled();
    }),
  );
  it.effect("does nothing without a valid start command or without a binding", () =>
    Effect.gen(function* () {
      const start = vi.fn(() => Effect.void);
      yield* makeGatewayKeeper(Effect.succeed(binding), start, down);
      yield* makeGatewayKeeper(Effect.succeed({ ...binding, startCommand: [] }), start, down);
      yield* makeGatewayKeeper(
        Effect.succeed({ ...binding, apiUrl: "127.0.0.1:2785/api", startCommand }),
        start,
        down,
      );
      yield* makeGatewayKeeper(Effect.fail("missing"), start, down);
      expect(start).not.toHaveBeenCalled();
      expect(down).not.toHaveBeenCalled();
    }),
  );
});

describe("personal WhatsApp", () => {
  it.effect(
    "keeps an agent on its original credential when the client has full account access",
    () =>
      Effect.gen(function* () {
        const chat = { id: "outside", name: "Fixture", unreadCount: 0 };
        const transport = vi.fn<typeof fetch>(async (url, init) => {
          const path = new URL(String(url)).pathname;
          if (path.endsWith(account.sessionId)) return Response.json(session);
          const client = new Headers(init?.headers).get("X-API-Key") === "client-fixture";
          if (path.endsWith("/chats")) return Response.json(client ? [chat] : []);
          if (!client) return new Response(null, { status: 403 });
          if (path.endsWith("/messages/send-text") && init?.method === "POST")
            return Response.json({ messageId: "receipt" });
          throw new Error("unexpected fixture request");
        });
        const service = makePersonalWhatsApp(
          Effect.succeed({ ...binding, allowAgentReadAndDraft: true }),
          transport,
          Effect.succeed({ ...binding, apiKey: "client-fixture" }),
        );
        const agent = ThreadId.make("fixture");
        expect(yield* service.chats(account, 0)).toEqual([chat]);
        expect(yield* service.chats(account, 0, agent)).toEqual([]);
        expect(
          yield* Effect.flip(service.draft({ ...account, chatId: chat.id }, agent, "draft")),
        ).toMatchObject({ reason: "forbidden" });
        expect(
          yield* service.send({
            ...account,
            chatId: chat.id,
            text: "fixture",
            requestId: "19adb2d0-8107-49c8-b1d6-cd2d22720600",
          }),
        ).toBe("receipt");
      }),
  );
  it.effect("synchronizes only changed or removed authorized chats across multiple clients", () =>
    Effect.gen(function* () {
      const first = { id: "a", name: "First fixture", unreadCount: 0 };
      const second = { id: "b", name: "Second fixture", unreadCount: 0 };
      const third = { id: "c", name: "Third fixture", unreadCount: 0 };
      let rows = [first, second];
      let key = binding.apiKey;
      let denied = false;
      const transport = vi.fn<typeof fetch>(async (url) => {
        if (denied) return new Response(null, { status: 403 });
        return Response.json(String(url).includes("/chats?") ? rows : session);
      });
      const service = makePersonalWhatsApp(
        Effect.sync(() => ({ ...binding, apiKey: key })),
        transport,
      );
      const original = yield* service.syncChats(account);
      expect(original).toMatchObject({ reset: true, upsert: [first, second], removed: [] });
      const another = yield* service.syncChats(account);
      expect(another.cursor).toBe(original.cursor);
      rows = [second, first];
      expect(yield* service.syncChats({ ...account, cursor: original.cursor })).toEqual({
        cursor: original.cursor,
        reset: false,
        upsert: [],
        removed: [],
      });
      const changed = { ...second, unreadCount: 2 };
      rows = [changed, third];
      const delta = yield* service.syncChats({ ...account, cursor: original.cursor });
      expect(delta).toMatchObject({ reset: false, upsert: [changed, third], removed: ["a"] });
      expect(yield* service.syncChats({ ...account, cursor: another.cursor })).toEqual(delta);
      denied = true;
      expect(
        yield* Effect.flip(service.syncChats({ ...account, cursor: delta.cursor })),
      ).toMatchObject({ reason: "forbidden" });
      denied = false;
      key = "new-fixture-key";
      rows = [third];
      expect(yield* service.syncChats({ ...account, cursor: delta.cursor })).toMatchObject({
        reset: true,
        upsert: [third],
        removed: [],
      });
    }),
  );
  it.effect(
    "resets an evicted cursor against the current authorized list and rejects a switched session",
    () =>
      Effect.gen(function* () {
        let revision = 0;
        let sessionRead = 0;
        let switchDuringRead = false;
        const transport = vi.fn<typeof fetch>(async (url) => {
          if (String(url).includes("/chats?"))
            return Response.json([{ id: "fixture", name: "Fixture", unreadCount: revision }]);
          sessionRead++;
          return Response.json(
            switchDuringRead && sessionRead % 2 === 0
              ? { ...session, phone: "12025550102" }
              : session,
          );
        });
        const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
        const original = yield* service.syncChats(account);
        for (revision = 1; revision <= 8; revision++) yield* service.syncChats(account);
        expect(yield* service.syncChats({ ...account, cursor: original.cursor })).toMatchObject({
          reset: true,
          removed: [],
          upsert: [{ unreadCount: revision }],
        });
        switchDuringRead = true;
        expect(
          yield* Effect.flip(service.syncChats({ ...account, cursor: original.cursor })),
        ).toMatchObject({ reason: "wrongAccount" });
      }),
  );
  it.effect("omits unchanged message bodies only after rechecking chat access", () =>
    Effect.gen(function* () {
      const conversation = { ...account, chatId: "fixture" };
      const message = {
        id: "message-a",
        chatId: conversation.chatId,
        direction: "incoming",
        body: "Fixture",
        type: "text",
        createdAt: "2026-12-01T09:00:00Z",
      };
      let denied = false;
      let messages = [message];
      const transport = vi.fn<typeof fetch>(async (url) => {
        if (!String(url).includes("/messages?")) return Response.json(session);
        return denied ? new Response(null, { status: 403 }) : Response.json({ messages });
      });
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      const initial = yield* service.historyHead(conversation);
      expect(initial.messages).toEqual([message]);
      expect(yield* service.historyHead({ ...conversation, etag: initial.etag })).toEqual({
        etag: initial.etag,
        messages: null,
      });
      messages = [{ ...message, body: "Edited fixture" }];
      const edited = yield* service.historyHead({ ...conversation, etag: initial.etag });
      expect(edited.messages).toEqual(messages);
      expect(edited.etag).not.toBe(initial.etag);
      denied = true;
      expect(
        yield* Effect.flip(service.historyHead({ ...conversation, etag: edited.etag })),
      ).toMatchObject({ reason: "forbidden" });
    }),
  );
  it.effect("refuses agent drafts outside the gateway's chat allowlist", () =>
    Effect.gen(function* () {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      const service = makePersonalWhatsApp(
        Effect.succeed({ ...binding, allowAgentReadAndDraft: true }),
        transport,
      );
      const attempted = service.draft(
        { ...account, chatId: "outside" },
        ThreadId.make("fixture"),
        "text",
      );
      expect(yield* Effect.flip(attempted)).toMatchObject({ reason: "forbidden" });
      expect(transport.mock.calls[1]?.[0]).toContain("chatId=outside");
    }),
  );
  it.effect("keeps only the newest agent drafts", () =>
    Effect.gen(function* () {
      const transport = vi.fn<typeof fetch>(async (url) =>
        Response.json(String(url).includes("/messages?") ? { messages: [] } : session),
      );
      const service = makePersonalWhatsApp(
        Effect.succeed({ ...binding, allowAgentReadAndDraft: true }),
        transport,
      );
      const agent = ThreadId.make("fixture");
      const chat = (index: number) => ({ ...account, chatId: `chat-${index}` });
      yield* service.draft(chat(0), agent, "first");
      for (let index = 1; index <= MAX_AGENT_DRAFTS; index++) {
        yield* service.draft(chat(index), agent, `draft ${index}`);
      }
      expect(yield* service.draft(chat(0))).toBe("");
      expect(yield* service.draft(chat(MAX_AGENT_DRAFTS))).toBe(`draft ${MAX_AGENT_DRAFTS}`);
    }),
  );
  it.effect("never writes a draft from a client read", () =>
    Effect.gen(function* () {
      const transport = vi.fn<typeof fetch>(async (url) =>
        Response.json(String(url).includes("/messages?") ? { messages: [] } : session),
      );
      const service = makePersonalWhatsApp(
        Effect.succeed({ ...binding, allowAgentReadAndDraft: true }),
        transport,
      );
      const target = { ...account, chatId: "chat-read" };
      yield* service.draft(target, ThreadId.make("fixture"), "agent draft");
      const smuggled = { ...target, text: "overwritten" } as typeof target;
      expect(yield* service.readDraft(smuggled)).toBe("agent draft");
      expect(yield* service.readDraft(target)).toBe("agent draft");
    }),
  );
  it.effect("preserves upstream sidebar previews and the manually unread sentinel", () =>
    Effect.gen(function* () {
      const chat = {
        id: "a",
        name: "Fixture",
        kind: "individual",
        unreadCount: -1,
        timestamp: 1234,
        lastMessage: "Test preview",
        pinned: true,
      };
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(Response.json([chat]))
        .mockResolvedValueOnce(Response.json(session));
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      expect(yield* service.chats(account, 0)).toEqual([chat]);
    }),
  );
  it.effect("discards a page when the account changes during the read", () =>
    Effect.gen(function* () {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(Response.json([{ id: "a", name: "fixture", unreadCount: 0 }]))
        .mockResolvedValueOnce(Response.json({ ...session, phone: "12025550102" }));
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      expect(yield* Effect.flip(service.chats(account, 0))).toMatchObject({
        reason: "wrongAccount",
      });
    }),
  );

  it.effect("rejects a stale conversation before contacting the gateway", () =>
    Effect.gen(function* () {
      const transport = vi.fn<typeof fetch>();
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      expect(
        yield* Effect.flip(service.history({ ...account, phone: "+12025550102", chatId: "a" })),
      ).toMatchObject({ reason: "wrongAccount" });
      expect(transport).not.toHaveBeenCalled();
    }),
  );

  it.effect("rechecks authorization and connection state on every request", () =>
    Effect.gen(function* () {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ ...session, status: "disconnected" }))
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      expect(yield* Effect.flip(service.account())).toMatchObject({
        reason: "disconnected",
      });
      expect(yield* service.account()).toEqual(account);
      expect(yield* Effect.flip(service.account())).toMatchObject({
        reason: "forbidden",
      });
    }),
  );

  it.effect("sends the original intent key once when the acknowledgement is lost", () =>
    Effect.gen(function* () {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(session))
        .mockRejectedValueOnce(new Error("lost acknowledgement"));
      const service = makePersonalWhatsApp(Effect.succeed(binding), transport);
      const requestId = "19adb2d0-8107-49c8-b1d6-cd2d22720600";
      expect(
        yield* Effect.flip(service.send({ ...account, chatId: "a", text: "fixture", requestId })),
      ).toMatchObject({ reason: "sendUncertain" });
      expect(transport).toHaveBeenCalledTimes(2);
      expect(transport.mock.calls[1]?.[1]).toMatchObject({
        method: "POST",
        headers: { "Idempotency-Key": requestId },
      });
    }),
  );
});
