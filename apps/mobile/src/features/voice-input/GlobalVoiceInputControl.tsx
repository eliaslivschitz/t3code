import {
  assistantActivity,
  assistantActionLabel,
  isFloatingDictation,
} from "@t3tools/client-runtime/voice-input";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Linking, Platform, Pressable, useWindowDimensions, View } from "react-native";
import Animated, {
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Toast } from "../../components/ui/Toast";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { CompactVoiceWaveform, ComposerDictationError } from "./ComposerDictationControl";
import { threadPicture } from "./liveDuplexAudio";
import { LIVE_CALL_PRESENTER, liveCallSession } from "./geminiLiveMobileSession";
import { LiveCallPill } from "./LiveCallPill";
import { PhoneStepsPage } from "./PhoneStepsPage";
import { QuickDictationFlow, QuickDictationPill, useQuickDictation } from "./QuickDictationPill";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { resolveVoiceComposerPresentation } from "./voiceInputPresentation";

const PILL_HEIGHT = 36;
const ERROR_MAX_WIDTH = 280;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

function AssistantNotice() {
  const activity = useSyncExternalStore(assistantActivity.subscribe, assistantActivity.get);
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  if (!activity) return null;
  return (
    <Animated.View
      key={activity.action}
      entering={ENTERING}
      pointerEvents="none"
      className="absolute inset-x-3 items-center"
      style={{ top: insets.top + 8 }}
    >
      <View
        className="flex-row items-center gap-2 rounded-full border border-primary bg-card px-3 py-2 shadow-md"
        accessibilityLiveRegion="polite"
      >
        <SymbolView name="robot" size={18} tintColorClassName="accent-primary" type="monochrome" />
        <Text className="font-t3-bold text-xs text-primary">{gt`T3 Assistant`}</Text>
        <Text className="shrink text-xs text-foreground" numberOfLines={1}>
          {assistantActionLabel(activity.action, m)}
        </Text>
      </View>
    </Animated.View>
  );
}

const MICROPHONE_LIST = "SettingsVoiceAdvanced";
const subscribeRoute = (listener: () => void) => rootNavigationRef.addListener("state", listener);
const currentRoute = () =>
  rootNavigationRef.isReady() ? rootNavigationRef.getCurrentRoute()?.name : undefined;
/** T3 Lite has no such list. */
const hasMicrophoneList = () =>
  rootNavigationRef.isReady() &&
  rootNavigationRef.getRootState()?.routeNames.includes(MICROPHONE_LIST) === true;

/** Over every screen, because a dictation goes on in all of them. */
function SilentMicrophoneNotice(props: { readonly onReopen: (() => void) | undefined }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const [dismissed, setDismissed] = useState(false);
  // The list has to be free to use, and Try again is back after it.
  const choosing = useSyncExternalStore(subscribeRoute, currentRoute) === MICROPHONE_LIST;
  if (dismissed || choosing) return null;
  const offersList = props.onReopen !== undefined && hasMicrophoneList();
  return (
    <Animated.View
      entering={ENTERING}
      pointerEvents="box-none"
      className="absolute inset-x-3"
      style={{ top: insets.top + 8 }}
    >
      <Toast
        tone="warning"
        message={gt`Your microphone sends no sound`}
        description={gt`What you already said is kept. Check that the microphone is on and not muted.`}
        onDismiss={() => setDismissed(true)}
        expanded={offersList}
        {...(props.onReopen ? { action: { label: gt`Try again`, onPress: props.onReopen } } : {})}
      >
        {offersList ? (
          <Button
            label={gt`Choose microphone`}
            tone="text"
            size="compact"
            onPress={() => rootNavigationRef.navigate(MICROPHONE_LIST)}
          />
        ) : null}
      </Toast>
    </Animated.View>
  );
}

