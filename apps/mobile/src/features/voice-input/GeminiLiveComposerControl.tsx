import {
  isLiveKeyFailure,
  liveCaptionPlaceholder,
  liveCaptionStatus,
  liveCaptionStatusText,
  liveProviderNames,
  type LiveCallOptions,
  type LiveCaptionsStore,
} from "@t3tools/client-runtime/voice-input";
import { textDirection, withTextDirectionMark } from "@t3tools/shared/textDirection";
import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import * as Option from "effect/Option";
import { CameraView } from "expo-camera";
import { File } from "expo-file-system";
import { useGT, useMessages } from "gt-react-native";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState, Linking, Pressable, useWindowDimensions, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { environmentSession } from "../../state/session";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import {
  GEMINI_LIVE_SCREEN_FRAME_INTERVAL_MS,
  LIVE_CALL_PRESENTER,
  liveCallSession,
  NO_LIVE_CALL,
  resizeJpegBase64,
  type GeminiLiveMobileSession,
  type GeminiLiveSnapshot,
  type LiveCallOwner,
} from "./geminiLiveMobileSession";
import { mobileLiveNotebook } from "./geminiLiveNotebook";
import { LiveCallOrb, useLiveCallErrorText } from "./LiveCallPill";
import { isLiveDuplexAudioAvailable } from "./liveDuplexAudio";
import { voiceInputAtom } from "./VoiceInputProvider";

type CameraFacing = "front" | "back";

export type GeminiLiveCall = {
  readonly session: GeminiLiveMobileSession;
  /** Idle while the call that runs began in another composer. */
  readonly snapshot: GeminiLiveSnapshot;
  /** A call holds the microphone, here or in another composer. */
  readonly running: boolean;
  /** Which way the shared camera looks. */
  readonly facing: CameraFacing;
  readonly flipCamera: () => void;
};

