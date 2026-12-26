import { NativeModules } from "react-native";

/** `paused` is off with a sign-in that it keeps. */
export type TailnetStatus =
  | "off"
  | "paused"
  | "connecting"
  | "login"
  | "approval"
  | "connected"
  | "expiring"
  | "unavailable";

/**
 * `settle` answers once Tailscale stops connecting. `connect` turns it on, and opens the sign-in
 * page when it needs one.
 */
export type TailnetAction = "status" | "settle" | "connect" | "disconnect" | "forget";

interface NativeTailnet {
  update(action: TailnetAction): Promise<TailnetStatus>;
}

/** The Tailscale inside this app. Only the personal Android apps have it. */
function nativeTailnet(): NativeTailnet | null {
  return (NativeModules.T3Tailnet as NativeTailnet | null | undefined) ?? null;
}

export function isEmbeddedTailscaleAvailable(): boolean {
  return nativeTailnet() !== null;
}

export async function updateTailnet(action: TailnetAction): Promise<TailnetStatus> {
  return (await nativeTailnet()?.update(action)) ?? "unavailable";
}
