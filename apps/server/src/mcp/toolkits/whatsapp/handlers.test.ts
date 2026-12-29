import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makePersonalWhatsApp, PersonalWhatsApp } from "../../../whatsapp/PersonalWhatsApp.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { HandlersLayer } from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as Handlers from "./handlers.ts";
import { WhatsAppToolkit } from "./tools.ts";

describe("WhatsApp MCP", () => {
  it.effect("reads the pinned chat and prepares a draft with no client panel", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("fixture");
      const threadId = ThreadId.make("scheduled-fixture");
      const sessionId = "2766afda-dc04-4f43-a345-be2c34dbf131";
      const phone = "+12025550101";
      const target = { environmentId, sessionId, phone, chatId: "a" };
      const requests: string[] = [];
      let permitted = true;
      const service = makePersonalWhatsApp(
        Effect.sync(() => ({
          sessionId,
          phone,
          apiUrl: "https://fixture.invalid/api",
          apiKey: "fixture",
          agentThreadIds: permitted ? [threadId] : [],
        })),
        async (url) => {
          const path = new URL(String(url));
          requests.push(path.pathname);
          return path.pathname.endsWith("/messages")
            ? Response.json({
                messages: [
                  {
                    id: "m1",
                    chatId: path.searchParams.get("chatId"),
                    body: "Tuesday",
                    direction: "incoming",
                    type: "text",
                    createdAt: "2026-01-01",
                  },
                ],
              })
            : Response.json({ id: sessionId, phone, status: "ready" });
        },
      );
      const deps = Layer.mergeAll(
        liveThreadsLayer,
        Layer.succeed(PersonalWhatsApp, service),
        Layer.succeed(McpInvocationContext, {
          thread: {
            threadId,
            providerSessionId: "test",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          environmentId,
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          requestNamespace: "fixture",
        }),
      );
      yield* Effect.gen(function* () {
        const toolkit = yield* WhatsAppToolkit;
        const read = toolkit
          .handle("whatsapp_history", target)
          .pipe(Stream.unwrap, Stream.runCollect);
        expect((yield* read).at(-1)?.result).toMatchObject([{ chatId: "a", body: "Tuesday" }]);
        yield* toolkit
          .handle("whatsapp_draft", { ...target, text: "Thanks" })
          .pipe(Stream.unwrap, Stream.runDrain);
        expect(yield* service.draft(target)).toBe("Thanks");
        permitted = false;
        expect((yield* read).at(-1)?.result).toMatchObject({ reason: "forbidden" });
        expect(requests.some((path) => path.includes("send-text"))).toBe(false);
      }).pipe(Effect.provide(HandlersLayer.layer(Handlers.layer).pipe(Layer.provideMerge(deps))));
    }),
  );
});
