import { getMessages, msg } from "gt-react-native";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { isEmbeddedTailscaleAvailable, updateTailnet } from "../../lib/native/tailnet";

/** Asks to sign in to Tailscale while it needs that, once in each run of the app. */
export function installTailscaleSignIn(): () => void {
  if (!isEmbeddedTailscaleAvailable()) return () => {};
  let asked = false;
  const ask = async () => {
    if (asked || AppState.currentState !== "active") return;
    const status = await updateTailnet("settle").catch(() => "unavailable");
    if (status !== "login") return;
    const m = await getMessages();
    if (asked || AppState.currentState !== "active") return;
    asked = true;
    Dialog.alert(
      m(msg`Sign in to ${{ product: "Tailscale" }}`),
      m(
        msg(
          "This app then reaches your computers directly, also away from home. You sign in once. Until then it uses T3 Connect.",
        ),
      ),
      [
        { text: m(msg("Turn off")), onPress: () => void updateTailnet("disconnect") },
        { text: m(msg("Not now")) },
        { text: m(msg("Sign in")), onPress: () => void updateTailnet("connect") },
      ],
      {
        cancelable: false,
        // Another dialog took the screen before an answer.
        onDismiss: () => {
          asked = false;
        },
      },
    );
  };
  void ask();
  const subscription = AppState.addEventListener("change", () => void ask());
  return () => subscription.remove();
}
