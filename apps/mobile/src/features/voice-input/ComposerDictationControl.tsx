import type { VoiceInputErrorCode, VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { dictationPipelineLabel } from "@t3tools/client-runtime/voice-input/voice-menu";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { memo, use, useEffect, useRef, useState, useSyncExternalStore, type Ref } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  View,
  type LayoutChangeEvent,
  type ViewInstance,
} from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { ComposerSurface } from "../../components/ComposerSurface";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { hasStudio, openStudioAt } from "../studio/openStudio";
import {
  DictationPipelinesList,
  DictationPipelineTrouble,
  useDictationPipelines,
} from "./DictationPipelinesList";
import { phoneSteps } from "./phoneSteps";
import {
  PopupChoiceRow,
  PopupDivider,
  PopupMoreRow,
  PopupRow,
  PopupSectionLabel,
  VoiceButtonPopup,
  type VoicePopupAnchor,
} from "./VoiceButtonPopup";
import { hasEnvironmentVoiceCapture } from "./voiceDestination";
import { VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { voiceInputAtom } from "./VoiceInputProvider";

const WAVEFORM_BAR_HEIGHT = 32;
const WAVEFORM_MIN_BAR_HEIGHT = 2;
const WAVEFORM_BAR_SPACING = 5;
const WAVEFORM_TIMING = {
  duration: 100,
  easing: Easing.out(Easing.quad),
  reduceMotion: ReduceMotion.System,
} as const;

const WaveformBar = memo(function WaveformBar(props: {
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
  readonly sampleIndex: number;
  readonly height?: number;
}) {
  const { audioLevels, sampleIndex } = props;
  const height = props.height ?? WAVEFORM_BAR_HEIGHT;
  const animatedStyle = useAnimatedStyle(() => {
    const level = audioLevels.value[sampleIndex] ?? 0;
    return {
      opacity: withTiming(0.22 + level * 0.78, WAVEFORM_TIMING),
      transform: [
        {
          scaleY: withTiming(
            (WAVEFORM_MIN_BAR_HEIGHT + level * (height - WAVEFORM_MIN_BAR_HEIGHT)) / height,
            WAVEFORM_TIMING,
          ),
        },
      ],
    };
  });

  return (
    <Animated.View
      className="w-0.5 rounded-full bg-foreground"
      style={[{ height }, animatedStyle]}
    />
  );
});

const COMPACT_WAVEFORM_BAR_COUNT = 8;
const COMPACT_WAVEFORM_BAR_HEIGHT = 14;

export const CompactVoiceWaveform = memo(function CompactVoiceWaveform(props: {
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row items-center gap-0.5"
      style={{ height: COMPACT_WAVEFORM_BAR_HEIGHT }}
    >
      {Array.from({ length: COMPACT_WAVEFORM_BAR_COUNT }, (_, index) => (
        <WaveformBar
          key={index}
          audioLevels={props.audioLevels}
          height={COMPACT_WAVEFORM_BAR_HEIGHT}
          sampleIndex={VOICE_WAVEFORM_SAMPLE_COUNT - COMPACT_WAVEFORM_BAR_COUNT + index}
        />
      ))}
    </View>
  );
});

export const VoiceWaveform = memo(function VoiceWaveform(props: {
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
  readonly height?: number;
}) {
  const height = Math.max(
    WAVEFORM_MIN_BAR_HEIGHT,
    Math.min(WAVEFORM_BAR_HEIGHT, props.height ?? WAVEFORM_BAR_HEIGHT),
  );
  const [barCount, setBarCount] = useState(0);
  const handleLayout = (event: LayoutChangeEvent) => {
    setBarCount(
      Math.max(
        1,
        Math.min(
          VOICE_WAVEFORM_SAMPLE_COUNT,
          Math.floor(event.nativeEvent.layout.width / WAVEFORM_BAR_SPACING),
        ),
      ),
    );
  };

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="min-w-0 flex-1 flex-row items-center justify-between overflow-hidden"
      style={{ height }}
      onLayout={handleLayout}
    >
      {Array.from({ length: barCount }, (_, index) => (
        <WaveformBar
          key={index}
          audioLevels={props.audioLevels}
          height={height}
          sampleIndex={VOICE_WAVEFORM_SAMPLE_COUNT - barCount + index}
        />
      ))}
    </View>
  );
});

