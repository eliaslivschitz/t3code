import { installCameraCanvases } from "./features/camera/cameraCanvases";
import { installEditDownloads } from "./features/camera/editDownloads";
import { installLitePairHost } from "./features/connection/litePairHost";
import { installPermissionUpdateNotice } from "./features/connection/permissionUpdateNotice";
import { installTailscaleSignIn } from "./features/connection/tailscaleSignIn";
import { installComposerAttachmentUploads } from "./state/composer-attachment-uploads";
import { installThreadOutboxDelivery } from "./state/threadOutboxDelivery";
import Constants from "expo-constants";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { requireNativeModule } from "expo";
import { getMessages, msg, useLocale } from "gt-react-native";
import { Activity, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform, StatusBar } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  CommonActions,
  createPathConfigForStaticNavigation,
  createStaticNavigation,
  getActionFromState,
  getStateFromPath,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import * as Function from "effect/Function";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { liteEnvironmentId, liteThreadId } from "./features/connection/lite";
import { PlusFoldCoverObserver } from "./native/PlusFoldCoverObserver";
import { isPlusFold } from "./features/layout/plus-fold";
import { ThreadRouteScreen } from "./features/threads/ThreadRouteScreen";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";

import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { ProjectChipIconRasterizer } from "./native/ProjectChipIconImages";
import { ThreadArrangementHost } from "./features/threads/ThreadArrangementSheet";
import * as Dialog from "./components/ui/Dialog";
import { useAuth } from "@clerk/expo";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subscribeMovedThreadDrafts } from "@t3tools/client-runtime/state/peerLinks";
import { environmentCatalog } from "./connection/catalog";
import { AccountSheetHost } from "./features/layout/account-presentation";
import { CloudAuthProvider, loadCloudAccount } from "./features/cloud/CloudAuthProvider";
import { prepareNativeShowcaseCapture } from "./features/showcase/nativeShowcaseScene";
import { installShowcaseCapture } from "./features/showcase/ShowcaseCaptureCoordinator";
import {
  presentPendingIncomingShare,
  pruneIncomingShareImports,
  startIncomingShareInbox,
} from "./features/sharing/IncomingShareProvider";
import { installDoneThreadAppBadge } from "./features/agent-awareness/appBadgeSync";
import { installReadThreadAlertCleanup } from "./features/agent-awareness/readThreadAlerts";
import {
  installAgentNotificationNavigation,
  setAgentNotificationPathname,
} from "./features/agent-awareness/notificationNavigation";
import {
  installAppShortcuts,
  republishAppShortcuts,
  recordAppShortcutNavigationState,
} from "./features/shortcuts/appShortcutsRuntime";
import {
  AppearancePreferencesProvider,
  installAppearanceRuntime,
  useAppearancePreferences,
} from "./features/settings/appearance/AppearancePreferencesProvider";
import { installAgentThreadRowLayout } from "./features/threads/agentThreadRowLayout";
import { RootStack, rootPathnameFromState, workspaceLocationFromState } from "./Stack";
import { I18nProvider } from "./i18n/I18nProvider";
import { appAtomRegistry } from "./state/atom-registry";
import { magicComposerSync } from "./state/magicComposerSync";
import { userSettingsSync } from "./state/userSettingsSync";
import { skillLibrarySync } from "./state/skillLibrarySync";
import {
  moveComposerDraftContent,
  subscribeComposerDraftModelReconciliation,
  unsentComposerDraftKeysAtom,
} from "./state/use-composer-drafts";
import { installThreadPageSync } from "./state/threadPageCache";
import {
  environmentThreadShells,
  appOpenedAtAtom,
  installIdleThreadPages,
  threadEnvironment,
} from "./state/threads";
import { environmentShell, shellCachesReadAtom } from "./state/shell";
import { OverlayPortalHost } from "./components/ui/OverlayPortal";
import { useControlTheme } from "./components/ui/useControlTheme";
import { preloadWelcomeArt } from "./components/ui/WelcomeIntro";
import {
  consumeInitialAppURL,
  restoreDraftLinkState,
  shouldHandleAppLink,
  takeCachedAndroidNotificationPath,
} from "./lib/appLinking";
import { consumeAndroidLaunchIntent } from "./native/androidLaunchIntent";
import { hasCloudPublicConfig } from "./features/cloud/publicConfig";
import { WelcomeAfterSignOut } from "./features/connection/WelcomeRouteScreen";
import { takeScheduledTaskNewLink } from "./features/settings/scheduled-task-editor-state";
import {
  pairingFormLinkAction,
  startDevAutoConnect,
  withoutPairingTarget,
} from "./features/connection/devAutoConnect";
import {
  resolvePendingNewTaskPromptLink,
  takeNewTaskPromptLink,
} from "./features/prompt-links/newTaskPromptLink";
import { promptLinkMobilePath } from "./features/prompt-links/prompt-link-model";
import { PromptLinkOpenerContext } from "./features/prompt-links/PromptLinkOpenerContext";
import {
  resolvePendingThreadPromptLink,
  takeThreadPromptLink,
} from "./features/prompt-links/threadPromptLink";
import {
  disposeOnFoundationReplace,
  type FoundationHotModule,
} from "./lib/foundation-fast-refresh";
import {
  holdLaunchSplashForWelcome,
  launchSplashWelcomeHeld,
  markLaunchSplashHidden,
  useLaunchSplashWelcomeHeld,
} from "./lib/launch-splash";
import { useMobileNavigationTheme } from "./lib/useMobileNavigationTheme";
import { installUiRuntimeMemoryWarningGc } from "./lib/useUiRuntimeMemoryWarningGc";
import { SubscriptionUsageCoordinator } from "./widgets/SubscriptionUsageCoordinator";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator";
import { installSubscriptionUsageRefresh } from "./widgets/useSubscriptionUsage";
import { GlobalVoiceInputControl } from "./features/voice-input/GlobalVoiceInputControl";
import {
  launchSplashHomeRowsPending,
  settleLaunchSplashHomeRows,
  splashCanHide,
  useLaunchSplashHomeRowsPending,
} from "./features/home/home-launch-splash";
import {
  restoreSettingsLinkState,
  settingsLinkAction,
} from "./features/settings/settings-navigation";
import {
  hydrateWorkspaceSelections,
  launchWorkspaceURL,
  markWorkspaceThreadReopened,
  recordWorkspaceSelections,
  settingsLinkPage,
} from "./features/layout/workspace/workspace-selection-store";
import { workspaceDetailLinkAction } from "./features/layout/workspace/workspace-detail-selection";
import { studioLinkAction } from "./features/studio/openStudio";
import { NativeLayoutMetricsProvider } from "./native/native-layout-metrics";
import {
  attachRootNavigation,
  flushRootNavigationQueue,
  linkToRootPath,
  rootNavigationRef,
  whenRootNavigationReady,
} from "./lib/rootNavigation";
import { pruneNewTaskFlowStates } from "./features/threads/new-task-flow-state";
import { pruneNewTaskBranchCheckouts } from "./features/threads/NewTaskDraftRouteScreen";
import { installBackgroundThreadSync, savesEveryThread } from "./connection/background-thread-sync";
import { installHotThreadKeepAlive } from "./state/hot-thread-keep-alive";
import { installAppUpdateChecks } from "./features/updates/app-updates";
import { installPrivateUpdates } from "./features/updates/private-updates";
import { takeRestartURL } from "./features/updates/restart-place";
import { installStoreUpdateChecks } from "./features/app-store/storeUpdate";
import { markLaunchSettled } from "./lib/launchSettled";
import { perfProbe } from "./features/development/perf-probe-hooks";

