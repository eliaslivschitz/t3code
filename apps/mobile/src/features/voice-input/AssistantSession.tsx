import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  assistantSessionStep,
  liveProviderNames,
  resolveAssistantThread,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import Constants from "expo-constants";
import * as Haptics from "expo-haptics";
import { useNetworkState } from "expo-network";
import { useGT, useMessages } from "gt-react-native";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AppState,
  BackHandler,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { I18nProvider } from "../../i18n/I18nProvider";
import { useAppActive } from "../../lib/appState";
import {
  closeAssistantWindow,
  subscribeAssistantAgain,
  takeAssistantPress,
} from "../../lib/native/default-assistant";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentSession, sessionHasScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { liteEnvironmentId, liteThreadId } from "../connection/lite";
import { AppearancePreferencesProvider } from "../settings/appearance/AppearancePreferencesProvider";
import { mobileAssistantPipelines } from "./assistantPipeline";
import { liveCallSession, type LiveCall } from "./geminiLiveMobileSession";
import { AssistantActivity, CallButton, useLiveCallErrorText } from "./LiveCallPill";
import { phoneSteps } from "./phoneSteps";
import { PhoneStepsPage } from "./PhoneStepsPage";
import {
  assistantCallProblemText,
  startAssistantCall,
  type AssistantCallProblem,
} from "./startAssistantCall";
import { findLiveThread, useLiveThreadCommands } from "./useLiveThreadTools";
import { voiceInputAtom } from "./VoiceInputProvider";

const HOST = "assistant";
/** How long after a press the microphone may still open. The same limit as in AssistRoute.kt. */
const PRESS_LIMIT_MS = 30_000;

const lite = Constants.expoConfig?.extra?.appVariant === "lite";
/** T3 Lite has no dictation keyboard, and Android 13 is the first that can use the one of T3Code+. */
const dictates = !lite && Platform.OS === "android" && Platform.Version >= 33;
const configuredScheme = Constants.expoConfig?.scheme;
const scheme =
  (Array.isArray(configuredScheme) ? configuredScheme[0] : configuredScheme) ?? "t3code";

const assistantThreadAtom = Atom.make((get) => {
  const threads = get(environmentThreadShells.allThreadShellsAtom);
  const own = lite
    ? threads.find(
        (thread) => thread.environmentId === liteEnvironmentId && thread.id === liteThreadId,
      )
    : undefined;
  return own ?? resolveAssistantThread(threads, get(environmentProjects.projectsAtom));
});

const assistantReadyAtom = Atom.make((get) => {
  const thread = get(assistantThreadAtom);
  if (!thread) return false;
  const { environmentId } = thread;
  return (
    Option.isSome(get(environmentSession.preparedConnectionValueAtom(environmentId))) &&
    sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthOrchestrationOperateScope,
    )
  );
});

/** T3 Lite has only the assistant's chat, so opening the app is enough. */
function openInApp(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) {
  closeAssistantWindow(
    lite
      ? ""
      : `${scheme}://threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.id)}`,
  );
}

/** Another keyboard tells T3 nothing of its text field, so the button cannot dictate there. */
function DictationHint({ call }: { readonly call: LiveCall }) {
  const gt = useGT();
  const { text } = useSyncExternalStore(call.activity.subscribe, call.activity.get);
  if (!dictates || text) return null;
  return (
    <Text className="text-center text-sm text-foreground-muted">
      {gt`To dictate into a text field, switch to the T3 dictation keyboard.`}
    </Text>
  );
}