const LEVEL_PILL_WIDTH = 160;
const LEVEL_PILL_BAR_HEIGHT = 20;

export function ComposerDictationLevelPill(props: {
  readonly audioLevels: SharedValue<ReadonlyArray<number>>;
}) {
  return (
    <View pointerEvents="none" className="items-center gap-1">
      <PhoneModelsNotice />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <ComposerSurface
          animateLayout={false}
          style={{ borderRadius: 18, borderCurve: "circular", paddingHorizontal: 12 }}
        >
          <View className="h-9 flex-row items-center" style={{ width: LEVEL_PILL_WIDTH }}>
            <VoiceWaveform audioLevels={props.audioLevels} height={LEVEL_PILL_BAR_HEIGHT} />
          </View>
        </ComposerSurface>
      </View>
    </View>
  );
}

/** Why no words come yet: the first dictation on this phone waits for its models. */
function PhoneModelsNotice() {
  const { loading } = useSyncExternalStore(phoneSteps.subscribe, phoneSteps.getSnapshot);
  if (loading === null) return null;
  const percent = Math.floor(loading * 100);
  return (
    <View className="rounded-full border border-border bg-card px-3 py-1">
      <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">
        <T>
          Downloading the speech models, <Var>{percent}</Var>%. You can keep talking.
        </T>
      </Text>
    </View>
  );
}

function VoiceActionButton(props: {
  readonly buttonRef?: Ref<ViewInstance> | undefined;
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly disabled?: boolean;
  readonly icon: AppSymbolName;
  readonly variant?: "ghost" | "secondary";
  readonly loading?: boolean;
  /** Keeps the icon while `loading` has not lasted long enough to show a spinner. */
  readonly holdsIcon?: boolean;
  readonly onPress: () => void;
  readonly onCancel?: (() => void) | undefined;
  /** What holding the button does while there is nothing to cancel. */
  readonly onChoose?: (() => void) | undefined;
}) {
  // Destructured: `ref={props.buttonRef}` makes React Compiler take all of `props` for a ref.
  const { buttonRef } = props;
  const { scale } = useAndroidControlSizing();
  const gt = useGT();
  const loading = props.loading === true;
  const touchIcon = useRef<AppSymbolName | null>(null);
  const longPressed = useRef(false);
  const secondary = props.variant === "secondary";
  const iconSize = Math.round(
    (props.size === "large" ? (secondary ? 20 : 24) : secondary ? 16 : 20) * scale,
  );
  const circleSize = Math.round((props.size === "large" ? 44 : 30) * scale);
  const longPressAction = props.onCancel ?? props.onChoose;

  return (
    <Pressable
      ref={buttonRef}
      collapsable={false}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: props.loading, disabled: props.disabled && !loading }}
      className={cn(
        "size-[44px] shrink-0 items-center justify-center",
        !props.disabled && "active:opacity-70",
      )}
      accessibilityActions={
        props.onCancel
          ? [{ name: "cancel", label: gt`Cancel dictation` }]
          : props.onChoose
            ? [{ name: "choose", label: gt`Dictation options` }]
            : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "cancel") props.onCancel?.();
        else if (event.nativeEvent.actionName === "choose") props.onChoose?.();
      }}
      onPressIn={() => {
        longPressed.current = false;
      }}
      onLongPress={
        longPressAction
          ? () => {
              longPressed.current = true;
              longPressAction();
            }
          : undefined
      }
      disabled={props.disabled && !loading}
      onTouchStart={() => {
        longPressed.current = false;
        touchIcon.current = props.disabled ? null : props.icon;
      }}
      onPress={(event) => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        // Keep the native button focused, but never let a cancelled Stop gesture start the mic.
        if (typeof event.nativeEvent.identifier === "number" && touchIcon.current !== props.icon)
          return;
        if (!props.disabled) props.onPress();
      }}
      style={{ opacity: props.disabled && !props.loading ? 0.4 : 1 }}
    >
      {props.loading && !props.holdsIcon ? (
        <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
      ) : (
        <View
          style={{ width: circleSize, height: circleSize }}
          className={cn(
            "items-center justify-center rounded-full",
            secondary && "border border-secondary-border bg-secondary",
          )}
        >
          <SymbolView
            name={props.icon}
            size={iconSize}
            tintColorClassName={secondary ? "accent-secondary-foreground" : "accent-icon"}
            type="monochrome"
          />
        </View>
      )}
    </Pressable>
  );
}