import "../global.css";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  prepareNativeShowcaseCapture();
}

void hydrateWorkspaceSelections();

const linkingConfig = {
  initialRouteName: "Home",
  screens: createPathConfigForStaticNavigation(RootStack, { initialRouteName: "Home" }) ?? {},
} as const;

function getAppStateFromPath(path: string, options: Parameters<typeof getStateFromPath>[1]) {
  return Function.pipe(
    getStateFromPath(path, options),
    (state) => restoreDraftLinkState(state, path),
    (state) => restoreSettingsLinkState(state, settingsLinkPage()),
    takeThreadPromptLink,
    takeNewTaskPromptLink,
    withoutPairingTarget,
    startDevAutoConnect,
    takeScheduledTaskNewLink,
  );
}

// The workspace linking effect disconnects while Activity hides it on the cover.
const pendingFoldURLs: string[] = [];
let workspaceURLListener: ((url: string) => void) | undefined;
const foldURLSubscription = isPlusFold
  ? Linking.addEventListener("url", ({ url }) => {
      if (workspaceURLListener) workspaceURLListener(url);
      else pendingFoldURLs.push(url);
    })
  : undefined;

const appLinking = {
  prefixes: [
    Linking.createURL("/"),
    "t3code://",
    "t3code-dev://",
    "t3code-preview://",
    "t3code-plus://",
    DEFAULT_HOSTED_APP_URL,
  ],
  config: { initialRouteName: "Home" },
  filter: (url: string) => shouldHandleAppLink(url, hasCloudPublicConfig()),
  ...(Platform.OS === "android" && {
    subscribe(listener: (url: string) => void) {
      const receive = (url: string) => {
        if (rootNavigationRef.isReady()) takeCachedAndroidNotificationPath(Linking, url);
        listener(url);
      };
      if (isPlusFold) {
        workspaceURLListener = receive;
        for (const url of pendingFoldURLs.splice(0)) receive(url);
        return () => {
          if (workspaceURLListener === receive) workspaceURLListener = undefined;
        };
      }
      const subscription = Linking.addEventListener("url", ({ url }) => receive(url));
      return () => subscription.remove();
    },
  }),
  getInitialURL: async () =>
    (await consumeInitialAppURL({
      getInitialURL: () => Linking.getInitialURL(),
      clearInitialURL: () => Linking.clearInitialURL(),
      consumeNativeLaunchIntent: () => consumeAndroidLaunchIntent("url"),
      cloudConfigured: hasCloudPublicConfig(),
      isAndroid: Platform.OS === "android",
    })) ??
    takeRestartURL() ??
    (await launchWorkspaceURL()),
  getActionFromState: (
    state: Parameters<typeof getActionFromState>[0],
    options: Parameters<typeof getActionFromState>[1],
  ): ReturnType<typeof getActionFromState> => {
    const current = rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : undefined;
    const selection = workspaceDetailLinkAction(state);
    // A link to a chat is a choice of that chat, also when the app had reopened that same chat.
    if (selection?.payload.detail.name === "Thread") markWorkspaceThreadReopened(undefined);
    return (
      // Our router handles the selection; React Navigation's type only lists its own actions.
      (selection as ReturnType<typeof getActionFromState>) ??
      pairingFormLinkAction(state, current) ??
      settingsLinkAction(state, current) ??
      (studioLinkAction(state) as ReturnType<typeof getActionFromState>) ??
      getActionFromState(state, options)
    );
  },
  getStateFromPath: getAppStateFromPath,
};

