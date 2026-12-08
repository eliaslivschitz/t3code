import {
  liveCaptionStatus,
  liveProviderNames,
  type LiveCaptionsStore,
} from "@t3tools/client-runtime/voice-input";
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import type { ReactNode } from "react";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { CameraView } from "expo-camera";
import { File } from "expo-file-system";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, View } from "react-native";

import { mobileLiveNotebook } from "./geminiLiveNotebook";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { environmentSession } from "../../state/session";
import {
  createGeminiLiveMobileSession,
  GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS,
  resizeJpegBase64,
  type GeminiLiveError,
  type GeminiLiveMobileSession,
  type GeminiLiveSnapshot,
} from "./geminiLiveMobileSession";
import { isLiveDuplexAudioAvailable } from "./liveDuplexAudio";

type CameraFacing = "front" | "back";

export type GeminiLiveCall = {
  readonly session: GeminiLiveMobileSession;
  readonly snapshot: GeminiLiveSnapshot;
};

/** The composer owns the call so it can hide dictation while Gemini holds the microphone. */
export function useGeminiLiveCall(threadKey: string): GeminiLiveCall {
  const [session] = useState(createGeminiLiveMobileSession);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const focused = useIsFocused();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- a retained composer must release its microphone on blur or thread change
  useEffect(() => (focused ? session.hangUp : undefined), [session, threadKey, focused]);
  return { session, snapshot };
}

function LiveIconButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly accessibilityHint?: string;
  readonly icon: AppSymbolName;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly children?: ReactNode;
  readonly onTouchStart?: import("react-native").PressableProps["onTouchStart"];
  readonly onPress?: () => void;
  readonly onLongPress?: () => void;
}) {
  const { scale } = useAndroidControlSizing();
  const iconSize = Math.round((props.size === "large" ? 24 : 20) * scale);
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityRole="button"
      accessibilityState={{
        busy: props.loading,
        disabled: props.disabled,
        selected: props.active,
      }}
      className={cn(
        "size-[44px] shrink-0 items-center justify-center",
        !props.disabled && "active:opacity-70",
      )}
      disabled={props.disabled}
      onTouchStart={props.onTouchStart}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      style={{ opacity: props.disabled ? 0.4 : 1 }}
    >
      <View
        className={cn(
          "size-[34px] items-center justify-center rounded-full",
          props.active && "bg-subtle-strong",
        )}
      >
        {props.loading ? (
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        ) : (
          (props.children ?? (
            <SymbolView
              name={props.icon}
              size={iconSize}
              weight="regular"
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          ))
        )}
      </View>
    </Pressable>
  );
}