function Session() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const errorText = useLiveCallErrorText();
  const commands = useLiveThreadCommands();
  const appActive = useAppActive();
  const offline = useNetworkState().isConnected === false;
  const thread = useAtomValue(assistantThreadAtom);
  const ready = useAtomValue(assistantReadyAtom);
  const { session: mic, hexLiveSession } = useAtomValue(voiceInputAtom);
  const micPhase = useSyncExternalStore(mic.subscribe, () => mic.getSnapshot().state.phase);
  const hexPhase = useSyncExternalStore(
    hexLiveSession.subscribe,
    () => hexLiveSession.getSnapshot().state.phase,
  );
  const live = liveCallSession();
  const { phase, microphone, muted, call, error } = useSyncExternalStore(
    live.subscribe,
    live.getSnapshot,
  );
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [tooLate, setTooLate] = useState(false);
  const [problem, setProblem] = useState<AssistantCallProblem | "busy" | null>(null);
  /** This window started the call that runs, so closing the window ends it. */
  const owns = useRef(false);
  const vibrated = useRef(false);
  /** The session's error is about a call of this window, not one from T3 itself. */
  const [failed, setFailed] = useState(false);
  /** The page that runs the assistant's Studio pipeline lives in this window while it is set. */
  const page = useRef<(() => void) | null>(null);
  const [pipeline, setPipeline] = useState(false);

  const step = assistantSessionStep({
    asked: askedAt !== null,
    inCall: phase !== "idle",
    dictation: [micPhase, hexPhase],
    ready,
    offline,
    tooLate,
  });

  const releasePage = () => {
    page.current?.();
    page.current = null;
    setPipeline(false);
  };
  const ask = (at: number) => {
    live.dismissError();
    setFailed(false);
    setProblem(null);
    setTooLate(false);
    setAskedAt(at);
  };
  const close = () => {
    if (owns.current) live.hangUp();
    closeAssistantWindow();
  };
  const open = (target: Pick<EnvironmentThreadShell, "environmentId" | "id">) => {
    // T3 has no part in the pipeline's page, so such a call ends here and its thread stays.
    const ends = page.current !== null;
    owns.current = false;
    if (ends) live.hangUp();
    openInApp(target);
  };

  const openCall = (running: LiveCall) => {
    const own = owns.current;
    if (running.owner.assistant) live.present("chat");
    else running.owner.open();
    // A call from T3 opens its place there, behind this window.
    if (!own) closeAssistantWindow("");
  };

  const run = useStableCallback(() => {
    if (askedAt === null || Date.now() - askedAt > PRESS_LIMIT_MS) return setTooLate(true);
    if (step === "stop-dictation") {
      if (micPhase === "recording") void mic.controller.stop();
      if (hexPhase === "recording") void hexLiveSession.stop();
      closeAssistantWindow();
      return;
    }
    if (step !== "start" || !thread) return;
    setAskedAt(null);
    if (mobileAssistantPipelines.selection() !== null) {
      page.current = phoneSteps.claimFloatingHost(HOST);
      if (!page.current) return setProblem("busy");
      setPipeline(true);
    }
    const refused = startAssistantCall({
      target: {
        kind: "global",
        environmentId: thread.environmentId,
        projectId: thread.projectId,
        projectTitle: thread.title,
        threadId: thread.id,
        title: thread.title,
        worktreePath: thread.worktreePath,
        lastError: thread.runtime?.lastError ?? null,
      },
      tools: {
        ...commands(thread, false, false),
        uiActions: {
          list: () =>
            lite
              ? []
              : [
                  {
                    id: "open_thread",
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- tool description for the live model
                    description: "Open T3 on a thread by its id or title",
                    value: "the thread's id, or its title (or part of it)",
                  },
                ],
          run: async (id, value) => {
            /* oxlint-disable t3code/no-untranslated-copy -- live model tool receipts */
            if (lite || id !== "open_thread") throw new Error("That is not available here.");
            const found = findLiveThread(value ?? "");
            open(found);
            return `Opened ${found.title}.`;
            /* oxlint-enable t3code/no-untranslated-copy */
          },
        },
      },
      screen: () => "Assistant over another app",
      open: () => open(thread),
      presentation: "bubble",
      lite,
      m,
    });
    if (refused) {
      releasePage();
      setProblem(refused);
      return;
    }
    vibrated.current = false;
    owns.current = live.getSnapshot().phase !== "idle";
    setFailed(!owns.current);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call starts when the connection, an external system, is there
  useEffect(() => {
    if (appActive && (step === "start" || step === "stop-dictation")) run();
  }, [appActive, step, run]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a press counts only for a while, however long the connection takes
  useEffect(() => {
    if (askedAt === null) return;
    const timer = setTimeout(() => setTooLate(true), askedAt + PRESS_LIMIT_MS - Date.now());
    return () => clearTimeout(timer);
  }, [askedAt]);

  const onCall = useStableCallback(() => {
    const now = live.getSnapshot();
    if (now.phase !== "idle") {
      if (!now.microphone || !owns.current || vibrated.current) return;
      vibrated.current = true;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      return;
    }
    releasePage();
    if (owns.current) {
      if (now.error === null) closeAssistantWindow();
      else setFailed(true);
    }
    owns.current = false;
  });
  const onPress = useStableCallback(() => {
    const at = takeAssistantPress();
    if (at !== null && live.getSnapshot().phase === "idle") ask(at);
  });
  const onBack = useStableCallback(() => {
    close();
    return true;
  });
  const onLeave = useStableCallback(() => {
    // The phone was locked or another app came up. T3 itself in front takes the call over.
    const handsOver = AppState.currentState === "active" && page.current === null;
    if (owns.current && !handsOver) live.hangUp();
    page.current?.();
    page.current = null;
    // This window has shown it, so T3 does not show it again.
    if (failed && live.getSnapshot().phase === "idle") live.dismissError();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the call, Android's gesture and its back button live outside React
  useLayoutEffect(() => {
    const stops = [live.subscribe(onCall), subscribeAssistantAgain(onPress)];
    const back = BackHandler.addEventListener("hardwareBackPress", onBack);
    // The press that opened the window waits until something here can answer it.
    onPress();
    return () => {
      for (const stop of stops) stop();
      back.remove();
      onLeave();
    };
  }, [live, onCall, onPress, onBack, onLeave]);

  const inCall = call !== null && phase !== "idle";
  const waiting = step === "wait" || step === "start" || step === "stop-dictation";
  const trouble = inCall
    ? error && errorText(error, call)
    : step === "offline"
      ? gt`You are offline. Connect to the internet and try again.`
      : step === "unavailable"
        ? ready
          ? null
          : assistantCallProblemText(thread ? "disconnected" : "unavailable", m)
        : waiting
          ? null
          : problem === "busy"
            ? gt`Another call or recording is using audio. Try again when it ends.`
            : problem
              ? assistantCallProblemText(problem, m)
              : failed && error && call
                ? errorText(error, call)
                : null;

  return (
    <View className="flex-1 items-center justify-end">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Close`}
        className="absolute inset-0"
        onPress={close}
      />
      <View
        accessibilityViewIsModal
        className="w-full max-w-md gap-4 rounded-t-3xl bg-sheet px-5 pt-5 shadow-md shadow-black/10"
        style={{ maxHeight: "80%", paddingBottom: insets.bottom + 20 }}
      >
        <View>
          <Text className="text-center text-base font-semibold text-foreground" numberOfLines={1}>
            {(inCall && call.owner.title) || gt`T3 Assistant`}
          </Text>
          {inCall ? (
            <Text className="text-center text-sm text-foreground-muted">
              {liveProviderNames[call.provider]}
            </Text>
          ) : null}
        </View>
        {inCall ? (
          <ScrollView
            className="shrink"
            contentContainerStyle={{ alignItems: "center", gap: 12 }}
            showsVerticalScrollIndicator={false}
          >
            <AssistantActivity
              call={call}
              phase={microphone ? "active" : phase}
              muted={muted}
              small
            />
            <DictationHint call={call} />
          </ScrollView>
        ) : waiting ? (
          <View className="items-center gap-3 py-4" accessibilityLiveRegion="polite">
            <AppActivityIndicator colorClassName="accent-icon-muted" />
            <Text className="text-center text-sm text-foreground-muted">{gt`Connecting...`}</Text>
          </View>
        ) : null}
        {trouble ? (
          <Text accessibilityRole="alert" className="text-center text-danger-foreground">
            {trouble}
          </Text>
        ) : null}
        {inCall && pipeline ? (
          <Text className="text-center text-sm text-foreground-muted">
            {gt`Opening it in T3 ends this call and keeps the chat.`}
          </Text>
        ) : null}
        {inCall ? (
          <View className="flex-row flex-wrap items-start justify-center gap-6">
            <CallButton
              label={muted ? gt`Unmute microphone` : gt`Mute microphone`}
              icon={muted ? "mic.slash" : "mic"}
              caption={muted ? gt`Unmute` : gt`Mute`}
              onPress={live.toggleMute}
            />
            <CallButton
              caption={gt`End`}
              label={gt`End call`}
              icon="phone.down.fill"
              end
              onPress={() => {
                live.hangUp();
                closeAssistantWindow();
              }}
            />
            <CallButton
              caption={gt`Open in T3`}
              label={gt`Continue this conversation in T3`}
              icon="bubble.left.and.bubble.right"
              onPress={() => openCall(call)}
            />
          </View>
        ) : waiting ? null : (
          <View className="flex-row flex-wrap items-center justify-center gap-3">
            <Button
              icon="mic"
              label={trouble ? gt`Try again` : gt`Talk`}
              tone="primary"
              onPress={() => ask(Date.now())}
            />
            {failed && error === "microphone_denied" ? (
              <Button label={gt`Open Settings`} onPress={() => void Linking.openSettings()} />
            ) : null}
            {thread ? <Button label={gt`Open in T3`} onPress={() => open(thread)} /> : null}
          </View>
        )}
      </View>
      <PhoneStepsPage floating={HOST} />
    </View>
  );
}

/** The assistant over another app, after Android's assistant gesture. */
export function AssistantSession() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <AppearancePreferencesProvider>
        <I18nProvider>
          <SafeAreaProvider>
            <Session />
          </SafeAreaProvider>
        </I18nProvider>
      </AppearancePreferencesProvider>
    </RegistryContext.Provider>
  );
}
