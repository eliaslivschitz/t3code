import * as Effect from "effect/Effect";
import { awaitAtomResult } from "@t3tools/client-runtime/state/runtime";
import { useWhatsAppDocument } from "./whatsapp-document-update";
import { createCheckpointSync } from "./chat-checkpoint";
import { chatCheckpointStorage, checkpointBinding } from "./chat-checkpoint-storage";
import { useAtomValue } from "@effect/atom-react";
import { executeOpenWaRequest, isOpenWaRequest } from "@t3tools/client-runtime/state/openwa-bridge";
import { type EnvironmentId, type WhatsAppAccount } from "@t3tools/contracts";
import { whatsAppContextFragment } from "@t3tools/shared/composerContextReferences";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { T, useGT } from "gt-react-native";
import { use, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useHardwareBack } from "../../lib/backHandler";
import { writeComposerContextClipboard } from "../../lib/composerContextClipboard";
import { uuidv4 } from "../../lib/uuid";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";

const INBOX_ORIGIN = "https://openwa.t3.invalid";

async function loadInboxDocument() {
  const asset = await Asset.fromModule(
    require("../../../../../packages/shared/assets/openwa-personal.html"),
  ).downloadAsync();
  if (!asset.localUri) throw new Error("Missing OpenWA inbox document");
  return new File(asset.localUri).text();
}

function setAndroidInsets(target: WebView<object>, top: number, bottom: number) {
  if (Platform.OS === "android") {
    target.injectJavaScript(
      `document.documentElement.style.setProperty("--t3-safe-top","${top}px");document.documentElement.style.setProperty("--t3-safe-bottom","${bottom}px");true;`,
    );
  }
}

function post(target: WebView<object>, data: unknown) {
  target.injectJavaScript(
    `window.dispatchEvent(new MessageEvent("message",{source:window.parent,data:${JSON.stringify(data)}}));true;`,
  );
}