/**
 * What a failed dictation has to say. Silence is not a failure: it is a quiet note that clears
 * itself. `floating` gives the row its own surface for use above the composer, so it adds no height.
 */
export function ComposerDictationError(props: {
  readonly error: string | null;
  readonly code?: VoiceInputErrorCode | undefined;
  readonly floating?: boolean;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const heardNothing = props.error !== null && props.code === "no-speech";
  const { session } = useAtomValue(voiceInputAtom);
  const note = heardNothing ? props.error : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify the session and VoiceOver when the note first becomes visible
  useEffect(() => {
    if (note === null || !session.showSilenceNote()) return;
    // Live regions reach TalkBack; VoiceOver needs an explicit announcement.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(note);
  }, [note, session]);
  if (!props.error) return null;
  return (
    <View
      className={cn(
        "min-w-0 flex-row items-center gap-2 px-4 py-3",
        props.floating && "rounded-3xl border border-border bg-card",
      )}
    >
      <Text
        accessibilityLiveRegion="polite"
        accessibilityRole={heardNothing ? undefined : "alert"}
        className={cn(
          "min-w-0 flex-1 text-sm",
          heardNothing ? "text-foreground-muted" : "text-danger-foreground",
        )}
      >
        {props.error}
      </Text>
      {heardNothing ? null : (
        <Pressable
          accessibilityLabel={gt`Dismiss voice input error`}
          accessibilityRole="button"
          className="size-7 items-center justify-center active:opacity-70"
          hitSlop={8}
          onPress={props.onDismiss}
        >
          <SymbolView
            name="xmark"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      )}
    </View>
  );
}

const hasVoiceSettings = () =>
  rootNavigationRef.isReady() &&
  rootNavigationRef.getRootState()?.routeNames.includes("SettingsVoice") === true;

function DictationButtonPopup(props: {
  readonly anchor: VoicePopupAnchor;
  readonly rawAudio?: boolean | undefined;
  readonly onQuietStart?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const closeInspectorSheet = use(InspectorSheetContext);
  const pipelines = useDictationPipelines();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const savingOutput = useRef(false);
  const [outputSaving, setOutputSaving] = useState(false);
  const rawAudioEnabled =
    AsyncResult.isSuccess(preferences) && preferences.value.rawAudioEnabled === true;
  const offersRawAudio = props.rawAudio !== undefined && hasEnvironmentVoiceCapture;
  const canQuietStart = Boolean(props.onQuietStart && pipelines.offersQuietStart);
  const outputLocked = outputSaving || !AsyncResult.isSuccess(preferences) || preferences.waiting;

  const chooseOutput = async (nextRawAudio: boolean) => {
    if (savingOutput.current) return;
    savingOutput.current = true;
    setOutputSaving(true);
    await savePreferences({ rawAudioEnabled: nextRawAudio });
    savingOutput.current = false;
    setOutputSaving(false);
  };

  const navigateOut = (close: () => void, go: () => void) => {
    close();
    Keyboard.dismiss();
    if (closeInspectorSheet) closeInspectorSheet(go);
    else go();
  };

  return (
    <VoiceButtonPopup
      anchor={props.anchor}
      title={gt`Dictation`}
      expandedTitle={gt`Dictation pipeline`}
      onClose={props.onClose}
      renderMain={(controls) => (
        <>
          {offersRawAudio ? (
            <>
              <PopupSectionLabel>{gt`Output`}</PopupSectionLabel>
              <PopupChoiceRow
                icon="textformat"
                label={gt`Text`}
                selected={!rawAudioEnabled}
                disabled={outputLocked}
                onPress={() => void chooseOutput(false)}
              />
              <PopupChoiceRow
                icon="mic"
                label={gt`Audio recording`}
                selected={rawAudioEnabled}
                disabled={outputLocked}
                onPress={() => void chooseOutput(true)}
              />
              <PopupDivider />
            </>
          ) : null}
          {canQuietStart ? (
            <>
              <PopupRow
                icon="timer"
                label={gt`Send after 2 seconds of silence`}
                disabled={
                  pipelines.view.choosing !== undefined || (offersRawAudio && rawAudioEnabled)
                }
                onPress={() => {
                  controls.close();
                  props.onQuietStart?.();
                }}
              />
              <PopupDivider />
            </>
          ) : null}
          <PopupMoreRow
            icon="waveform"
            label={gt`Dictation pipeline`}
            description={dictationPipelineLabel(pipelines.view, messages)}
            onPress={controls.openMore}
          />
          {hasVoiceSettings() ? (
            <>
              <PopupDivider />
              <PopupRow
                icon="gearshape"
                label={gt`Dictation settings`}
                onPress={() =>
                  navigateOut(controls.close, () => rootNavigationRef.navigate("SettingsVoice"))
                }
              />
            </>
          ) : null}
        </>
      )}
      renderMore={(controls) => (
        <DictationPipelinesList state={pipelines} onChosen={controls.close} />
      )}
      renderMoreFooter={(controls) => (
        <DictationPipelineTrouble
          view={pipelines.view}
          onRepair={
            hasStudio()
              ? (place) => navigateOut(controls.close, () => openStudioAt(place))
              : undefined
          }
        />
      )}
    />
  );
}

/**
 * Single-slot dictation button: mic when idle or errored, stop while recording,
 * and a non-tappable spinner while preparing or finishing. A preparing or transcribing phase too
 * brief for the spinner keeps the icon before it.
 */
export function ComposerDictationButton(props: {
  readonly size?: "regular" | "large";
  readonly state: VoiceInputState;
  readonly statusLabel: string | null;
  readonly rawAudio?: boolean;
  readonly isAvailable: boolean;
  readonly disabled?: boolean;
  readonly onStart: () => void;
  readonly onQuietStart?: (() => void) | undefined;
  readonly onStop: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const closeInspectorSheet = use(InspectorSheetContext);
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const buttonRef = useRef<ViewInstance>(null);
  const [popupAnchor, setPopupAnchor] = useState<VoicePopupAnchor | null>(null);
  const phase = props.state.phase;
  const pending = phase === "preparing" || phase === "transcribing";
  const shownPending = useDelayedStatus(phase, pending ? phase : null);
  // Sending while live dictation prepares goes to transcribing without recording first, so the
  // phase alone cannot tell which icon was up.
  const [lastIcon, setLastIcon] = useState<"mic" | "stop.fill">("mic");
  const icon =
    phase === "recording" ? "stop.fill" : phase === "idle" || phase === "error" ? "mic" : lastIcon;
  if (icon !== lastIcon) setLastIcon(icon);
  if (!props.isAvailable) {
    if (phase !== "error" || props.state.errorCode === "no-speech") return null;
    const openVoice = () => navigation.navigate("SettingsVoice");
    return (
      <VoiceActionButton
        size={props.size}
        accessibilityLabel={gt`Voice`}
        icon="gearshape"
        onPress={closeInspectorSheet ? () => closeInspectorSheet(openVoice) : openVoice}
      />
    );
  }

  const openSettings = phase === "error" && props.state.errorAction === "settings";
  const busy = pending || phase === "post-processing";
  const recording = phase === "recording";

  const openPopup = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    buttonRef.current?.measureInWindow((x, y, width, height) => {
      if (width === 0 && height === 0) return;
      setPopupAnchor({ x, y, width, height, keyboardWasVisible: keyboardVisible });
    });
  };

  const button = (
    <VoiceActionButton
      buttonRef={buttonRef}
      size={props.size}
      accessibilityLabel={
        busy
          ? (props.statusLabel ?? gt`Preparing voice input`)
          : recording
            ? gt`Stop voice input`
            : openSettings
              ? gt`Open microphone settings`
              : props.rawAudio
                ? gt`Raw audio`
                : gt`Start dictation`
      }
      disabled={busy || (!recording && props.disabled)}
      icon={icon}
      variant={recording ? "secondary" : "ghost"}
      loading={busy}
      holdsIcon={pending && shownPending === null}
      onCancel={busy || recording ? props.onCancel : undefined}
      onChoose={busy || recording ? undefined : openPopup}
      onPress={
        recording
          ? props.onStop
          : openSettings
            ? () => {
                props.onCancel();
                void Linking.openSettings();
              }
            : props.onStart
      }
    />
  );
  return (
    <>
      {button}
      {popupAnchor ? (
        <DictationButtonPopup
          anchor={popupAnchor}
          rawAudio={props.rawAudio}
          onQuietStart={props.onQuietStart}
          onClose={() => setPopupAnchor(null)}
        />
      ) : null}
    </>
  );
}