function appLinkAction(href: string): NavigationAction {
  const state = getAppStateFromPath(href, linkingConfig);
  if (!state) throw new Error(`Failed to parse the href to a navigation state (${href}).`);
  return appLinking.getActionFromState(state, linkingConfig) ?? CommonActions.reset(state);
}

function linkToAppPath(href: string): void {
  linkToRootPath(href, appLinkAction);
}

async function openPromptLink(appPath: string): Promise<boolean> {
  try {
    linkToAppPath(promptLinkMobilePath(appPath));
    return true;
  } catch (error) {
    // A page can hold a link whose path does not decode.
    console.error("[app-linking] failed to open a prompt link", error);
    const m = await getMessages();
    Dialog.alert(m(msg("Could not open link")));
    return false;
  }
}

/** The cover only has the assistant's chat, so the link waits for the workspace to show. */
async function openPromptLinkFromCover(appPath: string): Promise<void> {
  if (!(await openPromptLink(appPath))) return;
  const m = await getMessages();
  Dialog.alert(m(msg("Unfold your phone to open this link")));
}

const Navigation = createStaticNavigation(RootStack);

const CoverNavigation = createStaticNavigation(
  createNativeStackNavigator({
    screenOptions: { headerShown: false },
    screens: {
      Thread: {
        screen: ThreadRouteScreen,
        initialParams: { environmentId: liteEnvironmentId, threadId: liteThreadId },
      },
    },
  }),
);

