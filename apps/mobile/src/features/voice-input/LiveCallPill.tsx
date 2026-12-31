import {
  liveCallFailureText,
  liveCaptionStatus,
  liveCaptionStatusText,
  liveProviderNames,
  type LiveLevels,
} from "@t3tools/client-runtime/voice-input";
import { textDirection, withTextDirectionMark } from "@t3tools/shared/textDirection";
import { useGT, useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { Modal, ScrollView, Platform, Pressable, useWindowDimensions, View } from "react-native";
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
  type GeminiLiveSnapshot,
  type GeminiLiveError,
  type GeminiLivePhase,
  type LiveCall,
} from "./geminiLiveMobileSession";

const MAX_WIDTH = 280;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);

export function AssistantWave({
  size,
  user = 0,
  model = 0,
}: {
  readonly size: number;
  readonly user?: number;
  readonly model?: number;
}) {
  const reduced = useReducedMotion();
  const level = reduced ? 0 : Math.max(user, model);
  return (
    <View
      className="flex-row items-center justify-center"
      style={{ width: size, height: size, gap: size * 0.08 }}
    >
      {[0.28, 0.57, 0.94, 0.7, 0.38].map((height, index) => (
        <Animated.View
          key={height}
          className="rounded-full bg-primary-foreground"
          style={{
            width: size * 0.12,
            height: size,
            transform: [
              { scaleY: height + level * (index % 2 === 0 ? 1 - height : -height * 0.55) },
            ],
            transitionProperty: "transform",
            transitionDuration: reduced ? 0 : 110,
          }}
        />
      ))}
    </View>
  );
}

