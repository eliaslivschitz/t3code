import type { StudioPlace } from "@t3tools/client-runtime/studio/protocol";
import { openStudioSession, type StudioSession } from "@t3tools/client-runtime/studio/session";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { type EdgeInsets, Text, useKeyboardInset, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { type RunScript, WebView } from "../../ui/WebView.tsx";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands.ts";
import { createStudioHost } from "./studioHost.ts";
import studioPage from "./studioPage.generated.ts";

const PAGE_URL = "https://studio.t3.invalid/";
const SOURCE = { html: studioPage, baseURL: PAGE_URL };
const CENTERED = { alignItems: "center", justifyContent: "center", gap: 12 } as const;

type Params = SettingsRoutes["Studio"];

// Android's WebView follows the phone's theme and not the app's, and older ones do not fill
// env(safe-area-inset-*).
function frameScript(insets: EdgeInsets, appearance: "light" | "dark") {
  const variables = (["top", "bottom", "left", "right"] as const).map(
    (side) => `s.setProperty("--t3-safe-${side}","${insets[side]}px");`,
  );
  return `{const s=document.documentElement.style;s.colorScheme="${appearance}";${variables.join("")}}`;
}

function placeOf(params: Params): StudioPlace | undefined {
  return params?.feature === undefined ? undefined : { ...params, feature: params.feature };
}

export function StudioScreen() {
  const params = useRoute().params as Params;
  return <StudioContent params={params} />;
}

export function ThreadStudio({ onClose }: { readonly onClose: () => void }) {
  return <StudioContent params={undefined} onClose={onClose} />;
}

interface StudioContentProps {
  readonly params: Params;
  readonly onClose?: () => void;
}

function StudioContent(props: StudioContentProps) {
  const [attempt, setAttempt] = useState(0);
  return <StudioPage key={attempt} {...props} onRetry={() => setAttempt((count) => count + 1)} />;
}

function StudioPage(props: StudioContentProps & { readonly onRetry: () => void }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { params, onClose } = props;
  const focused = useIsFocused();
  const visible = useAppForeground() && focused;
  const safeArea = useSafeArea("top", "left", "right");
  const bottom = useBottomInset();
  const keyboard = useKeyboardInset();
  // The keyboard covers the bar at the bottom of the screen.
  const frame = frameScript(
    { ...safeArea, bottom: onClose || keyboard > 0 ? 0 : bottom },
    theme.appearance,
  );

  const run = useRef<RunScript | null>(null);
  const session = useRef<StudioSession | null>(null);
  const shownParams = useRef(params);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => session.current?.setActive(visible), [visible]);
  // A link can send the page that is already open to another place.
  useEffect(() => {
    if (shownParams.current === params) return;
    shownParams.current = params;
    const place = placeOf(params);
    if (place) session.current?.show(place);
  }, [params]);
  // A script in the page can fail before its first message.
  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(() => setFailed(true), 15_000);
    return () => clearTimeout(timeout);
  }, [ready]);
  useEffect(() => {
    if (ready) run.current?.(frame);
  }, [ready, frame]);
  useEffect(() => {
    if (failed && !onClose) return;
    navigation.setOptions({
      onAndroidBackPress: () => {
        if (!session.current?.back()) {
          if (onClose) onClose();
          else navigation.goBack();
        }
      },
    });
    return () => navigation.setOptions({ onAndroidBackPress: undefined });
  }, [navigation, failed, onClose]);
  useHardwareKeyboardCommand("back", () => {
    if (session.current?.back()) return true;
    if (!onClose) return false;
    onClose();
    return true;
  });

  if (failed)
    return (
      <View layout={{ flex: 1, ...CENTERED }} style={{ background: theme.screen }}>
        <Text fontSize={16} color={theme.foreground}>
          {m(msg("The studio did not open."))}
        </Text>
        <View layout={{ flexDirection: "row", gap: 12 }}>
          <Button label={m(msg("Retry"))} onPress={props.onRetry} />
          <Button tone="text" label={m(msg("Close"))} onPress={onClose ?? (() => navigation.goBack())} />
        </View>
      </View>
    );
  return (
    <View
      layout={{
        flex: 1,
        // WebKit makes room for the keyboard itself.
        paddingBottom: Platform.OS === "android" && keyboard > 0 ? bottom + keyboard : 0,
      }}
      style={{ background: theme.screen }}
    >
      <WebView
        source={SOURCE}
        allowedURLs={["about:blank", PAGE_URL]}
        layout={{ flex: 1 }}
        nested
        injectedScript={frame}
        onAttach={(_post, runScript) => {
          const opened = openStudioSession(
            createStudioHost(onClose ?? (() => navigation.goBack())),
            (message) => {
              if (message.t === "ready") setReady(true);
              // `postToPage` leaves out the source on Android, and the page takes nothing without it.
              runScript(
                `window.dispatchEvent(new MessageEvent("message",{source:window.parent,data:${JSON.stringify(message)}}));`,
              );
            },
            placeOf(params),
          );
          run.current = runScript;
          session.current = opened;
          return () => {
            run.current = null;
            session.current = null;
            opened.close();
          };
        }}
        onMessage={(data) => session.current?.receive(data)}
        onLoadError={() => setFailed(true)}
        onTerminate={() => setFailed(true)}
      />
      {ready ? null : (
        <View
          layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...CENTERED }}
          style={{ background: theme.screen }}
        >
          <ActivityIndicator />
        </View>
      )}
    </View>
  );
}