function handleNavigationStateChange(state: NavigationState | undefined, cover: boolean): void {
  recordWorkspaceSelections(state);
  presentPendingIncomingShare();
  resolvePendingNewTaskPromptLink(state);
  resolvePendingThreadPromptLink(state);
  if (!state) return;
  // A launch that opens another route has no Home rows for the splash to wait for.
  if (state.routes[state.index]?.name !== "Home") settleLaunchSplashHomeRows();
  if (!cover) setAgentNotificationPathname(workspaceLocationFromState(state).pathname);
  recordAppShortcutNavigationState(state);
  pruneNewTaskFlowStates(state);
  pruneNewTaskBranchCheckouts(state);
  pruneIncomingShareImports(state);
}

function handleNavigationReady(cover: boolean): void {
  handleNavigationStateChange(rootNavigationRef.getRootState(), cover);
  flushRootNavigationQueue();
  if (Platform.OS === "android") {
    // Expo caches a tap even when the URL event arrives before navigation mounts.
    const path = takeCachedAndroidNotificationPath(Linking);
    if (path) linkToAppPath(path);
  }
}

declare const module: { readonly hot?: FoundationHotModule } | undefined;

/** Keeps when the app was last opened; null while it is in the background. */
function installAppOpenedAt(): () => void {
  appAtomRegistry.set(appOpenedAtAtom, AppState.currentState === "background" ? null : 0);
  const subscription = AppState.addEventListener("change", (state) => {
    appAtomRegistry.update(appOpenedAtAtom, (openedAt) =>
      state === "background" ? null : (openedAt ?? Date.now()),
    );
  });
  return () => subscription.remove();
}

const appServiceDisposers = [
  installAppOpenedAt(),
  installUiRuntimeMemoryWarningGc(),
  subscribeComposerDraftModelReconciliation({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.threadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    shellStateAtom: environmentShell.stateAtom,
    pendingThreadIdsAtom: threadEnvironment.pendingThreadIdsAtom,
  }),
  subscribeMovedThreadDrafts({
    registry: appAtomRegistry,
    draftKeysAtom: unsentComposerDraftKeysAtom,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    move: (from, to) => moveComposerDraftContent(scopedThreadKey(from), scopedThreadKey(to)),
  }),
  installAppearanceRuntime(),
  installAgentThreadRowLayout(),
  magicComposerSync.start(appAtomRegistry),
  userSettingsSync.start(appAtomRegistry),
  skillLibrarySync.start(appAtomRegistry),
  installSubscriptionUsageRefresh(),
  installBackgroundThreadSync(),
  installHotThreadKeepAlive(),
  installPermissionUpdateNotice(),
  installTailscaleSignIn(),
  installThreadOutboxDelivery(),
  installIdleThreadPages(savesEveryThread),
  installThreadPageSync(savesEveryThread),
  installComposerAttachmentUploads(),
  installEditDownloads(),
  installCameraCanvases(),
  startIncomingShareInbox(),
  installAgentNotificationNavigation(linkToAppPath),
  installDoneThreadAppBadge(),
  installReadThreadAlertCleanup(),
  installAppShortcuts(linkToAppPath),
  installAppUpdateChecks(),
  installPrivateUpdates(),
  ...(Constants.expoConfig?.extra?.appVariant === "plus" ? [installLitePairHost()] : []),
  installStoreUpdateChecks(),
  installShowcaseCapture(rootPathnameFromState),
];
disposeOnFoundationReplace(typeof module === "undefined" ? undefined : module.hot, () => {
  foldURLSubscription?.remove();
  for (const dispose of appServiceDisposers) dispose();
});

