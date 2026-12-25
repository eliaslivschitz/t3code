import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { canAttachStudioPage, dictationModels } from "../../lib/native/android-control";
import { phoneSteps } from "./phoneSteps";

// The studio's own origin, because what a page downloads belongs to its origin and both use the
// same models.
const ORIGIN = canAttachStudioPage() ? "https://pages.t3plus.invalid" : "https://studio.t3.invalid";

const MODELS = dictationModels();
const EMPTY = { html: "<!doctype html>" };

async function loadPage() {
  const asset = await Asset.fromModule(
    require("../../../../../packages/shared/assets/sound-dictation.html"),
  ).downloadAsync();
  if (!asset.localUri) throw new Error("Missing dictation page");
  return new File(asset.localUri).text();
}

/** The page that runs drawn dictation steps on this phone, while somebody dictates or just did. */
export function PhoneStepsPage({ floating = null }: { floating?: string | null }) {
  const {
    page,
    floating: host,
    native,
  } = useSyncExternalStore(phoneSteps.subscribe, phoneSteps.getSnapshot);
  return page === null || host !== floating ? null : (
    <Page key={page} page={page} native={native} />
  );
}

function Page({ page, native }: { readonly page: number; readonly native: boolean }) {
  const view = useRef<WebView<object>>(null);
  const [attached, setAttached] = useState(!native || !MODELS);
  const [html, setHtml] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expo resolves the bundled HTML asset to a platform-specific local file.
  useEffect(() => {
    let active = true;
    void loadPage().then(
      (loaded) => {
        if (active) setHtml(loaded);
      },
      (error: unknown) => phoneSteps.broken(page, String(error)),
    );
    return () => {
      active = false;
      if (native) MODELS?.release();
    };
  }, [page, native]);
  if (html === null) return null;
  const post = (message: ToStepsPage) => {
    if (!view.current) return phoneSteps.broken(page, "The page is gone.");
    view.current.injectJavaScript(
      `window.dispatchEvent(new MessageEvent("message",{data:${JSON.stringify(message)}}));true;`,
    );
  };
  return (
    // Android stops the scripts of a page that has no size or is not in the window.
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute size-px opacity-0"
    >
      <WebView<object>
        ref={view}
        source={attached ? { html, baseUrl: `${ORIGIN}/` } : EMPTY}
        onLoad={
          attached
            ? undefined
            : ({ nativeEvent }: { nativeEvent: { url: string; target?: number } }) => {
                void MODELS?.attach(nativeEvent.target ?? -1)
                  .catch((error: unknown) => {
                    console.warn("[voice] Native models unavailable", error);
                  })
                  .finally(() => setAttached(true));
              }
        }
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        originWhitelist={["*"]}
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        onShouldStartLoadWithRequest={(request) =>
          (!attached && request.url === "about:blank") || request.url.replace(/\/$/, "") === ORIGIN
        }
        onError={({ nativeEvent }) => phoneSteps.broken(page, nativeEvent.description)}
        onContentProcessDidTerminate={() => phoneSteps.broken(page, "Its process ended.")}
        onRenderProcessGone={() => phoneSteps.broken(page, "Its process ended.")}
        onMessage={({ nativeEvent }) => {
          if (nativeEvent.url.replace(/\/$/, "") !== ORIGIN) return;
          phoneSteps.receive(page, JSON.parse(nativeEvent.data) as FromStepsPage, post);
        }}
      />
    </View>
  );
}
