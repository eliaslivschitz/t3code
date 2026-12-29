import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WhatsAppError } from "@t3tools/contracts/whatsapp";
import * as Effect from "effect/Effect";
import { PersonalWhatsApp } from "../../../whatsapp/PersonalWhatsApp.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import * as Access from "../../McpToolAccess.ts";
import { WhatsAppToolkit } from "./tools.ts";

const caller = Effect.fn("WhatsAppMcp.caller")(function* (environmentId?: EnvironmentId) {
  const scope = yield* Invocation.McpInvocationContext;
  const local = yield* Invocation.requireThreadScope(scope, "WhatsApp");
  if (environmentId !== undefined && scope.environmentId !== environmentId)
    return yield* new WhatsAppError({ reason: "wrongAccount" });
  return {
    threadId: local.thread.threadId,
    environmentId: scope.environmentId,
    service: yield* PersonalWhatsApp,
  };
});

export const layer = Access.toLayer(WhatsAppToolkit, {
  whatsapp_chats: Access.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, environmentId, service } = yield* caller();
      const account = yield* service.account(threadId);
      return {
        ...account,
        environmentId,
        chats: yield* service.chats(account, input.offset ?? 0, threadId),
      };
    }),
  ),
  whatsapp_history: Access.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, service } = yield* caller(input.environmentId);
      return yield* service.history(input, threadId);
    }),
  ),
  whatsapp_draft: Access.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, service } = yield* caller(input.environmentId);
      return yield* service.draft(input, threadId, input.text);
    }),
  ),
});
