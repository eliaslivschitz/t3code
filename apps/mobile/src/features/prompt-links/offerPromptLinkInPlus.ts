import { requireOptionalNativeModule } from "expo";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { openPromptLinkInPlus, type PlusPromptLinkModule } from "./plusPromptLink";

async function openInPlus(appPath: string): Promise<void> {
  const plus = requireOptionalNativeModule<PlusPromptLinkModule>("T3LiteConnection");
  const result = await openPromptLinkInPlus(plus, appPath);
  if (result === "opened") return;
  const m = await getMessages();
  const reason = {
    "lite-outdated": msg("Update T3 Lite to open links in T3Code+."),
    "plus-missing": msg("Install T3Code+ on this phone, then try again."),
    failed: msg("T3Code+ could not open this link."),
  }[result];
  Dialog.alert(m(msg("Could not open link")), m(reason));
}

/** Lite only has the assistant's chat, where a linked prompt never belongs, so it asks for Plus. */
export async function offerPromptLinkInPlus(appPath: string): Promise<void> {
  const m = await getMessages();
  Dialog.alert(
    m(msg("Open this link in T3Code+?")),
    m(msg("A prompt opens as a draft. Nothing runs until you press Send.")),
    [
      { text: m(msg("Cancel")), style: "cancel" },
      { text: m(msg("Open in T3Code+")), onPress: () => void openInPlus(appPath) },
    ],
  );
}
