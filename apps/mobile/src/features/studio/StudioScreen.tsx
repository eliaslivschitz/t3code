import { LinkingContext, useIsFocused, useNavigation } from "@react-navigation/native";
import type { StudioPlace, ToStudio } from "@t3tools/client-runtime/studio/protocol";
import {
  openStudioSession,
  type PublishStudioControls,
  type StudioSession,
} from "@t3tools/client-runtime/studio/session";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { T, useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { LegendList } from "@legendapp/list/react-native";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets, type EdgeInsets } from "react-native-safe-area-context";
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
import { useQuietThreadShells } from "../../state/entities";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useHomeListOptions } from "../home/home-list-options";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useSettingsEnvironmentChoice } from "../settings/settings-environment-filter";
import type { StudioScreenProps } from "./openStudio";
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

// Android's WebView follows the phone's theme and not the app's, and older ones do not fill
// env(safe-area-inset-*).
function frameScript(insets: EdgeInsets, appearance: "light" | "dark", embedded: boolean) {
  const variables = (["top", "bottom", "left", "right"] as const).map(
    (side) => `s.setProperty("--t3-safe-${side}","${insets[side]}px");`,
  );
  return `{const root=document.documentElement;const s=root.style;if(${embedded}&&!root.classList.contains("thread"))root.classList.add("thread");s.colorScheme="${appearance}";${variables.join("")}}true;`;
}

function placeOf(params: StudioScreenProps["route"]["params"]): StudioPlace | undefined {
  return params?.feature === undefined ? undefined : { ...params, feature: params.feature };
}

export function StudioScreen(props: StudioScreenProps) {
  const [standalone, setStandalone] = useState(false);
  if (standalone) return <StudioContent params={props.route.params} />;
  return <StudioThreadPicker place={props.route.params} standalone={() => setStandalone(true)} />;
}

function StudioThreadPicker({
  place,
  standalone,
}: {
  place: StudioScreenProps["route"]["params"];
  standalone: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const select = useSelectWorkspaceDetail();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const environments = useWorkspaceEnvironments();
  const threads = useQuietThreadShells();
  const labels = new Map(
    environments.filter((e) => e.isEnabled).map((e) => [e.environmentId, e.environmentLabel]),
  );
  const search = query.trim().toLowerCase();
  const rows = threads
    .filter(
      (t) =>
        t.archivedAt === null &&
        labels.has(t.environmentId) &&
        (!place?.env || t.environmentId === place.env) &&
        t.title.toLowerCase().includes(search),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <View
      className="flex-1 bg-screen px-4"
      style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }}
    >
      <View className="flex-row items-center justify-between">
        <AppText className="text-lg font-semibold">{gt`Studio`}</AppText>
        <Button tone="text" label={gt`Cancel`} onPress={() => navigation.goBack()} />
      </View>
      <AppText className="py-2 font-semibold">{gt`Select a thread`}</AppText>
      <TextInput
        className="rounded-xl bg-surface px-3 py-3 text-foreground"
        placeholder={gt`Search threads`}
        accessibilityLabel={gt`Search threads`}
        value={query}
        onChangeText={setQuery}
      />
      <LegendList
        renderScrollComponent={NativeScrollView}
        extraData={{ labels, place, select }}
        ListEmptyComponent={
          <AppText className="py-3 text-muted-foreground">
            {search ? gt`No threads matching "${query}".` : gt`No threads yet`}
          </AppText>
        }
        data={rows}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(t) => JSON.stringify([t.environmentId, t.id])}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            className="border-b border-border py-3"
            onPress={() =>
              select({
                name: "Thread",
                params: {
                  threadId: item.id,
                  environmentId: item.environmentId,
                  studio: { ...place, env: item.environmentId },
                },
              })
            }
          >
            <AppText numberOfLines={2}>{item.title}</AppText>
            <AppText className="text-xs text-muted-foreground">
              {labels.get(item.environmentId)}
            </AppText>
          </Pressable>
        )}
      />
      <Button tone="text" label={gt`Open the canvas`} onPress={standalone} />
    </View>
  );
}

interface ThreadActions {
  readonly onClose?: (() => void) | undefined;
  readonly publish?: PublishStudioControls | undefined;
}
export function ThreadStudio(
  props: ThreadActions & { readonly params: StudioScreenProps["route"]["params"] },
) {
  return <StudioContent {...props} />;
}
function StudioContent(
  props: ThreadActions & {
    readonly params: StudioScreenProps["route"]["params"];
  },
) {
  const [attempt, setAttempt] = useState(0);
  return <StudioPage key={attempt} {...props} onRetry={() => setAttempt((count) => count + 1)} />;
}

function StudioPage(
  props: ThreadActions & {
    readonly params: StudioScreenProps["route"]["params"];
    readonly onRetry: () => void;
  },
) {
  const { params } = props;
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
  const { themeAppearance } = useAppearancePreferences();
  // The keyboard covers the bar at the bottom of the screen.
  const frame = frameScript(
    props.onClose
      ? { ...safeArea, top: 0, bottom: 0 }
      : keyboardShowing
        ? { ...safeArea, bottom: 0 }
        : safeArea,
    themeAppearance,
    !!props.onClose,
  );

  const view = useRef<WebView<object>>(null);
  const session = useRef<StudioSession>(null);
  const shownParams = useRef<typeof params>(undefined);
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
    const opened = openStudioSession(
      createStudioHost({
        navigation,
        linking,
        chosenEnvironment: () => chosenEnvironment(),
        chooseSettingsEnvironment: chooseEnvironment,
        onClose: props.onClose,
      }),
      (message) => {
        if (message.t === "ready") setReady(true);
        if (view.current) post(view.current, message);
      },
      ready ? undefined : placeOf(params),
      props.publish,
    );
    // Folding the phone hides this screen: its effects end, but the page stays. A new session
    // greets that page itself, so that the page follows its things again.
    if (ready) opened.receive({ t: "hello", v: 1, page: "kept" });
    return opened;
  });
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
  return (
    <View className="flex-1 bg-screen">
      {source ? (
        <KeyboardPaddedBody>
          <WebView<object>
            ref={view}
            source={attached ? source : EMPTY}
            onLoad={
              attached
                ? undefined
                : ({ nativeEvent }: { nativeEvent: { url: string; target?: number } }) =>
                    void attach(nativeEvent.target ?? -1)
            }
            style={{ flex: 1 }}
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
        </KeyboardPaddedBody>
      ) : null}
      {ready ? null : (
        <View className="absolute inset-0 items-center justify-center bg-screen">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
