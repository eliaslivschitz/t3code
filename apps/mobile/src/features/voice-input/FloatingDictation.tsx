import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  createFloatingDictation,
  resolveVoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { requireOptionalNativeModule } from "expo";
import { useMessages } from "gt-react-native";
import { useEffect } from "react";

import { I18nProvider } from "../../i18n/I18nProvider";
import { appAtomRegistry } from "../../state/atom-registry";
import { registerComposerRangeReplacer } from "./composerRangeReplace";
import { loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { liveCallSession } from "./geminiLiveMobileSession";
import { PhoneStepsPage } from "./PhoneStepsPage";
import { phoneSteps } from "./phoneSteps";
import { voiceGrantLoadedAtom } from "./voiceDestination";
import { liveAvailableAtom, voiceInputAtom, voiceInputAvailableAtom } from "./VoiceInputProvider";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";

type NativeDictation = {
  addListener(
    name: "onFloatingDictation",
    listener: (event: { id: string; action: string }) => void,
  ): { remove(): void };
  listenForDictation(enabled: boolean): Promise<void>;
  updateDictation(id: string, phase: string, value: string): Promise<void>;
};

function Panel() {
  const m = useMessages();
  const { session, hexLiveSession } = useAtomValue(voiceInputAtom);
  const grantLoaded = useAtomValue(voiceGrantLoadedAtom);
  const live = useAtomValue(liveAvailableAtom);
  const batch = useAtomValue(voiceInputAvailableAtom);
  const ready = grantLoaded && (live || batch);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind the Android panel to the microphone only for this React root’s lifetime.
  useEffect(() => {
    const native = requireOptionalNativeModule<NativeDictation>("T3VoiceTranscription");
    if (!ready || !native) return;
    let owner: string | null = null;
    const bridge = createFloatingDictation({
      session: () => {
        if (
          liveCallSession().getSnapshot().phase !== "idle" ||
          hexLiveSession.getSnapshot().state.phase !== "idle" ||
          session.getSnapshot().state.phase !== "idle"
        )
          return null;
        if (!appAtomRegistry.get(liveAvailableAtom)) {
          return {
            subscribe: session.subscribe,
            getSnapshot: session.getSnapshot,
            start: (target) => session.start(target),
            stop: () => void session.controller.stop(),
            cancel: (key) => session.cancel(key),
          };
        }
        return {
          subscribe: hexLiveSession.subscribe,
          getSnapshot: hexLiveSession.getSnapshot,
          start: (target) => {
            owner = target.ownerKey;
            phoneSteps.setFloatingHost(true);
            registerComposerRangeReplacer(owner, async ({ start, end, expected, replacement }) => {
              const text = target.readText();
              if (text === null || text.slice(start, end) !== expected)
                return { accepted: false, reason: "stale" };
              return {
                accepted: true,
                value: text.slice(0, start) + replacement + text.slice(end),
                eventCount: 0,
              };
            });
            return hexLiveSession.start(target);
          },
          stop: () => void hexLiveSession.stop(),
          cancel: (key) => hexLiveSession.cancel(key),
        };
      },
      describe: (state) =>
        resolveVoiceComposerPresentation(resolveVoiceInputState(state, m), m).statusLabel ?? "",
      update: (id, phase, value) => void native.updateDictation(id, phase, value),
    });
    const subscription = native.addListener("onFloatingDictation", ({ id, action }) =>
      bridge.receive(id, action),
    );
    let mounted = true;
    void loadDraftCorrectionEnabled().then(() => {
      if (mounted) void native.listenForDictation(true);
    });
    return () => {
      mounted = false;
      subscription.remove();
      bridge.dispose();
      if (owner) {
        registerComposerRangeReplacer(owner, null);
        hexLiveSession.dismissCorrection(owner);
        phoneSteps.setFloatingHost(false);
      }
      void native.listenForDictation(false);
    };
  }, [ready, m, session, hexLiveSession]);
  return <PhoneStepsPage floating />;
}

export function FloatingDictation() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <I18nProvider>
        <Panel />
      </I18nProvider>
    </RegistryContext.Provider>
  );
}