/** Phone button beside the dictation mic: start, cancel while connecting, or hang up. */
export function GeminiLiveComposerControl(props: {
  readonly call: GeminiLiveCall;
  readonly environmentId: EnvironmentId;
  readonly thread: string;
  readonly readLiveThread?:
    | import("@t3tools/client-runtime/voice-input").LiveThreadReader
    | undefined;
  readonly onSendMessage?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["onSendMessage"];
  readonly onStopThread?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["onStopThread"];
  readonly threadFeed?: import("@t3tools/client-runtime/voice-input").LiveThreadFeed | undefined;
  readonly size?: "regular" | "large";
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(props.environmentId),
  );
  const { session, snapshot } = props.call;
  const book = mobileLiveNotebook();
  const selectedProvider = useSyncExternalStore(book.subscribeCalls, book.provider);
  const provider = snapshot.phase === "idle" ? selectedProvider : (snapshot.provider ?? "gemini");
  const [facing, setFacing] = useState<CameraFacing>("front");
  const [levels, setLevels] = useState({ user: 0, model: 0 });
  const reset = useRef<Partial<Record<"user" | "model", ReturnType<typeof setTimeout>>>>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release call resources and meter deadlines on unmount
  useEffect(
    () => () => {
      clearTimeout(reset.current.user);
      clearTimeout(reset.current.model);
    },
    [],
  );
  const active = snapshot.phase === "active";
  const camera = snapshot.visual === "camera";
  const screen = snapshot.visual === "screen";
  if (Option.isNone(prepared) || !isLiveDuplexAudioAvailable()) return null;
  const flip = () => setFacing((current) => (current === "front" ? "back" : "front"));
  const label =
    provider === "openai"
      ? active
        ? gt`End ChatGPT Live call`
        : snapshot.phase === "connecting"
          ? gt`Cancel ChatGPT Live call`
          : gt`Talk to ChatGPT Live`
      : active
        ? gt`End Gemini Live call`
        : snapshot.phase === "connecting"
          ? gt`Cancel Gemini Live call`
          : gt`Talk to Gemini Live`;
  const button = (
    <LiveIconButton
      size={props.size}
      icon="phone"
      active={active}
      loading={snapshot.phase === "connecting"}
      disabled={snapshot.phase === "idle" && props.disabled === true}
      accessibilityLabel={label}
      accessibilityHint={active ? gt`Hold for call options` : gt`Hold to choose a voice provider`}
      onPress={() => {
        if (snapshot.phase !== "idle") {
          session.hangUp();
          return;
        }
        void session.start(prepared.value, {
          thread: props.thread,
          visibleThread: props.readLiveThread?.(),
          readVisibleThread: props.readLiveThread,
          threadFeed: props.threadFeed,
          provider,
          preferences: book.preferences(provider),
          onRecord: book.saveCall,
          onSendMessage: props.onSendMessage,
          onStopThread: props.onStopThread,
          onLevel: (speaker, level) => {
            clearTimeout(reset.current[speaker]);
            setLevels((old) => ({ ...old, [speaker]: level }));
            reset.current[speaker] = setTimeout(
              () => setLevels((old) => ({ ...old, [speaker]: 0 })),
              240,
            );
          },
        });
      }}
    >
      {active ? (
        <View style={{ transform: [{ scale: 1 + 0.45 * Math.max(levels.user, levels.model) }] }}>
          <AppActivityIndicator
            size="small"
            color={
              levels.user > levels.model ? "#387deb" : levels.model > 0 ? "#a260e2" : undefined
            }
          />
        </View>
      ) : undefined}
    </LiveIconButton>
  );
  return (
    <View>
      {camera && (
        <View className="absolute bottom-full right-0">
          <GeminiLiveCameraPreview session={session} facing={facing} onFlip={flip} />
        </View>
      )}
      {snapshot.phase !== "connecting" ? (
        <Menu
          shouldOpenOnLongPress
          actions={
            active
              ? [
                  { id: "image", title: gt`Send image` },
                  { id: "screen", title: screen ? gt`Stop sharing screen` : gt`Share T3 screen` },
                  { id: "camera", title: camera ? gt`Turn camera off` : gt`Turn camera on` },
                  ...(camera ? [{ id: "flip", title: gt`Switch camera` }] : []),
                ]
              : [
                  {
                    id: "gemini",
                    title: liveProviderNames.gemini,
                    state: provider === "gemini" ? "on" : "off",
                  },
                  {
                    id: "openai",
                    title: liveProviderNames.openai,
                    state: provider === "openai" ? "on" : "off",
                  },
                ]
          }
          onPressAction={({ nativeEvent }) => {
            switch (nativeEvent.event) {
              case "gemini":
              case "openai":
                book.selectProvider(nativeEvent.event);
                break;
              case "image":
                void session.shareImage();
                break;
              case "screen":
                session.toggleScreenShare();
                break;
              case "camera":
                if (camera) session.stopCamera();
                else void session.startCamera();
                break;
              case "flip":
                flip();
                break;
            }
          }}
        >
          {button}
        </Menu>
      ) : (
        button
      )}
    </View>
  );
}

function deleteQuietly(uri: string) {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {}
}

/** Each capture finishes before the next is scheduled, so frames never pile up. */
function startCameraFrameLoop(
  readCamera: () => CameraView | null,
  session: GeminiLiveMobileSession,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const capture = async () => {
    const picture = await readCamera()?.takePictureAsync({
      quality: 0.6,
      base64: false,
      skipProcessing: true,
      shutterSound: false,
    });
    if (!picture) return;
    try {
      const jpeg = stopped ? null : await resizeJpegBase64(picture.uri, picture);
      if (jpeg && !stopped) session.sendCameraFrame(jpeg);
    } finally {
      deleteQuietly(picture.uri);
    }
  };
  const tick = () => {
    timer = null;
    void capture()
      .catch(() => {})
      .then(() => {
        if (!stopped) timer = setTimeout(tick, GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS);
      });
  };
  tick();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
}

function GeminiLiveCameraPreview(props: {
  readonly session: GeminiLiveMobileSession;
  readonly facing: CameraFacing;
  readonly onFlip: () => void;
}) {
  const gt = useGT();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const session = props.session;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pulls one frame per second from the native camera while the preview is mounted
  useEffect(() => {
    if (!ready) return;
    return startCameraFrameLoop(() => camera.current, session);
  }, [ready, session]);

  return (
    <Pressable
      accessibilityLabel={gt`Switch camera`}
      accessibilityRole="button"
      className="h-[76px] w-[56px] shrink-0 overflow-hidden rounded-xl bg-subtle-strong"
      onLongPress={props.onFlip}
      onPress={props.onFlip}
    >
      <CameraView
        ref={camera}
        animateShutter={false}
        facing={props.facing}
        mute
        onCameraReady={() => setReady(true)}
        style={{ flex: 1 }}
      />
    </Pressable>
  );
}

