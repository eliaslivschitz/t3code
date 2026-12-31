import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  createFloatingDictation,
  isFloatingDictation,
  resolveVoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { requireOptionalNativeModule } from "expo";
import { msg, useMessages } from "gt-react-native";
import { useEffect } from "react";
import { ToastAndroid } from "react-native";

import { I18nProvider } from "../../i18n/I18nProvider";
import { appAtomRegistry } from "../../state/atom-registry";
import { registerComposerRangeReplacer } from "./composerRangeReplace";
import { loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { liveCallSession } from "./geminiLiveMobileSession";
import { PhoneStepsPage } from "./PhoneStepsPage";
import { floatingRouteReadyAtom, phoneSteps } from "./phoneSteps";
import { liveAvailableAtom, voiceInputAtom, voiceInputAvailableAtom } from "./VoiceInputProvider";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";

type NativeDictation = {
  addListener(
    name: "onFloatingDictation",
    listener: (event: { id: string; action: string }) => void,
  ): { remove(): void };
  listenForDictation(enabled: boolean, ticket?: string): Promise<void>;
  updateDictation(id: string, phase: string, value: string): Promise<void>;
};

type PanelProps = { readonly ticket?: string };
function Panel({ ticket }: PanelProps) {
  const host = ticket ?? "legacy";
  const m = useMessages();
  const { session, hexLiveSession } = useAtomValue(voiceInputAtom);
  const routeReady = useAtomValue(floatingRouteReadyAtom);
  const live = useAtomValue(liveAvailableAtom);
  const batch = useAtomValue(voiceInputAvailableAtom);
  const ready = routeReady && (live || batch);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind the Android panel to the microphone only for this React root’s lifetime.
  useEffect(() => {
    const native = requireOptionalNativeModule<NativeDictation>("T3VoiceTranscription");
    if (!ready || !native) return;
    const previousProblems = phoneSteps.getSnapshot().problems;
    const bridge = createFloatingDictation({
      session: () => {
        if (
          !appAtomRegistry.get(floatingRouteReadyAtom) ||
          liveCallSession().getSnapshot().phase !== "idle" ||
          hexLiveSession.getSnapshot().state.phase !== "idle" ||
          session.getSnapshot().state.phase !== "idle"
        )
          return null;
        const release = phoneSteps.claimFloatingHost(host);
        if (!release) return null;
        if (!appAtomRegistry.get(liveAvailableAtom)) {
          return {
            subscribe: session.subscribe,
            getSnapshot: session.getSnapshot,
            start: (target) => session.start(target),
            stop: () => void session.controller.stop(),
            cancel: (key) => session.cancel(key),
            release,
          };
        }
        return {
          subscribe: hexLiveSession.subscribe,
          getSnapshot: hexLiveSession.getSnapshot,
          start: (target) => {
            registerComposerRangeReplacer(
              target.ownerKey,
              async ({ start, end, expected, replacement }) => {
                const text = target.readText();
                if (text === null || text.slice(start, end) !== expected)
                  return { accepted: false, reason: "stale" };
                return {
                  accepted: true,
                  value: text.slice(0, start) + replacement + text.slice(end),
                  eventCount: 0,
                };
              },
            );
            return hexLiveSession.start(target);
          },
          stop: () => void hexLiveSession.stop(),
          cancel: (key) => hexLiveSession.cancel(key),
          release: (key) => {
            registerComposerRangeReplacer(key, null);
            hexLiveSession.dismissCorrection(key);
            release();
          },
        };
      },
      describe: (state) =>
        resolveVoiceComposerPresentation(resolveVoiceInputState(state, m), m).statusLabel ?? "",
      update: (id, phase, value) => {
        if (phase === "idle" && value) {
          const { problems } = phoneSteps.getSnapshot();
          if (problems && problems !== previousProblems)
            ToastAndroid.show(m(msg("A step failed.")), ToastAndroid.LONG);
        }
        void native.updateDictation(id, phase, value);
      },
    });
    const subscription = native.addListener("onFloatingDictation", ({ id, action }) => {
      if (!ticket || id === ticket) bridge.receive(id, action);
    });
    const listen = (enabled: boolean) =>
      ticket ? native.listenForDictation(enabled, ticket) : native.listenForDictation(enabled);
    // The panel is in another app, which shows nothing of T3 but this.
    let silent = false;
    const tellSilence = () => {
      const live = hexLiveSession.getSnapshot();
      const { silentMicrophone, ownerKey } = live.ownerKey ? live : session.getSnapshot();
      const next = silentMicrophone === true && isFloatingDictation(ownerKey);
      if (next && !silent)
        ToastAndroid.show(m(msg("Your microphone sends no sound")), ToastAndroid.LONG);
      silent = next;
    };
    const unsubscribe = [session.subscribe(tellSilence), hexLiveSession.subscribe(tellSilence)];
    let mounted = true;
    void loadDraftCorrectionEnabled().then(() => {
      if (mounted) void listen(true);
    });
    return () => {
      mounted = false;
      subscription.remove();
      for (const stop of unsubscribe) stop();
      bridge.dispose();
      void listen(false);
    };
  }, [ready, m, session, hexLiveSession, ticket, host]);
  return <PhoneStepsPage floating={host} />;
}

export function FloatingDictation(props: PanelProps) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <I18nProvider>
        <Panel {...props} />
      </I18nProvider>
    </RegistryContext.Provider>
  );
}