// Cached shells are local reads that end in a fraction of this time; the limit keeps a failed
// read, or a list that does not lay out, from holding the splash screen.
const SPLASH_WAIT_MS = 1_500;
// Bundled images decode in a few frames; Welcome must open before the splash hold ends.
const WELCOME_PRELOAD_MS = 1_500;

function ConnectLaunch() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const empty = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) =>
    catalog.isReady ? catalog.entries.size === 0 : undefined,
  );
  const pending = !isSignedIn && (empty === undefined || (empty && !isLoaded));
  const decided = useRef(false);
  const { colorScheme } = useControlTheme();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Choose the first route once, even when account restoration outlasts the native splash.
  useLayoutEffect(() => {
    if (decided.current || pending) return;
    decided.current = true;
    if (!empty || isSignedIn) return;
    whenRootNavigationReady(() => {
      // A notification or link already chose its own destination.
      const routes = rootNavigationRef.getRootState()?.routes;
      if (routes?.length !== 1 || routes[0]?.name !== "Home") return;
      holdLaunchSplashForWelcome();
      // Welcome opens over the splash, so its first frame must already hold the decoded artwork.
      void Promise.race([
        preloadWelcomeArt(colorScheme).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, WELCOME_PRELOAD_MS)),
      ]).then(() => {
        const current = rootNavigationRef.getRootState()?.routes;
        if (current?.length === 1 && current[0]?.name === "Home") {
          rootNavigationRef.navigate("Welcome");
        }
      });
    });
  }, [colorScheme, pending, empty, isSignedIn]);

  return <SplashScreenCoordinator welcomePending={pending} />;
}

