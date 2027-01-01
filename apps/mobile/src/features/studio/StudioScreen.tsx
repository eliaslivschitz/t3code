import { LinkingContext, useIsFocused, useNavigation } from "@react-navigation/native";
import type { StudioPlace, ToStudio } from "@t3tools/client-runtime/studio/protocol";
import {
  openStudioSession,
  type PublishStudioControls,
  type StudioSession,
  type ThreadStudioControls,
} from "@t3tools/client-runtime/studio/session";
import { studioThemeFromMobile } from "@t3tools/client-runtime/studio/theme";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { T, useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { KeyboardPaddedBody } from "../../components/ui/KeyboardPaddedBody";
import { useAppForeground } from "../../lib/appState";
import { useHardwareBack } from "../../lib/backHandler";
import {
  attachStudioPage,
  canAttachStudioPage,
  releaseStudioPage,
} from "../../lib/native/android-control";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useHomeListOptions } from "../home/home-list-options";
import { useWorkspacePaneState } from "../layout/adaptive-workspace-context";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useSettingsEnvironmentChoice } from "../settings/settings-environment-filter";
import type { StudioScreenProps } from "./openStudio";
import { resolveStudioFrameInsets, studioFrameScript } from "./studioFrame";
import { createStudioHost } from "./studioHost";

const hasPhoneSound = canAttachStudioPage();
// What a page saves belongs to its origin. On T3Code+ this is the one of the window that Sound had
// for itself, so its recordings are still there.
const ORIGIN = hasPhoneSound ? "https://pages.t3plus.invalid" : "https://studio.t3.invalid";
const EMPTY = { html: "<!doctype html>" };

async function loadStudio() {
  const asset = await Asset.fromModule(
    require("../../../../../packages/shared/assets/sound-studio.html"),
  ).downloadAsync();
  if (!asset.localUri) throw new Error("Missing studio document");
  return { html: await new File(asset.localUri).text(), baseUrl: `${ORIGIN}/` };
}

function post(target: WebView<object>, message: ToStudio) {
  target.injectJavaScript(
    `window.dispatchEvent(new MessageEvent("message",{source:window.parent,data:${JSON.stringify(message)}}));true;`,
  );
}

function placeOf(params: StudioScreenProps["route"]["params"]): StudioPlace | undefined {
  return params?.feature === undefined ? undefined : { ...params, feature: params.feature };
}

export function StudioScreen(props: StudioScreenProps) {
  return <StudioContent params={props.route.params} embedded={false} />;
}

interface ThreadActions {
  readonly onClose?: (() => void) | undefined;
  readonly publish?: PublishStudioControls | undefined;
  /** True when a composer or footer below the canvas already handles bottom safe-area and keyboard avoidance. */
  readonly bottomCovered?: boolean | undefined;
}
export function ThreadStudio(
  props: ThreadActions & { readonly params: StudioScreenProps["route"]["params"] },
) {
  return <StudioContent {...props} embedded />;
}
function StudioContent(
  props: ThreadActions & {
    readonly embedded: boolean;
    readonly params: StudioScreenProps["route"]["params"];
  },
) {
  const [attempt, setAttempt] = useState(0);
  return <StudioPage key={attempt} {...props} onRetry={() => setAttempt((count) => count + 1)} />;
}