export function GlobalVoiceInputControl(props: { readonly children: ReactNode }) {
  const reveal = useSharedValue(1);
  const screenStyle = useAnimatedStyle(() => ({
    opacity: 0.85 + reveal.value * 0.15,
    transform: [{ translateY: (1 - reveal.value) * 8 }],
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tab changes can reuse the same native route without a push animation
  useEffect(
    () =>
      assistantActivity.subscribe(() => {
        const action = assistantActivity.get()?.action;
        if (!action?.startsWith("open_") && action !== "new_thread_in_project") return;
        reveal.set(0);
        reveal.set(withTiming(1, { duration: 200, reduceMotion: ReduceMotion.System }));
      }),
    [reveal],
  );
  const voice = useGlobalVoiceInput();
  const resolveMessage = useMessages();
  const session = liveCallSession();
  const { call, phase, presentation } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
  );
  const quick = useQuickDictation();
  // Once Review or the draft's own composer shows the recording, that composer controls it.
  const quickShown =
    (quick.delivery !== null && !voice.focusedOwners.has(quick.delivery.ownerKey)) ||
    quick.sent !== null;
  const dictation =
    voice.ownerKey !== quick.delivery?.ownerKey &&
    !isFloatingDictation(voice.ownerKey) &&
    resolveVoiceComposerPresentation(voice.state, resolveMessage).statusLabel !== null &&
    !voice.ownerFocused;
  const liveCall =
    call !== null && (presentation !== "chat" || !voice.focusedOwners.has(LIVE_CALL_PRESENTER));
  // Only one of the two can hold the microphone. An error left by the other one waits.
  const pill =
    liveCall && (phase !== "idle" || !dictation) ? (
      <LiveCallPill />
    ) : quickShown && (quick.phase !== "idle" || !dictation) ? (
      <QuickDictationPill />
    ) : dictation ? (
      <EdgeDictationPill />
    ) : null;
  return (
    <>
      <Animated.View className="flex-1" style={screenStyle}>
        {props.children}
      </Animated.View>
      <PhoneStepsPage />
      <QuickDictationFlow />
      <AssistantNotice />
      {voice.silentMicrophone ? <SilentMicrophoneNotice onReopen={voice.reopenMicrophone} /> : null}
      {pill && Platform.OS === "ios" ? <FullWindowOverlay>{pill}</FullWindowOverlay> : pill}
    </>
  );
}

/**
 * While the draft being dictated into is off screen: its level and Stop, or a spinner while the
 * transcript is on its way. Tapping the level returns to the draft. An error names the draft and
 * offers retry and dismiss.
 */
function EdgeDictationPill() {
  const voice = useGlobalVoiceInput();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { fabClearance } = useAndroidControlSizing();
  const gt = useGT();
  const resolveMessage = useMessages();
  const [takingPicture, setTakingPicture] = useState(false);
  const holding = useRef(false);
  const takePicture = async (held: boolean) => {
    if (takingPicture) return;
    holding.current = held;
    setTakingPicture(true);
    // The pill is out of the picture two frames later. It stays mounted, so a hold goes on.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await threadPicture.take(held);
    setTakingPicture(false);
    // The finger can be up before the picture began.
    if (held && !holding.current) threadPicture.release();
  };
  const presentation = resolveVoiceComposerPresentation(
    voice.state,
    resolveMessage,
    voice.rawAudio,
  );
  const phase = voice.state.phase;
  const isError = phase === "error";
  const openSettings = isError && voice.state.errorAction === "settings";
  const label = voice.label ?? gt({ context: "noun, the draft being dictated into" })`Draft`;

  const bottom =
    Platform.OS === "android"
      ? insets.bottom + fabClearance + 16
      : Math.max(insets.bottom, 12) + IOS_BOTTOM_CHROME_CLEARANCE;

  if (isError && voice.state.errorCode === "no-speech") {
    return (
      <View pointerEvents="none" className="absolute inset-x-4 items-center" style={{ bottom }}>
        <ComposerDictationError
          floating
          error={voice.state.error}
          code={voice.state.errorCode}
          onDismiss={voice.cancel}
        />
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      <Animated.View
        entering={ENTERING}
        className="absolute flex-row items-center gap-1 overflow-hidden rounded-l-full border border-r-0 border-border bg-card pl-1 pr-1.5 shadow-md shadow-black/10"
        style={{
          bottom,
          right: insets.right,
          height: PILL_HEIGHT,
          ...(takingPicture ? { opacity: 0 } : null),
          ...(isError
            ? { width: Math.min(width - insets.left - insets.right - 32, ERROR_MAX_WIDTH) }
            : null),
        }}
      >
        <Pressable
          accessibilityLabel={isError ? gt`Dismiss voice input error` : gt`Cancel dictation`}
          accessibilityRole="button"
          className="size-[30px] items-center justify-center active:opacity-70"
          onPress={voice.cancel}
        >
          <SymbolView
            name="xmark"
            size={13}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
        {isError ? (
          <>
            <Pressable
              accessibilityLabel={presentation.statusLabel ?? label}
              accessibilityRole="button"
              className="min-w-0 flex-1 justify-center self-stretch active:opacity-70"
              onPress={voice.openDraft}
            >
              <Text className="text-xs text-danger-foreground" numberOfLines={1}>
                {presentation.statusLabel}
              </Text>
            </Pressable>
            {voice.canRetry || openSettings ? (
              <Pressable
                accessibilityLabel={
                  openSettings
                    ? gt`Open microphone settings`
                    : voice.rawAudio
                      ? gt`Retry`
                      : gt`Retry dictation`
                }
                accessibilityRole="button"
                className="size-[30px] items-center justify-center active:opacity-70"
                onPress={() => {
                  if (!openSettings) {
                    void voice.session.retry();
                    return;
                  }
                  voice.cancel();
                  void Linking.openSettings();
                }}
              >
                <SymbolView name="mic" size={16} tintColorClassName="accent-icon" />
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            {/* The level is the whole face of the pill; the draft it records into is its label. */}
            <Pressable
              accessibilityLabel={label}
              accessibilityRole="button"
              className="h-[30px] justify-center px-2 active:opacity-70"
              hitSlop={{ top: 6, bottom: 6, left: 6 }}
              onPress={voice.openDraft}
            >
              <CompactVoiceWaveform audioLevels={voice.audioLevels} />
            </Pressable>
            {voice.takesPictures ? (
              <Pressable
                accessibilityLabel={gt`Take a screenshot`}
                accessibilityHint={gt`Hold it to say what the screenshot shows.`}
                accessibilityRole="button"
                className="size-[30px] items-center justify-center active:opacity-70"
                onPress={() => void takePicture(false)}
                onLongPress={() => void takePicture(true)}
                onPressOut={() => {
                  holding.current = false;
                  threadPicture.release();
                }}
              >
                <SymbolView name="camera" size={15} tintColorClassName="accent-icon" />
              </Pressable>
            ) : null}
            {phase === "recording" ? (
              <Pressable
                accessibilityLabel={gt`Stop voice input`}
                accessibilityRole="button"
                className="size-[30px] items-center justify-center active:opacity-70"
                onPress={voice.stop}
              >
                <SymbolView name="stop.fill" size={14} tintColorClassName="accent-icon" />
              </Pressable>
            ) : (
              <View
                accessibilityLabel={presentation.statusLabel ?? undefined}
                className="size-[30px] items-center justify-center"
              >
                <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              </View>
            )}
          </>
        )}
      </Animated.View>
    </View>
  );
}
