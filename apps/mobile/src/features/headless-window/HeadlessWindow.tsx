import { RegistryContext } from "@effect/atom-react";
import {
  BaseNavigationContainer,
  createNavigationContainerRef,
  createPathConfigForStaticNavigation,
  getStateFromPath,
  LocaleDirContext,
} from "@react-navigation/native";
import { useEffect, useState } from "react";
import { DeviceEventEmitter, I18nManager } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { OverlayPortalHost, OverlayPortalScope } from "../../components/ui/OverlayPortal";
import { restoreDraftLinkState } from "../../lib/appLinking";
import { OwnsHardwareBackContext } from "../../lib/backHandler";
import { WindowNavigationContext } from "../../lib/rootNavigation";
import { useMobileNavigationTheme } from "../../lib/useMobileNavigationTheme";
import { NativeLayoutMetricsProvider } from "../../native/native-layout-metrics";
import { RootStack } from "../../Stack";
import { appAtomRegistry } from "../../state/atom-registry";
import { CloudAuthProvider } from "../cloud/CloudAuthProvider";
import { I18nProvider } from "../../i18n/I18nProvider";
import { AppearancePreferencesProvider } from "../settings/appearance/AppearancePreferencesProvider";

const RootNavigator = RootStack.getComponent();

const pathConfig = {
  initialRouteName: "Home",
  screens: createPathConfigForStaticNavigation(RootStack, { initialRouteName: "Home" }) ?? {},
} as const;

const stateAt = (path: string) => restoreDraftLinkState(getStateFromPath(path, pathConfig), path);

/**
 * The window agents look at on a display of its own (HeadlessWindow.kt). It leaves out what the real
 * window owns: the root navigation ref, notification routing, the splash screen, dialogs, and voice.
 */
export function HeadlessWindow({ path }: { readonly path: string }) {
  const [opened, setOpened] = useState({ path, count: 0 });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native side asks an open window for another screen
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener("t3HeadlessWindowOpen", (next: string) => {
      setOpened(({ count }) => ({ path: next, count: count + 1 }));
    });
    return () => subscription.remove();
  }, []);

  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <CloudAuthProvider>
        <AppearancePreferencesProvider>
          <I18nProvider>
            {/* Each open starts afresh, so a tab or a menu left from before never shows. */}
            <HeadlessWindowContent key={opened.count} path={opened.path} />
          </I18nProvider>
        </AppearancePreferencesProvider>
      </CloudAuthProvider>
    </RegistryContext.Provider>
  );
}

function HeadlessWindowContent({ path }: { readonly path: string }) {
  const theme = useMobileNavigationTheme();
  const [navigation] = useState(() =>
    createNavigationContainerRef<ReactNavigation.RootParamList>(),
  );
  const [initialState] = useState(() => stateAt(path));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native side sends Back to this window only
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener("t3HeadlessWindowBack", () => {
      if (navigation.canGoBack()) navigation.goBack();
    });
    return () => subscription.remove();
  }, [navigation]);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <KeyboardProvider statusBarTranslucent>
        <SafeAreaProvider>
          <NativeLayoutMetricsProvider>
            <OwnsHardwareBackContext value={false}>
              <WindowNavigationContext value={navigation}>
                <OverlayPortalScope>
                  <LocaleDirContext value={I18nManager.isRTL ? "rtl" : "ltr"}>
                    {/* NavigationContainer would also take Back, for whichever root mounted last. */}
                    <BaseNavigationContainer
                      ref={navigation}
                      initialState={initialState}
                      theme={theme}
                    >
                      <RootNavigator />
                    </BaseNavigationContainer>
                  </LocaleDirContext>
                  <OverlayPortalHost />
                </OverlayPortalScope>
              </WindowNavigationContext>
            </OwnsHardwareBackContext>
          </NativeLayoutMetricsProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
