import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppConversation, WhatsAppSendInput } from "@t3tools/contracts/whatsapp";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

interface Draft {
  readonly text: string;
  readonly state: "editing" | "sending" | "uncertain";
  readonly requestId?: string;
}

const empty: Draft = { text: "", state: "editing" };
const byConversation = Atom.family((_key: string) =>
  Atom.make<Draft>(empty).pipe(Atom.setIdleTTL(30 * 60_000)),
);

export function whatsappDraftAtom(environmentId: EnvironmentId, chat: WhatsAppConversation) {
  return byConversation(JSON.stringify([environmentId, chat.sessionId, chat.phone, chat.chatId]));
}

export async function sendWhatsAppDraft(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  chat: WhatsAppConversation,
  newId: () => string,
  send: (input: typeof WhatsAppSendInput.Type) => Promise<boolean>,
) {
  const atom = whatsappDraftAtom(environmentId, chat);
  const previous = registry.get(atom);
  if (previous.state === "sending" || !previous.text.trim()) return false;
  const requestId = previous.requestId ?? newId();
  const release = registry.mount(atom);
  registry.set(atom, { ...previous, requestId, state: "sending" });
  let confirmed = false;
  try {
    confirmed = await send({ ...chat, text: previous.text, requestId });
    return confirmed;
  } finally {
    registry.set(atom, confirmed ? empty : { ...previous, requestId, state: "uncertain" });
    release();
  }
}
