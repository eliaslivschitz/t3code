import {
  assistantCallOptions,
  isLiveKeyFailure,
  liveCaptionPlaceholder,
  liveCaptionStatus,
  liveCaptionStatusText,
  liveProviderNames,
  type LiveCallOptions,
  type LiveCaptionsStore,
  type LiveProvider,
} from "@t3tools/client-runtime/voice-input";
import { assistantPipelineLabel } from "@t3tools/client-runtime/voice-input/voice-menu";
import { textDirection, withTextDirectionMark } from "@t3tools/shared/textDirection";
import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import * as Option from "effect/Option";
import { CameraView } from "expo-camera";
import { File } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import {
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import {
  Alert,
  AppState,
  Keyboard,
  Linking,
  Pressable,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { environmentSession } from "../../state/session";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { hasStudio, openStudioAt } from "../studio/openStudio";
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
import { liteAssistantBook, mobileLiveNotebook } from "./geminiLiveNotebook";
import { mobileAssistantPipelines, openMobileAssistantInput } from "./assistantPipeline";
import { AssistantWave, LiveCallOrb, useLiveCallErrorText } from "./LiveCallPill";
import { isLiveDuplexAudioAvailable } from "./liveDuplexAudio";
import {
  PopupChoiceRow,
  PopupDivider,
  PopupRow,
  PopupSectionLabel,
  VoiceButtonPopup,
  type VoicePopupAnchor,
} from "./VoiceButtonPopup";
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

function LiveIconButton({
  buttonRef,
  ...props
}: {
  readonly buttonRef?: Ref<ViewInstance> | undefined;
  readonly floating?: boolean | undefined;
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly accessibilityHint?: string;
  readonly accessibilityActionLabel?: string | undefined;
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
  const longPressed = useRef(false);
  const iconSize = Math.round((props.size === "large" ? 24 : 20) * scale);
  const { onLongPress, onPress, onTouchStart } = props;
  return (
    <Pressable
      ref={buttonRef}
      collapsable={false}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityRole="button"
      accessibilityState={{
        busy: props.loading,
        disabled: props.disabled,
        selected: props.active,
      }}
      accessibilityActions={
        onLongPress && props.accessibilityActionLabel
          ? [{ name: "options", label: props.accessibilityActionLabel }]
          : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "options") onLongPress?.();
      }}
      className={cn(
        "shrink-0 flex-row items-center justify-center",
        props.floating ? "size-[48px] rounded-full bg-primary shadow-md" : "size-[44px]",
        !props.disabled && "active:opacity-70",
      )}
      disabled={props.disabled}
      onPressIn={() => {
        longPressed.current = false;
      }}
      onTouchStart={(event) => {
        longPressed.current = false;
        onTouchStart?.(event);
      }}
      onPress={
        onPress
          ? () => {
              if (longPressed.current) {
                longPressed.current = false;
                return;
              }
              onPress();
            }
          : undefined
      }
      onLongPress={
        onLongPress
          ? () => {
              longPressed.current = true;
              onLongPress();
            }
          : undefined
      }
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
              tintColorClassName={props.floating ? "accent-primary-foreground" : "accent-icon"}
              type="monochrome"
            />
          ))
        )}
      </View>
    </Pressable>
  );
}

/** T3 Lite and the cover screen show this composer without the settings pages. */
const hasLiveSettings = () =>
  rootNavigationRef.isReady() &&
  rootNavigationRef.getRootState()?.routeNames.includes("SettingsGeminiLive") === true;

function AssistantPipelineRow(props: { readonly onPress: () => void; readonly close: () => void }) {
  const gt = useGT();
  const messages = useMessages();
  const name = useSyncExternalStore(mobileAssistantPipelines.subscribe, () =>
    assistantPipelineLabel(mobileAssistantPipelines, messages),
  );
  const [options] = useState(() => {
    try {
      return mobileAssistantPipelines.options();
    } catch {
      return [];
    }
  });
  return (
    <>
      {options.map((option) => (
        <PopupRow
          icon="robot"
          key={option.id}
          label={option.name}
          onPress={() => {
            try {
              mobileAssistantPipelines.select(option);
              props.close();
            } catch {
              Alert.alert(gt`Could not select this pipeline`);
            }
          }}
        />
      ))}
      <PopupRow
        icon="robot"
        label={gt`Assistant pipeline`}
        description={name}
        onPress={props.onPress}
      />
    </>
  );
}

