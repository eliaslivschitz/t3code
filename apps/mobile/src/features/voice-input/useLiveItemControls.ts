import type { createLiveItemControls, LiveItemControl } from "@t3tools/client-runtime/voice-input";
import { createContext, use, useLayoutEffect } from "react";
import { useStableCallback } from "../../lib/useStableCallback";

export const LiveItemControls = createContext<ReturnType<typeof createLiveItemControls> | null>(
  null,
);
export const LiveMessage = createContext<{ target: string; label: string } | null>(null);

export function useLiveItemControls(read: () => readonly LiveItemControl[]) {
  const controls = use(LiveItemControls);
  const current = useStableCallback(read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unregister controls when virtualized rows leave the screen
  useLayoutEffect(() => controls?.mount(current), [controls, current]);
}

export function useLiveMessageControl(action: string, press: LiveItemControl["press"] | undefined) {
  const message = use(LiveMessage);
  useLiveItemControls(() => (message && press ? [{ ...message, action, press }] : []));
}