function errorMessage(
  error: GeminiLiveError,
  gt: ReturnType<typeof useGT>,
  provider: GeminiLiveSnapshot["provider"],
): string {
  switch (error) {
    case "unavailable":
      return gt`Voice calling is unavailable on this device.`;
    case "microphone_denied":
      return gt`Allow microphone access in Settings to start a voice call.`;
    case "camera_denied":
      return gt`Allow camera access in Settings to share your camera.`;
    case "audio_busy":
      return gt`Another call or recording is using audio. Try again when it ends.`;
    case "connection_failed":
      return provider === "openai"
        ? gt`ChatGPT Live disconnected. Check microphone access and the OpenAI speech key.`
        : gt`Gemini Live disconnected. Check microphone access and the server’s GEMINI_API_KEY.`;
    case "screen_unavailable":
      return gt`Screen sharing is unavailable.`;
    case "image_failed":
      return gt`Could not send the image.`;
  }
}

/** Error row plus, during a call, the camera, screen, and image sharing controls. */
export function GeminiLiveCallPanel(props: {
  readonly call: GeminiLiveCall;
  readonly size?: "regular" | "large";
}) {
  const gt = useGT();
  const { session, snapshot } = props.call;
  const error = snapshot.error;
  const opensSettings = error === "microphone_denied" || error === "camera_denied";
  const errorRow =
    error === null ? null : (
      <View className="min-w-0 flex-row items-center gap-2 px-4 py-3">
        <Text accessibilityRole="alert" className="min-w-0 flex-1 text-sm text-danger-foreground">
          {errorMessage(error, gt, snapshot.provider)}
        </Text>
        {opensSettings ? (
          <Pressable
            accessibilityRole="button"
            className="active:opacity-70"
            hitSlop={8}
            onPress={() => {
              session.dismissError();
              void Linking.openSettings();
            }}
          >
            <Text className="text-sm font-t3-bold text-foreground">{gt`Open Settings`}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityLabel={gt`Dismiss voice call error`}
          accessibilityRole="button"
          className="size-7 items-center justify-center active:opacity-70"
          hitSlop={8}
          onPress={session.dismissError}
        >
          <SymbolView
            name="xmark"
            size={12}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
    );
  if (errorRow || !snapshot.captions || snapshot.phase === "idle") return errorRow;
  return (
    <LiveCaptionsRow
      captions={snapshot.captions}
      provider={liveProviderNames[snapshot.provider ?? "gemini"]}
    />
  );
}

function LiveCaptionsRow(props: {
  readonly captions: LiveCaptionsStore;
  readonly provider: string;
}) {
  const gt = useGT();
  const { provider } = props;
  const captions = useSyncExternalStore(props.captions.subscribe, props.captions.get);
  const status = liveCaptionStatus(captions);
  const description = !status
    ? null
    : status.kind === "reconnecting"
      ? gt`Reconnecting…`
      : status.kind === "sent"
        ? gt`Sent to the thread`
        : status.kind === "notSent"
          ? gt`Not sent to the thread`
          : status.kind === "stopped"
            ? gt`Stopped the agent`
            : status.kind === "notStopped"
              ? gt`Could not stop the agent`
              : status.kind === "update"
                ? gt`Told you about a thread update`
                : status.kind === "checked"
                  ? gt`Checked the thread`
                  : status.kind === "notChecked"
                    ? gt`Could not read the thread`
                    : status.kind === "waiting"
                      ? gt`Agent is waiting: ${{ request: status.request }}`
                      : status.step
                        ? gt`Agent is working: ${{ step: status.step }}`
                        : gt`Agent is working`;
  return (
    <View accessibilityLiveRegion="polite" className="min-w-0 gap-0.5 px-4 py-2">
      {description ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {description}
        </Text>
      ) : null}
      <Text numberOfLines={2} className="text-sm text-foreground">
        {captions.speaker === null ? (
          <Text className="text-foreground-muted">{gt`Listening…`}</Text>
        ) : (
          <>
            <Text className="font-t3-bold">
              {captions.speaker === "user" ? gt`You` : provider}
              {": "}
            </Text>
            {captions.text}
          </>
        )}
      </Text>
    </View>
  );
}
