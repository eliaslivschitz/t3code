import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { createServerEnvironmentAtoms } from "./server.ts";
import { awaitAtomResult, runAtomCommand } from "./runtime.ts";
import { sendWhatsAppDraft, whatsappDraftAtom } from "./whatsappDraft.ts";

const Request = Schema.Struct({
  type: Schema.Literal("openwa-request"),
  id: Schema.Int,
  operation: Schema.Literals([
    "account",
    "chats",
    "syncChats",
    "history",
    "historyHead",
    "draft",
    "copy",
    "send",
    "localDraft",
  ]),
  input: Schema.Struct({
    chatId: Schema.optionalKey(Schema.NonEmptyString),
    after: Schema.optionalKey(Schema.String),
    offset: Schema.optionalKey(Schema.Int),
    cursor: Schema.optionalKey(Schema.NonEmptyString),
    etag: Schema.optionalKey(Schema.NonEmptyString),
    name: Schema.optionalKey(Schema.String),
    text: Schema.optionalKey(Schema.String),
  }),
});
export const isOpenWaRequest = Schema.is(Request);
type Host<R, E> = {
  registry: AtomRegistry.AtomRegistry;
  server: Pick<
    ReturnType<typeof createServerEnvironmentAtoms<R, E>>,
    | "whatsappAccount"
    | "whatsappChats"
    | "whatsappSyncChats"
    | "whatsappHistory"
    | "whatsappHistoryHead"
    | "whatsappDraft"
    | "whatsappSend"
  >;
  environmentId: EnvironmentId;
  account: WhatsAppAccount;
  newId: () => string;
  copy: (chatId: string, name: string) => Promise<void>;
};
export async function executeOpenWaRequest<R, E>(host: Host<R, E>, request: typeof Request.Type) {
  const { registry, server, environmentId, account } = host;
  const { input, operation } = request;
  if (operation === "account") {
    const current = await Effect.runPromise(
      awaitAtomResult(registry, server.whatsappAccount({ environmentId, input: {} }), {
        refresh: true,
      }),
    );
    if (current.sessionId !== account.sessionId || current.phone !== account.phone)
      throw new Error("Account changed");
    return current;
  }
  if (operation === "syncChats")
    return Effect.runPromise(
      awaitAtomResult(
        registry,
        server.whatsappSyncChats({
          environmentId,
          input: { ...account, ...(input.cursor ? { cursor: input.cursor } : {}) },
        }),
        { refresh: true },
      ),
    );
  if (operation === "chats")
    return Effect.runPromise(
      awaitAtomResult(
        registry,
        server.whatsappChats({ environmentId, input: { ...account, offset: input.offset ?? 0 } }),
        { refresh: true },
      ),
    );
  if (!input.chatId) throw new Error("Missing conversation");
  const chat = { ...account, chatId: input.chatId };
  if (operation === "historyHead")
    return Effect.runPromise(
      awaitAtomResult(
        registry,
        server.whatsappHistoryHead({
          environmentId,
          input: { ...chat, ...(input.etag ? { etag: input.etag } : {}) },
        }),
        { refresh: true },
      ),
    );
  if (operation === "history")
    return Effect.runPromise(
      awaitAtomResult(
        registry,
        server.whatsappHistory({
          environmentId,
          input: { ...chat, ...(input.after ? { after: input.after } : {}) },
        }),
        { refresh: true },
      ),
    );
  if (operation === "draft")
    return Effect.runPromise(
      awaitAtomResult(registry, server.whatsappDraft({ environmentId, input: chat }), {
        refresh: true,
      }),
    );
  if (operation === "localDraft") {
    const atom = whatsappDraftAtom(environmentId, chat);
    const previous = registry.get(atom);
    if (input.text !== undefined && previous.state === "editing")
      registry.set(atom, { state: "editing", text: input.text });
    return registry.get(atom).text;
  }
  if (operation === "copy") return host.copy(input.chatId, input.name || input.chatId);
  if (!input.text || !registry.get(server.whatsappSend.permissionAtom(environmentId)))
    throw new Error("Send unavailable");
  const atom = whatsappDraftAtom(environmentId, chat);
  const previous = registry.get(atom);
  if (previous.state !== "editing" && previous.text !== input.text)
    throw new Error("Delivery unconfirmed");
  if (previous.state === "editing") registry.set(atom, { state: "editing", text: input.text });
  let receipt: string | undefined;
  await sendWhatsAppDraft(registry, environmentId, chat, host.newId, async (input) => {
    const response = await runAtomCommand(
      registry,
      server.whatsappSend,
      { environmentId, input },
      { reportFailure: false },
    );
    if (response._tag !== "Success") return false;
    receipt = response.value;
    return true;
  });
  if (!receipt) throw new Error("Delivery unconfirmed");
  return receipt;
}
