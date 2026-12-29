import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppSendInput } from "@t3tools/contracts/whatsapp";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { sendWhatsAppDraft, whatsappDraftAtom } from "./whatsappDraft.ts";

it("retains an uncertain intent across chat switches and suppresses concurrent sends", async () => {
  const registry = AtomRegistry.make();
  const environment = EnvironmentId.make("fixture");
  const chat = {
    sessionId: "2766afda-dc04-4f43-a345-be2c34dbf131",
    phone: "+12025550101",
    chatId: "a",
  };
  const atom = whatsappDraftAtom(environment, chat);
  registry.set(atom, { text: "fixture", state: "editing" });
  const calls: Array<typeof WhatsAppSendInput.Type> = [];
  const ack = Promise.withResolvers<boolean>();
  const send = (input: typeof WhatsAppSendInput.Type) => {
    calls.push(input);
    return ack.promise;
  };
  const key = () => "19adb2d0-8107-49c8-b1d6-cd2d22720600";
  const first = sendWhatsAppDraft(registry, environment, chat, key, send);
  expect(await sendWhatsAppDraft(registry, environment, chat, key, send)).toBe(false);
  expect(registry.get(whatsappDraftAtom(environment, { ...chat, chatId: "b" })).text).toBe("");
  ack.resolve(false);
  await first;
  expect(registry.get(atom).state).toBe("uncertain");
  await sendWhatsAppDraft(
    registry,
    environment,
    chat,
    () => "unexpected",
    async (input) => {
      calls.push(input);
      return true;
    },
  );
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(registry.get(atom).text).toBe("");
  registry.dispose();
});