function GeminiLiveButtonPopup(props: {
  readonly anchor: VoicePopupAnchor;
  readonly idle: boolean;
  readonly provider: LiveProvider;
  readonly camera: boolean;
  readonly screen: boolean;
  readonly session: GeminiLiveMobileSession;
  readonly onSelectProvider: (provider: LiveProvider) => void;
  readonly onFlipCamera: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const closeInspectorSheet = use(InspectorSheetContext);

  const navigateOut = (close: () => void, go: () => void) => {
    close();
    Keyboard.dismiss();
    if (closeInspectorSheet) closeInspectorSheet(go);
    else go();
  };

  const settingsRow = (close: () => void) =>
    hasLiveSettings() ? (
      <PopupRow
        icon="gearshape"
        label={gt`Live voice settings`}
        onPress={() => navigateOut(close, () => rootNavigationRef.navigate("SettingsGeminiLive"))}
      />
    ) : null;

  return (
    <VoiceButtonPopup
      anchor={props.anchor}
      title={gt`Live voice`}
      onClose={props.onClose}
      renderMain={(controls) =>
        props.idle ? (
          <>
            <PopupSectionLabel>{gt`Voice provider`}</PopupSectionLabel>
            <PopupChoiceRow
              label={liveProviderNames.gemini}
              selected={props.provider === "gemini"}
              onPress={() => {
                props.onSelectProvider("gemini");
                controls.close();
              }}
            />
            <PopupChoiceRow
              label={liveProviderNames.openai}
              selected={props.provider === "openai"}
              onPress={() => {
                props.onSelectProvider("openai");
                controls.close();
              }}
            />
            {hasStudio() || hasLiveSettings() ? <PopupDivider /> : null}
            {hasStudio() ? (
              <AssistantPipelineRow
                close={controls.close}
                onPress={() =>
                  navigateOut(controls.close, () =>
                    openStudioAt({ feature: "assistant", at: "select" }),
                  )
                }
              />
            ) : null}
            {settingsRow(controls.close)}
          </>
        ) : (
          <>
            <PopupRow
              icon="iphone"
              label={props.screen ? gt`Stop sharing screen` : gt`Share T3 screen`}
              onPress={() => {
                controls.close();
                props.session.toggleScreenShare();
              }}
            />
            <PopupRow
              icon="camera"
              label={props.camera ? gt`Turn camera off` : gt`Turn camera on`}
              onPress={() => {
                controls.close();
                if (props.camera) props.session.stopCamera();
                else void props.session.startCamera();
              }}
            />
            {props.camera ? (
              <PopupRow
                icon="arrow.triangle.2.circlepath.camera"
                label={gt`Switch camera`}
                onPress={() => {
                  controls.close();
                  props.onFlipCamera();
                }}
              />
            ) : null}
            <PopupRow
              icon="photo"
              label={gt`Send image`}
              onPress={() => {
                controls.close();
                void props.session.shareImage();
              }}
            />
            {settingsRow(controls.close)}
          </>
        )
      }
    />
  );
}

/** Phone button beside the dictation mic: start, cancel while connecting, or hang up. */
export function GeminiLiveComposerControl(props: {
  readonly floating?: boolean;
  readonly onPersonalProvider?: ((provider: LiveProvider) => void) | undefined;
  readonly call: GeminiLiveCall;
  readonly owner: LiveCallOwner;
  /** Read when a call starts, so it stays with this thread after the composer moves on. */
  readonly options: () => LiveCallOptions;
  readonly size?: "regular" | "large";
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const phoneButtonRef = useRef<ViewInstance>(null);
  const [popupAnchor, setPopupAnchor] = useState<VoicePopupAnchor | null>(null);
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(props.owner.environmentId),
  );
  const { session, snapshot, flipCamera } = props.call;
  const book = props.onPersonalProvider ? liteAssistantBook : mobileLiveNotebook();
  const selectedProvider = useSyncExternalStore(book.subscribeCalls, book.provider);
  const idle = snapshot.phase === "idle";
  const provider = idle ? selectedProvider : (snapshot.call?.provider ?? "gemini");
  const camera = snapshot.visual === "camera";
  const screen = snapshot.visual === "screen";
  const name = liveProviderNames[provider];
  const available = Option.isSome(prepared) && isLiveDuplexAudioAvailable();
  function start(options: LiveCallOptions) {
    let selected: LiveCallOptions & { provider: LiveProvider } = {
      provider,
      preferences: book.preferences(provider),
    };
    if (props.onPersonalProvider) {
      try {
        // Keep Lite's thread tools and prompt when selecting the local assistant input.
        selected = assistantCallOptions(
          { assistantScreen: "T3 Lite" },
          book,
          mobileAssistantPipelines,
          openMobileAssistantInput,
        );
      } catch {
        Alert.alert(
          gt`Assistant pipeline`,
          gt`Check the selected assistant pipeline before calling.`,
        );
        return;
      }
    }
    const callName = liveProviderNames[selected.provider];
    void session.start(
      props.owner,
      {
        ...selected,
        ...options,
        ...(options.assistantScreen !== undefined
          ? { assistantScreen: options.assistantScreen }
          : selected.assistantScreen !== undefined
            ? { assistantScreen: selected.assistantScreen }
            : {}),
        onRecord: book.saveCall,
      },
      { title: gt`${{ name: callName }} call`, text: props.owner.title, hangUp: gt`Hang up` },
    );
  }
  if (snapshot.presentation !== "chat" || (idle && !available)) return null;
  const openPopup = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    phoneButtonRef.current?.measureInWindow((x, y, width, height) => {
      if (width === 0 && height === 0) return;
      setPopupAnchor({ x, y, width, height, keyboardWasVisible: keyboardVisible });
    });
  };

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
      <LiveIconButton
        buttonRef={phoneButtonRef}
        floating={props.floating}
        size={props.size}
        icon="phone"
        active={snapshot.phase === "active"}
        loading={snapshot.phase === "connecting"}
        disabled={idle && props.disabled === true}
        accessibilityLabel={idle ? gt`Talk to ${{ name }}` : gt`End ${{ name }} call`}
        accessibilityHint={idle ? gt`Hold to choose a voice provider` : gt`Hold for call options`}
        accessibilityActionLabel={
          idle ? gt`Hold to choose a voice provider` : gt`Hold for call options`
        }
        onLongPress={openPopup}
        onPress={() => {
          if (!idle) {
            session.hangUp();
            return;
          }
          start(props.options());
        }}
      >
        {snapshot.phase === "active" && snapshot.call ? (
          <LiveCallOrb phase={snapshot.phase} levels={snapshot.call.levels} />
        ) : props.floating ? (
          <AssistantWave size={25} />
        ) : undefined}
      </LiveIconButton>
      {popupAnchor ? (
        <GeminiLiveButtonPopup
          anchor={popupAnchor}
          idle={idle}
          provider={provider}
          camera={camera}
          screen={screen}
          session={session}
          onSelectProvider={(next) => {
            book.selectProvider(next);
            props.onPersonalProvider?.(next);
          }}
          onFlipCamera={flipCamera}
          onClose={() => setPopupAnchor(null)}
        />
      ) : null}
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
    : error === "pipeline" && hasStudio()
      ? () => openStudioAt({ feature: "assistant", at: "select" })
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
            <Text className="text-sm font-t3-bold text-foreground">
              {error === "pipeline" ? gt`Assistant pipeline` : gt`Open Settings`}
            </Text>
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
  const assistant = call.owner.assistant && snapshot.phase !== "idle";
  if (assistant && snapshot.presentation !== "chat") return null;
  if (!assistant && !errorRow && !captions && !camera) return null;
  return (
    <View className="flex-row">
      <View className="min-w-0 flex-1">
        {errorRow ??
          (captions && (
            <LiveCaptionsRow captions={captions} provider={liveProviderNames[call.provider]} />
          ))}
      </View>
      {assistant ? (
        <>
          <LiveIconButton
            icon={snapshot.muted ? "mic.slash" : "mic"}
            accessibilityLabel={snapshot.muted ? gt`Unmute microphone` : gt`Mute microphone`}
            onPress={session.toggleMute}
          />
          <LiveIconButton
            icon="arrow.up.left.and.arrow.down.right"
            accessibilityLabel={gt`Expand call`}
            onPress={() => session.present("full")}
          />
        </>
      ) : null}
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
