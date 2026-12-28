import {
  quickDictationRefusalText,
  type QuickDictationIntent,
} from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { useStableCallback } from "../hooks/useStableCallback";
import { openCurrentAudioOwner, quickDictation } from "./quickDictation";

/** Starts a recording for a held button, or says why it cannot. */
export function useStartQuickDictation() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  return useStableCallback((intent: QuickDictationIntent) => {
    const refusal = quickDictation.start(intent);
    if (!refusal) return;
    const open = refusal === "busy" ? openCurrentAudioOwner() : null;
    toastManager.add({
      type: "info",
      title: quickDictationRefusalText(refusal, m),
      ...(open
        ? {
            actionProps: {
              children: gt({ context: "verb, shows the call or recording that uses audio" })`Open`,
              onClick: open,
            },
          }
        : refusal === "dictation-unavailable"
          ? {
              actionProps: {
                children: gt`Voice settings`,
                onClick: () => void navigate({ to: "/settings/voice" }),
              },
            }
          : {}),
    });
  });
}
