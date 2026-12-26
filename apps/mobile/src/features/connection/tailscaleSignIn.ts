import { getMessages, msg } from "gt-react-native";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { isEmbeddedTailscaleAvailable, updateTailnet } from "../../lib/native/tailnet";

const DEFERRED_KEY = "t3.tailscale.signin-deferred";

const WARNED_KEY = "t3.tailscale.expiry-warned";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function isSignInDeferred(): Promise<boolean> {
  try {
    const value = await SecureStore.getItemAsync(DEFERRED_KEY);
    if (value === "1") {
      // Migrate the old indefinite deferral without immediately asking again.
      await setSignInDeferred(true);
      return true;
    }
    return Number(value) > Date.now();
  } catch {
    return false;
  }
}

async function setSignInDeferred(deferred: boolean): Promise<void> {
  try {
    if (deferred) await SecureStore.setItemAsync(DEFERRED_KEY, String(Date.now() + WEEK_MS));
    else await SecureStore.deleteItemAsync(DEFERRED_KEY);
  } catch {
    // Best-effort preference; the Connection screen remains available.
  }
}

/** Asks to sign in to Tailscale while it needs that, until the owner answers. */
export function installTailscaleSignIn(): () => void {
  if (!isEmbeddedTailscaleAvailable()) return () => {};
  let asked = false;
  let disposed = false;
  const ask = async () => {
    if (asked || AppState.currentState !== "active") return;
    const status = await updateTailnet("settle").catch(() => "unavailable");
    if (disposed || asked || AppState.currentState !== "active") return;
    if (status === "connected" || status === "login") {
      if (await SecureStore.getItemAsync(WARNED_KEY).catch(() => null)) {
        await SecureStore.deleteItemAsync(WARNED_KEY).catch(() => {});
      }
    }
    if (status === "connected" || status === "expiring") {
      if (await isSignInDeferred()) await setSignInDeferred(false);
    }
    if (status === "expiring") {
      if (await SecureStore.getItemAsync(WARNED_KEY).catch(() => null)) return;
      const m = await getMessages();
      if (disposed || asked || AppState.currentState !== "active") return;
      asked = true;
      Dialog.alert(
        "Tailscale",
        m(msg("Your device key expires within 14 days. You may need to sign in again.")),
      );
      await SecureStore.setItemAsync(WARNED_KEY, "1").catch(() => {});
      return;
    }
    if (status !== "login" || (await isSignInDeferred())) return;
    const m = await getMessages();
    if (disposed || asked || AppState.currentState !== "active") return;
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
  return () => {
    disposed = true;
    subscription.remove();
  };
}