export function useGeminiLiveCall(ownerKey: string, hidden: boolean): GeminiLiveCall {
  const session = liveCallSession();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { session: voice } = useAtomValue(voiceInputAtom);
  const [facing, setFacing] = useState<CameraFacing>("front");
  const here = snapshot.call?.owner.key === ownerKey;
  const shown = here && !hidden;
  useFocusEffect(
    useCallback(() => {
      if (!shown) return;
      voice.setOwnerFocused(LIVE_CALL_PRESENTER, true);
      return () => voice.setOwnerFocused(LIVE_CALL_PRESENTER, false);
    }, [shown, voice]),
  );
  return {
    session,
    snapshot: here ? snapshot : NO_LIVE_CALL,
    running: snapshot.phase !== "idle",
    facing,
    flipCamera: () => setFacing((current) => (current === "front" ? "back" : "front")),
  };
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
  readonly owner: LiveCallOwner;
  /** Read when a call starts, so it stays with this thread after the composer moves on. */
  readonly options: () => LiveCallOptions;
  readonly size?: "regular" | "large";
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(props.owner.environmentId),
  );
  const { session, snapshot, flipCamera } = props.call;
  const book = mobileLiveNotebook();
  const selectedProvider = useSyncExternalStore(book.subscribeCalls, book.provider);
  const idle = snapshot.phase === "idle";
  const provider = idle ? selectedProvider : (snapshot.call?.provider ?? "gemini");
  const camera = snapshot.visual === "camera";
  const screen = snapshot.visual === "screen";
  if (idle && (Option.isNone(prepared) || !isLiveDuplexAudioAvailable())) return null;
  const name = liveProviderNames[provider];
  return (
    <>
      {screen || camera ? (
        <LiveIconButton
          size={props.size}
          icon={screen ? "eye" : "camera"}
          active
          accessibilityLabel={screen ? gt`Stop sharing screen` : gt`Turn camera off`}
          onPress={screen ? session.toggleScreenShare : session.stopCamera}
        />
      ) : null}
      <Menu
        shouldOpenOnLongPress
        actions={
          idle
            ? [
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
            : [
                { id: "image", title: gt`Send image` },
                { id: "screen", title: screen ? gt`Stop sharing screen` : gt`Share T3 screen` },
                { id: "camera", title: camera ? gt`Turn camera off` : gt`Turn camera on` },
                ...(camera ? [{ id: "flip", title: gt`Switch camera` }] : []),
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
              flipCamera();
              break;
          }
        }}
      >
        <LiveIconButton
          size={props.size}
          icon="phone"
          active={snapshot.phase === "active"}
          loading={snapshot.phase === "connecting"}
          disabled={idle && props.disabled === true}
          accessibilityLabel={idle ? gt`Talk to ${{ name }}` : gt`End ${{ name }} call`}
          accessibilityHint={idle ? gt`Hold to choose a voice provider` : gt`Hold for call options`}
          onPress={() => {
            if (!idle) {
              session.hangUp();
              return;
            }
            void session.start(
              props.owner,
              {
                ...props.options(),
                provider,
                preferences: book.preferences(provider),
                onRecord: book.saveCall,
              },
              { title: gt`${{ name }} call`, text: props.owner.title, hangUp: gt`Hang up` },
            );
          }}
        >
          {snapshot.phase === "active" && snapshot.call ? (
            <LiveCallOrb phase={snapshot.phase} levels={snapshot.call.levels} />
          ) : undefined}
        </LiveIconButton>
      </Menu>
    </>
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
    // Android closes the camera off screen, and a picture asked of it then may never come.
    if (AppState.currentState === "background") return;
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
  // The call goes on without this screen, but nobody should be filmed without seeing it.
  useFocusEffect(useCallback(() => session.stopCamera, [session]));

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

/** T3 Lite and the cover screen show this composer without the settings pages. */
const hasLiveSettings = () =>
  rootNavigationRef.getRootState()?.routeNames.includes("SettingsGeminiLive") === true;

/** Why the last call from this composer ended, or what the running one says and sees. */
export function GeminiLiveCallPanel(props: {
  readonly call: GeminiLiveCall;
  /** Opens the page where the call's key is saved. */
  readonly onOpenLiveSettings: () => void;
}) {
  const gt = useGT();
  const errorText = useLiveCallErrorText();
  const { session, snapshot, facing, flipCamera } = props.call;
  const { call, error } = snapshot;
  if (!call) return null;
  const needsPermission = error === "microphone_denied" || error === "camera_denied";
  const openSettings = needsPermission
    ? () => void Linking.openSettings()
    : error !== null && isLiveKeyFailure(error) && hasLiveSettings()
      ? props.onOpenLiveSettings
      : undefined;
  const errorRow =
    error === null ? null : (
      <View className="min-w-0 flex-row items-center gap-2 px-4 py-3">
        <Text
          accessibilityRole="alert"
          className={cn(
            "min-w-0 flex-1 text-sm",
            error === "quiet" ? "text-foreground" : "text-danger-foreground",
          )}
        >
          {errorText(error, call)}
        </Text>
        {openSettings ? (
          <Pressable
            accessibilityRole="button"
            className="active:opacity-70"
            hitSlop={8}
            onPress={() => {
              session.dismissError();
              openSettings();
            }}
          >
            <Text className="text-sm font-t3-bold text-foreground">{gt`Open Settings`}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityLabel={gt`Dismiss`}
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
  const camera = snapshot.visual === "camera";
  const captions = snapshot.phase === "idle" ? null : call.captions;
  if (!errorRow && !captions && !camera) return null;
  return (
    <View className="flex-row">
      <View className="min-w-0 flex-1">
        {errorRow ??
          (captions && (
            <LiveCaptionsRow captions={captions} provider={liveProviderNames[call.provider]} />
          ))}
      </View>
      {camera ? (
        <View className="py-2 pr-3">
          <GeminiLiveCameraPreview session={session} facing={facing} onFlip={flipCamera} />
        </View>
      ) : null}
    </View>
  );
}

/** Two lines that keep the newest words in view: a longer caption runs out over the top. */
function LiveCaptionsRow(props: {
  readonly captions: LiveCaptionsStore;
  readonly provider: string;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const lineHeight = useScaledTextRole("footnote").lineHeight * useWindowDimensions().fontScale;
  const captions = useSyncExternalStore(props.captions.subscribe, props.captions.get);
  const { speaker, text } = captions;
  const direction = textDirection(text);
  const status = liveCaptionStatusText(liveCaptionStatus(captions), resolve);
  const name = speaker === "user" ? gt`You` : props.provider;
  return (
    <View className="min-w-0 gap-0.5 px-4 py-2">
      <View className="flex-row">
        <Text className="text-xs text-foreground-muted">{name}</Text>
        <Text
          accessibilityLiveRegion="polite"
          numberOfLines={1}
          className="min-w-0 shrink text-xs text-foreground-muted"
        >
          {status && ` · ${status}`}
        </Text>
      </View>
      {/* "scroll" clips the box without limiting the text in it; "hidden" would keep its first lines. */}
      <View className="justify-end" style={{ maxHeight: 2 * lineHeight, overflow: "scroll" }}>
        <Text
          className={cn("text-sm", speaker === null && "text-foreground-muted")}
          style={{ direction, writingDirection: direction ?? "auto" }}
        >
          {speaker === null
            ? liveCaptionPlaceholder(captions, resolve)
            : withTextDirectionMark(text)}
        </Text>
      </View>
    </View>
  );
}
