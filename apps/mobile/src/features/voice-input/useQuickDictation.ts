import {
  quickDictationRefusalText,
  type QuickDictationIntent,
} from "@t3tools/client-runtime/voice-input";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useCallback } from "react";
import { Alert, AppState } from "react-native";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { liveCallSession } from "./geminiLiveMobileSession";
import { quickDictation } from "./quickDictation";
import { voiceInputAtom } from "./VoiceInputProvider";

/** What shows the call or recording that already uses the microphone, when it has a place. */
function audioOwnerOpener(): (() => void) | null {
  const live = liveCallSession().getSnapshot();
  if (live.phase !== "idle") {
    const owner = live.call?.owner;
    return owner && !owner.assistant ? owner.open : null;
  }
  // Its own controls are on screen already.
  if (quickDictation.getSnapshot().phase !== "idle") return null;
  const { session, hexLiveSession } = appAtomRegistry.get(voiceInputAtom);
  return () => (hexLiveSession.isActive ? hexLiveSession : session).openDraft();
}

/** Starts a recording for a held button, with one tap of haptic feedback, or says why it cannot. */
export function useStartQuickDictation() {
  const gt = useGT();
  const m = useMessages();
  return useCallback(
    (intent: QuickDictationIntent) => {
      if (AppState.currentState !== "active") return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      const refusal = quickDictation.start(intent);
      if (!refusal) return;
      const open = refusal === "busy" ? audioOwnerOpener() : null;
      const settings =
        refusal === "dictation-unavailable" &&
        rootNavigationRef.getRootState()?.routeNames.includes("SettingsVoice");
      Alert.alert(
        intent.kind === "assistant" ? gt`T3 Assistant` : gt`New thread`,
        quickDictationRefusalText(refusal, m),
        [
          { text: gt`OK`, style: "cancel" },
          ...(open
            ? [
                {
                  text: gt({ context: "verb, shows the call or recording that uses audio" })`Open`,
                  onPress: open,
                },
              ]
            : []),
          ...(settings
            ? [
                {
                  text: gt`Voice settings`,
                  onPress: () => rootNavigationRef.navigate("SettingsVoice"),
                },
              ]
            : []),
        ],
      );
    },
    [gt, m],
  );
}