function SplashScreenCoordinator({
  welcomePending = false,
}: {
  readonly welcomePending?: boolean;
}) {
  const { isReady } = useAppearancePreferences();
  const shellCachesRead = useAtomValue(shellCachesReadAtom);
  const homeRowsPending = useLaunchSplashHomeRowsPending();
  const [waitEnded, setWaitEnded] = useState(false);
  const welcomeHeld = useLaunchSplashWelcomeHeld();
  const hidden = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the limit on how long the native splash screen waits for cached shells and their rows
  useEffect(() => {
    const timer = setTimeout(() => setWaitEnded(true), SPLASH_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the native splash screen once preferences have loaded and the cached rows are laid out
  useEffect(() => {
    const canHide = splashCanHide({
      preferencesReady: isReady,
      shellCachesRead,
      // Home holds the splash in a layout effect of the commit that gives it rows. That can be
      // this commit, after this render read the store.
      homeRowsPending: homeRowsPending || launchSplashHomeRowsPending(),
      waitEnded,
    });
    if (!canHide || hidden.current || (welcomePending && !waitEnded)) return;
    // Launch chose Welcome in a layout effect of this commit; wait for it to draw frame 0.
    if (welcomeHeld || launchSplashWelcomeHeld()) return;
    hidden.current = true;
    settleLaunchSplashHomeRows();
    void SplashScreen.hide();
    markLaunchSplashHidden();
    // hide() lets Android draw. Give the first frame a chance to paint before other startup work.
    requestAnimationFrame(() => requestAnimationFrame(markLaunchSettled));
  }, [isReady, shellCachesRead, homeRowsPending, waitEnded, welcomeHeld, welcomePending]);

  return null;
}

function QuickActionsLanguage() {
  const locale = useLocale();
  const publishedLocale = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the launcher keeps quick action titles from the last publish, so a language switch republishes them
  useEffect(() => {
    if (Platform.OS !== "android" || publishedLocale.current === locale) return;
    publishedLocale.current = locale;
    republishAppShortcuts();
  }, [locale]);
  return null;
}

/** For the roots of index.ts that open without App. */
export { loadCloudAccount };

export default function App() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <CloudAuthProvider>
        <AppearancePreferencesProvider>
          <I18nProvider>
            <AppContent />
          </I18nProvider>
        </AppearancePreferencesProvider>
      </CloudAuthProvider>
    </RegistryContext.Provider>
  );
}

function AppContent() {
  const { themeAppearance, themeMode, isReady } = useAppearancePreferences();
  const navigationTheme = useMobileNavigationTheme();
  const [cover, setCover] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resume queued notification navigation when Activity reconnects the workspace ref
  useEffect(() => {
    if (!isPlusFold) return;
    if (cover) {
      setAgentNotificationPathname(
        `/threads/${encodeURIComponent(liteEnvironmentId)}/${encodeURIComponent(liteThreadId)}`,
      );
    } else if (rootNavigationRef.isReady()) {
      const state = rootNavigationRef.getRootState();
      if (state) setAgentNotificationPathname(workspaceLocationFromState(state).pathname);
      flushRootNavigationQueue();
    }
  }, [cover]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android draws the next launch splash before JS can restore the saved theme.
  useEffect(() => {
    if (Platform.OS !== "android" || !isReady) return;
    void requireNativeModule<{ setApplicationNightMode(mode: string): Promise<void> }>(
      "T3NativeControls",
    ).setApplicationNightMode(themeMode);
  }, [isReady, themeMode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the Android navigation bar to the app theme, as StatusBar does for the status bar
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void requireNativeModule<{ setNavigationBarStyle(light: boolean): Promise<void> }>(
      "T3NativeControls",
    ).setNavigationBarStyle(themeAppearance === "light");
  }, [themeAppearance]);

  return (
    <>
      <PlusFoldCoverObserver onChange={setCover} />
      {hasCloudPublicConfig() ? <ConnectLaunch /> : <SplashScreenCoordinator />}
      <QuickActionsLanguage />
      <SubscriptionUsageCoordinator />
      <ConnectDeviceApprovalCoordinator />
      <GestureHandlerRootView
        className="flex-1"
        style={
          Platform.OS === "android"
            ? { flex: 1, backgroundColor: navigationTheme.colors.background }
            : undefined
        }
        onTouchStartCapture={perfProbe?.touchStart}
        onTouchEndCapture={perfProbe?.touchEnd}
        onTouchCancelCapture={perfProbe?.touchEnd}
      >
        <KeyboardProvider statusBarTranslucent>
          <SafeAreaProvider>
            <StatusBar barStyle={themeAppearance === "dark" ? "light-content" : "dark-content"} />
            {/* native-stack needs the theme's dark flag to select dark native headers. */}
            <GlobalVoiceInputControl>
              <NativeLayoutMetricsProvider>
                <PromptLinkOpenerContext value={openPromptLink}>
                  <Activity mode={cover ? "hidden" : "visible"}>
                    <Navigation
                      ref={attachRootNavigation}
                      linking={appLinking}
                      onReady={() => handleNavigationReady(cover)}
                      theme={navigationTheme}
                      onStateChange={(state) => handleNavigationStateChange(state, cover)}
                    />
                  </Activity>
                </PromptLinkOpenerContext>
                {cover && (
                  <PromptLinkOpenerContext value={openPromptLinkFromCover}>
                    <CoverNavigation theme={navigationTheme} />
                  </PromptLinkOpenerContext>
                )}
                <Dialog.Host />
                <ThreadArrangementHost />
                <AccountSheetHost />
                <ProjectChipIconRasterizer />
              </NativeLayoutMetricsProvider>
            </GlobalVoiceInputControl>
            <OverlayPortalHost />
            {hasCloudPublicConfig() ? <WelcomeAfterSignOut /> : null}
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </>
  );
}