export function WhatsAppInbox({
  environmentId,
  account,
  onRetry,
  onCheckConnection,
}: {
  environmentId: EnvironmentId;
  account: WhatsAppAccount;
  onRetry: () => void;
  onCheckConnection: () => void;
}) {
  const gt = useGT();
  const { top, bottom } = useSafeAreaInsets();
  const [checkpoint] = useState(() =>
    chatCheckpointStorage(checkpointBinding(environmentId, account)),
  );
  const supportsCheckpoint = "supportsChatSync" in account && account.supportsChatSync === true;
  const [syncCheckpoint] = useState(() => createCheckpointSync(checkpoint));
  const activity = use(NativeWorkspaceTabActivityContext);
  const active = activity?.active ?? true;
  const [visibility, setVisibility] = useState({ active, id: 0 });
  if (active !== visibility.active) setVisibility({ active, id: visibility.id + 1 });
  const publishedId = useRef(-1);
  const lang = useFormattingLocale();
  const { themeAppearance } = useAppearancePreferences();
  const view = useRef<WebView<object>>(null);
  const downloaded = useWhatsAppDocument();
  const [displayed, setDisplayed] = useState(downloaded);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [bundledSource, setSource] = useState<{ html: string; baseUrl: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [conversation, setConversation] = useState(false);
  if (downloaded && displayed !== downloaded && !conversation && pendingWrites === 0) {
    setDisplayed(downloaded);
    setReady(false);
    setFailed(false);
  }
  const source = useMemo(
    () => (displayed ? { html: displayed.html, baseUrl: INBOX_ORIGIN + "/" } : bundledSource),
    [displayed, bundledSource],
  );
  const controls = useWorkspaceTabControls();
  const publishConversation = useEffectEvent((open: boolean) => {
    controls?.dispatch({ type: "whatsAppConversation", open });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The Android workspace owns the dock outside this WebView.
  useEffect(() => {
    if (Platform.OS !== "android" || !conversation || failed) return;
    publishConversation(true);
    return () => publishConversation(false);
  }, [conversation, failed]);
  const canSend = useAtomValue(serverEnvironment.whatsappSend.permissionAtom(environmentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expo resolves the bundled HTML asset to a platform-specific local file.
  useEffect(() => {
    let active = true;
    if (displayed) return;
    void loadInboxDocument().then(
      (html) => {
        if (active) setSource({ html, baseUrl: INBOX_ORIGIN + "/" });
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [displayed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- An embedded script can fail before it posts its first bridge message.
  useEffect(() => {
    if (!source || ready) return;
    const timeout = setTimeout(() => setFailed(true), 15000);
    return () => clearTimeout(timeout);
  }, [source, ready]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The retained WebView pauses reads while hidden and revalidates its chat grant when shown again.
  useEffect(() => {
    if (!ready || !view.current || publishedId.current === visibility.id) return;
    publishedId.current = visibility.id;
    post(view.current, { type: "openwa-active", ...visibility });
  }, [ready, visibility]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publish changed system and floating-tab insets to the retained document after a fold or rotation.
  useEffect(() => {
    if (ready && view.current) setAndroidInsets(view.current, top, bottom);
  }, [ready, top, bottom]);
  useHardwareBack(active && conversation, () => {
    if (!view.current) return false;
    post(view.current, { type: "openwa-back" });
    return true;
  });
  async function receive(event: WebViewMessageEvent) {
    const target = view.current;
    if (!target || event.nativeEvent.url.replace(/\/$/, "") !== INBOX_ORIGIN) return;
    let message: unknown;
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || !("type" in message)) return;
    if (message.type === "openwa-ready") {
      setAndroidInsets(target, top, bottom);
      publishedId.current = visibility.id;
      setReady(true);
      post(target, {
        type: "openwa-init",
        account,
        active,
        canSend,
        lang,
        theme: themeAppearance,
        labels: { copy: gt`Copy chat for agent`, draft: gt`Use agent draft` },
      });
      return;
    }
    if (message.type === "openwa-error") {
      if (supportsCheckpoint) void checkpoint.clear().catch(() => undefined);
      setFailed(true);
      return;
    }
    if (message.type === "openwa-view") {
      setConversation("conversation" in message && message.conversation === true);
      return;
    }
    if (!isOpenWaRequest(message)) return;
    if (
      (message.operation === "send" || message.operation === "copy") &&
      activity?.isActive() === false
    ) {
      post(target, { type: "openwa-response", id: message.id, ok: false });
      return;
    }
    const writes =
      message.operation === "send" ||
      (message.operation === "localDraft" && "text" in message.input);
    if (writes) setPendingWrites((count) => count + 1);
    const perform = async () =>
      message.operation === "syncChats" && supportsCheckpoint
        ? await syncCheckpoint(message.input.cursor, async (cursor) => {
            const result = await Effect.runPromise(
              awaitAtomResult(
                appAtomRegistry,
                serverEnvironment.whatsappSyncChats({
                  environmentId,
                  input: { ...account, ...(cursor ? { cursor } : {}) },
                }),
                { refresh: true },
              ),
            );
            if (target !== view.current) throw new Error("WhatsApp view closed");
            return result;
          })
        : await executeOpenWaRequest(
            {
              registry: appAtomRegistry,
              server: serverEnvironment,
              environmentId,
              account,
              newId: uuidv4,
              copy: async (chatId: string, name: string) => {
                const { text, fragment } = whatsAppContextFragment(
                  environmentId,
                  { ...account, chatId },
                  name,
                );
                await writeComposerContextClipboard(text, fragment);
              },
            },
            message,
          );
    await perform()
      .then((data) => {
        if (target === view.current)
          post(target, { type: "openwa-response", id: message.id, ok: true, data });
      })
      .catch(() => {
        if (target === view.current)
          post(target, { type: "openwa-response", id: message.id, ok: false });
      })
      .finally(() => {
        if (writes) setPendingWrites((count) => count - 1);
      });
  }
  if (failed)
    return (
      <View className="flex-1 items-center justify-center gap-3">
        <AppText>
          <T>WhatsApp is unavailable.</T>
        </AppText>
        <Button label={gt`Retry`} onPress={onRetry} />
        <Button tone="text" label={gt`Check connection`} onPress={onCheckConnection} />
      </View>
    );
  if (!source)
    return (
      <View className="flex-1 items-center justify-center">
        <AppActivityIndicator />
      </View>
    );
  const interactive = ready && active;
  return (
    <View className="flex-1">
      <WebView<object>
        key={JSON.stringify([lang, themeAppearance, canSend, displayed?.id])}
        ref={view}
        source={source}
        accessibilityLabel="WhatsApp"
        importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
        accessibilityElementsHidden={!interactive}
        pointerEvents={interactive ? "auto" : "none"}
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="never"
        decelerationRate={webViewDecelerationRate}
        bounces={false}
        incognito
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        originWhitelist={["*"]}
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        onShouldStartLoadWithRequest={(request) => request.url.replace(/\/$/, "") === INBOX_ORIGIN}
        onError={() => setFailed(true)}
        onContentProcessDidTerminate={() => setFailed(true)}
        onRenderProcessGone={() => setFailed(true)}
        onMessage={receive}
      />
      {!ready && (
        <View
          pointerEvents="auto"
          className="absolute inset-0 items-center justify-center bg-screen"
        >
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
