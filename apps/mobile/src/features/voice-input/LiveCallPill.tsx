import {
  liveCallFailureText,
  liveProviderNames,
  type LiveLevels,
  type LiveCaptionsStore,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, ReduceMotion, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { openStudioAt } from "../studio/openStudio";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import {
  liveCallSession,
  type GeminiLiveError,
  type GeminiLivePhase,
  type LiveCall,
} from "./geminiLiveMobileSession";

const MAX_WIDTH = 280;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

/** The face of a call: a spinner until its line is up, then a shape that swells with each voice. */
export function LiveCallOrb(props: {
  readonly phase: GeminiLivePhase;
  readonly levels: LiveLevels;
}) {
  const { levels } = props;
  const { user, model } = useSyncExternalStore(levels.subscribe, levels.get);
  const reducedMotion = useReducedMotion();
  if (props.phase === "connecting")
    return <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />;
  const speaking = user > model ? "#387deb" : model > 0 ? "#a260e2" : null;
  return (
    <Animated.View
      className="size-4 bg-icon"
      style={{
        borderTopLeftRadius: 7,
        borderTopRightRadius: 10,
        borderBottomRightRadius: 7,
        borderBottomLeftRadius: 9,
        ...(speaking && { backgroundColor: speaking }),
        transform: [{ scale: 1 + 0.45 * Math.max(user, model) }],
        transitionProperty: "transform",
        transitionDuration: reducedMotion ? 0 : 120,
      }}
    />
  );
}

/** Why a call ended or could not do something, for its composer and for the pill. */
export function useLiveCallErrorText() {
  const gt = useGT();
  const m = useMessages();
  return (error: GeminiLiveError, call: Pick<LiveCall, "provider" | "machine">): string => {
    switch (error) {
      case "unsupported":
        return gt`Voice calling is unavailable on this device.`;
      case "microphone_denied":
        return gt`Allow microphone access in Settings to start a voice call.`;
      case "microphone_failed":
        return gt`Could not start the microphone.`;
      case "microphone_lost":
        return gt`The microphone disconnected.`;
      case "camera_denied":
        return gt`Allow camera access in Settings to share your camera.`;
      case "audio_busy":
        return gt`Another call or recording is using audio. Try again when it ends.`;
      case "screen_unavailable":
        return gt`Screen sharing is unavailable.`;
      case "image_failed":
        return gt`Could not send the image.`;
      default:
        return liveCallFailureText(error, call, m);
    }
  };
}

function PillButton(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly size: number;
  readonly tint: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.label}
      accessibilityRole="button"
      className="size-[30px] shrink-0 items-center justify-center active:opacity-70"
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={props.size}
        tintColorClassName={props.tint}
        type="monochrome"
      />
    </Pressable>
  );
}

function AssistantCaptions({ store }: { readonly store: LiveCaptionsStore }) {
  const { text } = useSyncExternalStore(store.subscribe, store.get);
  if (!text) return null;
  return (
    <Text
      numberOfLines={3}
      className="text-sm text-foreground"
      style={{ writingDirection: "auto" }}
    >
      {text}
    </Text>
  );
}

/** While the composer a call began in is off screen: the call, the way back to it, and hang up. */
export function LiveCallPill() {
  const session = liveCallSession();
  const { phase, visual, error, call } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
  );
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { fabClearance } = useAndroidControlSizing();
  const gt = useGT();
  const errorText = useLiveCallErrorText();
  const [expanded, setExpanded] = useState(false);
  if (!call) return null;
  const provider = liveProviderNames[call.provider];
  const failed = phase === "idle" && error !== null;
  return (
    <View pointerEvents="box-none" className="absolute inset-0">
      <Animated.View
        entering={ENTERING}
        accessibilityLiveRegion="polite"
        className="absolute min-h-9 flex-row items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-card py-0.5 pl-1.5 pr-1.5 shadow-md shadow-black/10"
        style={{
          bottom:
            Platform.OS === "android"
              ? insets.bottom + fabClearance + 16
              : Math.max(insets.bottom, 12) + IOS_BOTTOM_CHROME_CLEARANCE,
          right: insets.right,
          maxWidth: Math.min(width - insets.left - insets.right - 32, MAX_WIDTH),
        }}
      >
        <Pressable
          accessibilityState={call.owner.assistant ? { expanded } : undefined}
          accessibilityLabel={
            failed
              ? errorText(error, call)
              : call.owner.assistant
                ? gt`T3 Assistant`
                : `${gt`Back to the ${{ provider }} call`}: ${call.owner.title}`
          }
          accessibilityRole="button"
          className="min-h-[30px] min-w-0 shrink flex-row items-center gap-2 px-1.5 active:opacity-70"
          hitSlop={{ top: 6, bottom: 6 }}
          onPress={
            error === "pipeline"
              ? () => {
                  session.dismissError();
                  openStudioAt({ feature: "assistant", at: "select" });
                }
              : call.owner.assistant
                ? () => setExpanded((visible) => !visible)
                : call.owner.open
          }
        >
          {failed ? (
            <Text
              accessibilityRole="alert"
              className={cn(
                "min-w-0 shrink py-1 text-xs",
                error === "quiet" ? "text-foreground" : "text-danger-foreground",
              )}
              numberOfLines={4}
            >
              {errorText(error, call)}
            </Text>
          ) : (
            <>
              <LiveCallOrb phase={phase} levels={call.levels} />
              <View className="min-w-0 shrink gap-0.5">
                <Text className="text-xs text-foreground" numberOfLines={1}>
                  {call.owner.title}
                </Text>
                {call.owner.assistant && expanded ? (
                  <>
                    <Text className="text-xs text-foreground-muted">{provider}</Text>
                    {call.captions && <AssistantCaptions store={call.captions} />}
                  </>
                ) : null}
              </View>
            </>
          )}
        </Pressable>
        {call.owner.assistant && expanded && !failed ? (
          <PillButton
            label={gt`Open thread`}
            icon="bubble.left.and.bubble.right"
            size={17}
            tint="accent-icon"
            onPress={call.owner.open}
          />
        ) : null}
        {visual === "screen" ? (
          <PillButton
            label={gt`Stop sharing screen`}
            icon="eye"
            size={17}
            tint="accent-icon"
            onPress={session.toggleScreenShare}
          />
        ) : null}
        {failed ? (
          <PillButton
            label={gt`Dismiss`}
            icon="xmark"
            size={13}
            tint="accent-icon-muted"
            onPress={session.dismissError}
          />
        ) : (
          <PillButton
            label={gt`End ${{ provider }} call`}
            icon="phone.down.fill"
            size={17}
            tint="accent-danger-foreground"
            onPress={session.hangUp}
          />
        )}
      </Animated.View>
    </View>
  );
}