function StudioPage(
  props: ThreadActions & {
    readonly embedded: boolean;
    readonly params: StudioScreenProps["route"]["params"];
    readonly onRetry: () => void;
  },
) {
  const { params, embedded } = props;
  const { panes, floatingSidebarOpen } = useWorkspacePaneState();
  const bottomCovered = props.bottomCovered ?? Boolean(props.onClose);
  const gt = useGT();
  const navigation = useNavigation();
  const linking = use(LinkingContext).options?.config;
  const { chosenEnvironmentId, chooseEnvironment } = useSettingsEnvironmentChoice();
  const environments = useWorkspaceEnvironments();
  const { options: listOptions } = useHomeListOptions(
    new Set(environments.map((environment) => environment.environmentId)),
  );
  const chosenEnvironment = useEffectEvent(
    () =>
      environments.find((e) => e.environmentId === params?.env)?.environmentId ??
      chosenEnvironmentId ??
      listOptions.selectedEnvironmentId,
  );
  const focused = useIsFocused();
  const visible = useAppForeground() && focused;
  const safeArea = useSafeAreaInsets();
  const keyboardShowing = useSoftKeyboardShowing();
  const { themeAppearance, themeVariables } = useAppearancePreferences();
  // The keyboard covers the bar at the bottom of the screen.
  const frame = studioFrameScript(
    resolveStudioFrameInsets(safeArea, { embedded, bottomCovered, keyboardShowing }),
    studioThemeFromMobile(themeAppearance, themeVariables),
    embedded,
  );

  const view = useRef<WebView<object>>(null);
  const session = useRef<StudioSession>(null);
  const shownParams = useRef<typeof params>(undefined);
  // Keep publish and onClose in live refs so promoting a draft Studio thread to a saved thread
  // transfers live controls to the new host immediately without reloading the WebView.
  const publishRef = useRef<PublishStudioControls | undefined>(props.publish);
  const lastControlsRef = useRef<ThreadStudioControls | null>(null);
  const onCloseRef = useRef<(() => void) | undefined>(props.onClose);
  const [source, setSource] = useState<{ html: string; baseUrl: string } | null>(null);
  // A page sees only what its WebView had before it loaded, so an empty one goes first.
  const [attached, setAttached] = useState(!hasPhoneSound);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expo resolves the bundled HTML asset to a platform-specific local file.
  useEffect(() => {
    let active = true;
    void loadStudio().then(
      (loaded) => {
        if (active) setSource((current) => current ?? loaded);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const attach = async (viewTag: number) => {
    // Without the phone's sound the studio still opens, and Sound works as in a browser.
    const pushed = await attachStudioPage(viewTag).catch((error: unknown) => {
      console.warn("[studio] the phone's sound is missing", error);
      return null;
    });
    if (pushed) setSource({ html: pushed, baseUrl: `${ORIGIN}/` });
    setAttached(true);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The phone's sound and files are attached to the native WebView, which goes away with this screen or its failure.
  useEffect(() => (failed ? undefined : releaseStudioPage), [failed]);
  const retry = useEffectEvent(props.onRetry);
  // Folded before it had its answer, the page stopped asking for one.
  const gaveUp = useEffectEvent(() => source !== null && !ready);
  const openSession = useEffectEvent(() => {
    if (!ready) shownParams.current = params;
    const forwardPublish: PublishStudioControls | undefined =
      embedded || props.publish || props.onClose
        ? (controls) => {
            lastControlsRef.current = controls;
            publishRef.current?.(controls);
          }
        : undefined;
    const opened = openStudioSession(
      createStudioHost({
        navigation,
        linking,
        chosenEnvironment: () => chosenEnvironment(),
        chooseSettingsEnvironment: chooseEnvironment,
        onClose: props.onClose ? () => onCloseRef.current?.() : undefined,
      }),
      (message) => {
        if (message.t === "ready") setReady(true);
        if (view.current) post(view.current, message);
      },
      ready ? undefined : placeOf(params),
      forwardPublish,
    );
    // Folding the phone hides this screen: its effects end, but the page stays. A new session
    // greets that page itself, so that the page follows its things again.
    if (ready) {
      opened.receive({ t: "hello", v: 1, page: "kept" });
      if (visible && !failed && view.current) post(view.current, { t: "active", active: true });
    }
    return opened;
  });
  const { publish, onClose } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Forward live toolbar controls whenever the hosting screen changes (e.g., draft promotion to saved thread).
  useEffect(() => {
    publishRef.current = publish;
    onCloseRef.current = onClose;
    if (publish && lastControlsRef.current) {
      publish(lastControlsRef.current);
    }
  }, [publish, onClose]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The session holds subscriptions for the page in the WebView and ends with it.
  useEffect(() => {
    if (gaveUp()) return retry();
    const opened = openSession();
    session.current = opened;
    return () => {
      session.current = null;
      opened.close();
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A link can send the page that is already open to another place.
  useEffect(() => {
    if (!ready || shownParams.current === params) return;
    shownParams.current = params;
    const place = placeOf(params);
    if (place) session.current?.show(place);
  }, [ready, params]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The page behind another screen stops following things.
  useEffect(() => {
    session.current?.setActive(visible && !failed);
  }, [visible, failed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A script in the page can fail before its first message.
  useEffect(() => {
    if (!source || ready) return;
    const timeout = setTimeout(() => setFailed(true), 15_000);
    return () => clearTimeout(timeout);
  }, [source, ready]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes the insets and the theme to the page after a fold, a rotation, the keyboard or a new theme.
  useEffect(() => {
    if (ready) view.current?.injectJavaScript(frame);
  }, [ready, frame]);
  useHardwareBack(!failed || !!props.onClose, () => {
    // A docked list is part of the workspace. Only overlay pickers consume Back.
    if (
      embedded &&
      props.onClose &&
      panes.primarySidebarVisible &&
      !floatingSidebarOpen &&
      lastControlsRef.current?.browser?.open
    ) {
      props.onClose();
      return true;
    }
    if (session.current?.back()) return true;
    if (!props.onClose) return false;
    props.onClose();
    return true;
  });

  if (failed)
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-screen">
        <AppText>
          <T>The studio did not open.</T>
        </AppText>
        <Button label={gt`Retry`} onPress={props.onRetry} />
        <Button
          tone="text"
          label={gt`Close`}
          onPress={props.onClose ?? (() => navigation.goBack())}
        />
      </View>
    );
  const webView = source ? (
    <WebView<object>
      ref={view}
      source={attached ? source : EMPTY}
      onLoad={
        attached
          ? undefined
          : ({ nativeEvent }: { nativeEvent: { url: string; target?: number } }) =>
              void attach(nativeEvent.target ?? -1)
      }
      style={{ flex: 1, backgroundColor: "transparent" }}
      injectedJavaScriptBeforeContentLoaded={frame}
      contentInsetAdjustmentBehavior="never"
      decelerationRate={webViewDecelerationRate}
      bounces={false}
      nestedScrollEnabled
      // Sound plays after work that takes longer than a tap counts for.
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      originWhitelist={["*"]}
      mixedContentMode="never"
      setBuiltInZoomControls={false}
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(request) => request.url.replace(/\/$/, "") === ORIGIN}
      onError={() => setFailed(true)}
      onContentProcessDidTerminate={() => setFailed(true)}
      onRenderProcessGone={() => setFailed(true)}
      onMessage={({ nativeEvent }) => {
        if (nativeEvent.url.replace(/\/$/, "") === ORIGIN) {
          session.current?.receive(nativeEvent.data);
        }
      }}
    />
  ) : null;
  return (
    <View className="flex-1 bg-thread-canvas">
      {webView ? (
        bottomCovered ? (
          webView
        ) : (
          <KeyboardPaddedBody>{webView}</KeyboardPaddedBody>
        )
      ) : null}
      {ready ? null : (
        <View className="absolute inset-0 items-center justify-center bg-thread-canvas">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