export function LiveCallOrb(props: {
  readonly phase: GeminiLivePhase;
  readonly levels: LiveLevels;
}) {
  const { levels } = props;
  const { user, model } = useSyncExternalStore(levels.subscribe, levels.get);
  if (props.phase === "connecting")
    return <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />;
  return (
    <View className="size-7 items-center justify-center rounded-full bg-primary">
      <AssistantWave size={17} user={user} model={model} />
    </View>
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
      className="size-10 shrink-0 items-center justify-center active:opacity-70"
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

export function AssistantActivity({
  call,
  phase,
  muted,
  small = false,
}: Pick<GeminiLiveSnapshot, "phase" | "muted"> & {
  readonly call: LiveCall;
  readonly small?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const captions = useSyncExternalStore(call.activity.subscribe, call.activity.get);
  const { user, model } = useSyncExternalStore(call.levels.subscribe, call.levels.get);
  const { height } = useWindowDimensions();
  const compact = small || height < 600;
  const direction = textDirection(captions.text);
  const state = liveCaptionStatus(captions);
  const detail = liveCaptionStatusText(state, resolve);
  const status =
    captions.held || state?.kind === "reconnecting"
      ? detail
      : phase === "connecting"
        ? gt`Connecting...`
        : model > 0
          ? gt`Speaking`
          : muted
            ? gt`Microphone muted`
            : user > 0.15
              ? gt`Listening`
              : state?.kind === "working" || captions.speaker === "user"
                ? gt`Thinking`
                : gt`Listening`;
  return (
    <View className="w-full max-w-md items-center gap-4 px-5">
      {compact ? (
        <View className="size-16 items-center justify-center rounded-full bg-primary">
          <AssistantWave size={42} user={user} model={model} />
        </View>
      ) : (
        <View className="size-48 items-center justify-center rounded-full bg-primary/10">
          <View className="size-40 items-center justify-center rounded-full bg-primary/20">
            <View
              className="size-32 items-center justify-center rounded-full bg-primary"
              style={model > 0 ? { backgroundColor: "#7741cb" } : undefined}
            >
              <AssistantWave size={78} user={user} model={model} />
            </View>
          </View>
        </View>
      )}
      <Text className="text-center text-2xl font-semibold text-foreground">{status}</Text>
      {detail && detail !== status ? (
        <Text className="text-center text-sm text-foreground-muted">{detail}</Text>
      ) : null}
      {captions.text ? (
        <View className="w-full gap-1 rounded-3xl bg-card p-5">
          <Text className="text-xs font-medium text-foreground-muted">
            {captions.speaker === "user" ? gt`You` : liveProviderNames[call.provider]}
          </Text>
          <Text
            className="text-lg text-foreground"
            style={{ direction, writingDirection: direction ?? "auto" }}
          >
            {withTextDirectionMark(captions.text)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function CallButton(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly end?: boolean;
  readonly caption?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      className="items-center gap-1 active:opacity-70"
    >
      <View
        className={cn(
          "size-14 items-center justify-center rounded-full",
          props.end ? "bg-danger" : "bg-subtle-strong",
        )}
      >
        <SymbolView
          name={props.icon}
          size={24}
          tintColorClassName={props.end ? "accent-danger-foreground" : "accent-icon"}
          type="monochrome"
        />
      </View>
      {props.caption ? (
        <Text className="text-center text-xs text-foreground">{props.caption}</Text>
      ) : null}
    </Pressable>
  );
}

/** While the composer a call began in is off screen: the call, the way back to it, and hang up. */
export function LiveCallPill() {
  const session = liveCallSession();
  const { phase, visual, error, call, presentation, muted } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
  );
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { fabClearance } = useAndroidControlSizing();
  const gt = useGT();
  const errorText = useLiveCallErrorText();
  if (!call) return null;
  const provider = liveProviderNames[call.provider];
  const failed = phase === "idle" && error !== null;
  const showChat = () => session.present("chat");
  if (presentation === "full") {
    const minimize = () => session.present("bubble");
    return (
      <Modal animationType="fade" onRequestClose={minimize} statusBarTranslucent>
        <View
          className="flex-1 bg-screen"
          style={{
            paddingTop: insets.top + 8,
            paddingBottom: Math.max(16, insets.bottom),
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
        >
          <View className="flex-row items-center gap-3 px-4">
            <CallButton label={gt`Minimize call`} icon="chevron.down" onPress={minimize} />
            <View className="flex-1 items-center">
              <Text className="text-base font-semibold text-foreground" numberOfLines={1}>
                {call.owner.title}
              </Text>
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {provider}
              </Text>
            </View>
            <CallButton
              label={gt`Open thread`}
              icon="bubble.left.and.bubble.right"
              onPress={showChat}
            />
          </View>
          <ScrollView
            contentContainerStyle={{
              flexGrow: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingVertical: 18,
            }}
          >
            <AssistantActivity call={call} phase={phase} muted={muted} />
            {error && (
              <Text accessibilityRole="alert" className="p-3 text-danger-foreground">
                {errorText(error, call)}
              </Text>
            )}
          </ScrollView>
          <View className="flex-row flex-wrap items-center justify-center gap-4">
            <CallButton
              label={muted ? gt`Unmute microphone` : gt`Mute microphone`}
              icon={muted ? "mic.slash" : "mic"}
              caption={muted ? gt`Unmute` : gt`Mute`}
              onPress={session.toggleMute}
            />
            <CallButton
              caption={gt`End`}
              label={gt`End call`}
              icon="phone.down.fill"
              end
              onPress={session.hangUp}
            />
            <CallButton
              label={visual === "screen" ? gt`Stop sharing screen` : gt`Share T3 screen`}
              caption={visual === "screen" ? gt`Stop sharing` : gt`Share screen`}
              icon={visual === "screen" ? "eye" : "iphone"}
              onPress={() => {
                session.toggleScreenShare();
                if (visual !== "screen") minimize();
              }}
            />
          </View>
        </View>
      </Modal>
    );
  }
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
          accessibilityLabel={
            failed
              ? errorText(error, call)
              : call.owner.assistant
                ? gt`Expand call`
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
              : call.owner.assistant && !failed
                ? () => session.present("full")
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
                {muted && (
                  <Text className="text-xs text-foreground-muted">{gt`Microphone muted`}</Text>
                )}
              </View>
            </>
          )}
        </Pressable>
        {call.owner.assistant && !failed ? (
          <PillButton
            label={gt`Open thread`}
            icon="bubble.left.and.bubble.right"
            size={17}
            tint="accent-icon"
            onPress={showChat}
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
