import { LiteAssistantContext } from "./features/connection/LiteAssistantContext";
import { AttachmentFileScreen } from "./features/files/AttachmentFileScreen";
import { ExistingThreadSettingsRouteScreen } from "./features/threads/ThreadSettingsSheet";
import { installComposerAttachmentUploads } from "./state/composer-attachment-uploads";
import { installThreadOutboxDelivery } from "./state/threadOutboxDelivery";
import * as SplashScreen from "expo-splash-screen";
import { requireNativeModule, requireOptionalNativeModule } from "expo";
import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { Platform, StatusBar } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { createStaticNavigation, type StaticParamList } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { RegistryContext } from "@effect/atom-react";
import * as Dialog from "./components/ui/Dialog";
import {
  AppearancePreferencesProvider,
  installAppearanceRuntime,
  useAppearancePreferences,
} from "./features/settings/appearance/AppearancePreferencesProvider";
import { LiteSettingsScreen } from "./features/connection/LiteSettingsScreen";
import { LiteConnectionsScreen } from "./features/connection/LiteConnectionsScreen";
import { LiteThreadEntry, warmLiteSession } from "./features/connection/LiteThreadEntry";
import { installTailscaleSignIn } from "./features/connection/tailscaleSignIn";
import { installPrivateUpdates } from "./features/updates/private-updates";
import { UpdateNotice } from "./features/updates/UpdateNotice";
import { offerPromptLinkInPlus } from "./features/prompt-links/offerPromptLinkInPlus";
import { PromptLinkOpenerContext } from "./features/prompt-links/PromptLinkOpenerContext";
import { ThreadRouteScreen } from "./features/threads/ThreadRouteScreen";
import { SettingsEnvironmentFilterProvider } from "./features/settings/settings-environment-filter";
import { SettingsSkillDetailRouteScreen } from "./features/settings/SettingsSkillDetailRouteScreen";
import { SettingsSkillsRouteScreen } from "./features/settings/SettingsSkillsRouteScreen";
import { SettingsThreadHubRouteScreen } from "./features/settings/SettingsThreadHubRouteScreen";
import { I18nProvider } from "./i18n/I18nProvider";
import { appAtomRegistry } from "./state/atom-registry";
import { subscribeComposerDraftModelReconciliation } from "./state/use-composer-drafts";
import { environmentThreadShells, threadEnvironment } from "./state/threads";
import { environmentShell } from "./state/shell";
import { OverlayPortalHost } from "./components/ui/OverlayPortal";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import { useMobileNavigationTheme } from "./lib/useMobileNavigationTheme";
import { installUiRuntimeMemoryWarningGc } from "./lib/useUiRuntimeMemoryWarningGc";
import { GlobalVoiceInputControl } from "./features/voice-input/GlobalVoiceInputControl";
import { isEmbeddedTailscaleAvailable } from "./lib/native/tailnet";
import { NativeLayoutMetricsProvider } from "./native/native-layout-metrics";
import { attachRootNavigation } from "./lib/rootNavigation";

import "../global.css";

void SplashScreen.preventAutoHideAsync().catch(() => {});

if (Updates.updateId && !Updates.isEmbeddedLaunch) {
  const pair = requireOptionalNativeModule<{
    reportRunningUpdate?(id: string): Promise<void>;
  }>("T3LiteConnection");
  void pair?.reportRunningUpdate?.(Updates.updateId).catch(() => {});
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

const appServiceDisposers = [
  installUiRuntimeMemoryWarningGc(),
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
  }),
  installAppearanceRuntime(),
  warmLiteSession(),
  installThreadOutboxDelivery(),
  installComposerAttachmentUploads(),
  installTailscaleSignIn(),
  installPrivateUpdates(),
];
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  for (const dispose of appServiceDisposers) dispose();
});

const LiteStack = createNativeStackNavigator({
  initialRouteName: "LiteEntry",
  screenOptions: { headerShown: false },
  screens: {
    LiteEntry: LiteThreadEntry,
    Thread: ThreadRouteScreen,
    ThreadAttachment: AttachmentFileScreen,
    ThreadSettingsSheet: ExistingThreadSettingsRouteScreen,
    Settings: LiteSettingsScreen,
    SettingsThreadHub: SettingsThreadHubRouteScreen,
    SettingsSkills: SettingsSkillsRouteScreen,
    SettingsSkillDetail: SettingsSkillDetailRouteScreen,
    Connections: { screen: LiteConnectionsScreen, if: isEmbeddedTailscaleAvailable },
  },
});

export type LiteStackParams = StaticParamList<typeof LiteStack>;

const Navigation = createStaticNavigation(LiteStack);

function Splash() {
  const { isReady } = useAppearancePreferences();
  const [waitEnded, setWaitEnded] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a failed preferences read must not hold the native splash
  useEffect(() => {
    const timer = setTimeout(() => setWaitEnded(true), 1500);
    return () => clearTimeout(timer);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native splash once theme preferences have loaded
  useEffect(() => {
    if (!isReady && !waitEnded) return;
    void SplashScreen.hide();
  }, [isReady, waitEnded]);
  return null;
}

export default function LiteApp() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <AppearancePreferencesProvider>
        <I18nProvider>
          <LiteContent />
        </I18nProvider>
      </AppearancePreferencesProvider>
    </RegistryContext.Provider>
  );
}

function LiteContent() {
  const { themeAppearance, isReady } = useAppearancePreferences();
  const navigationTheme = useMobileNavigationTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the Android navigation bar to the app theme
  useEffect(() => {
    if (Platform.OS !== "android" || !isReady) return;
    void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
      "T3NativeControls",
    ).setNavigationBarStyle(themeAppearance === "light");
  }, [isReady, themeAppearance]);

  return (
    <>
      <Splash />
      <GestureHandlerRootView className="flex-1">
        <KeyboardProvider statusBarTranslucent>
          <SafeAreaProvider>
            <StatusBar barStyle={themeAppearance === "dark" ? "light-content" : "dark-content"} />
            <GlobalVoiceInputControl>
              <NativeLayoutMetricsProvider>
                <LiteAssistantContext value={true}>
                  <PromptLinkOpenerContext value={offerPromptLinkInPlus}>
                    <SettingsEnvironmentFilterProvider open>
                      <Navigation ref={attachRootNavigation} theme={navigationTheme} />
                    </SettingsEnvironmentFilterProvider>
                  </PromptLinkOpenerContext>
                </LiteAssistantContext>
                <UpdateNotice />
                <Dialog.Host />
              </NativeLayoutMetricsProvider>
            </GlobalVoiceInputControl>
            <OverlayPortalHost />
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </>
  );
}
