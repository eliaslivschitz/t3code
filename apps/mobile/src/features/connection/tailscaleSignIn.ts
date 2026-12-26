import { getMessages, msg } from "gt-react-native";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { isEmbeddedTailscaleAvailable, updateTailnet } from "../../lib/native/tailnet";

const DEFERRED_KEY = "t3.tailscale.signin-deferred";

async function isSignInDeferred(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(DEFERRED_KEY)) === "1";
  } catch {
    return false;
  }
}

async function setSignInDeferred(deferred: boolean): Promise<void> {
  try {
    if (deferred) await SecureStore.setItemAsync(DEFERRED_KEY, "1");
    else await SecureStore.deleteItemAsync(DEFERRED_KEY);
  } catch {
    // Best-effort preference; the Connection screen remains available.
  }
}

/** Asks to sign in to Tailscale while it needs that, until the owner answers. */
export function installTailscaleSignIn(): () => void {
  if (!isEmbeddedTailscaleAvailable()) return () => {};
  let asked = false;
  const ask = async () => {
    if (asked || AppState.currentState !== "active") return;
    if (await isSignInDeferred()) return;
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
        {
          text: m(msg("Turn off")),
          onPress: () => {
            void setSignInDeferred(false);
            void updateTailnet("disconnect");
          },
        },
        {
          text: m(msg("Not now")),
          onPress: () => void setSignInDeferred(true),
        },
        {
          text: m(msg("Sign in")),
          onPress: () => {
            void setSignInDeferred(false);
            void updateTailnet("connect");
          },
        },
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
