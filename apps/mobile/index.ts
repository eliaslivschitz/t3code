// Must stay first: the render counter and behavior probe wrap the DevTools hook before any React commit.
import "./src/features/development/render-counter-entry";
import "./src/features/development/behavior-probe-entry";
// Crash reporting loads preferences, which can load GT and capture Hermes's Intl constructors.
import "./src/i18n/intl-polyfills";
import "./src/features/files/text-decoder-polyfill";
import "./src/i18n/initializeI18n";
// Record errors thrown while the rest of the app loads.
import "./src/features/observability/observe";
// Pin the splash screen and start storage/connection startup before evaluating App's UI graph.
import { markLaunchSettled } from "./src/lib/launchSettled";
import { waitForEarlyStartup } from "./src/startup";
import { startWaitingUpdate } from "./src/features/updates/start-waiting-update";
import { registerRootComponent } from "expo";
import { createElement, useEffect, useState, type ReactNode } from "react";
import { AppRegistry, LogBox, Platform } from "react-native";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

type LoadedApp = Pick<typeof import("./src/App"), "default" | "loadCloudAccount">;

let loadedApp: LoadedApp | null = null;
let loadAppPromise: Promise<LoadedApp> | null = null;

function loadApp(): LoadedApp {
  if (loadedApp !== null) return loadedApp;
  require("react-native-gesture-handler");
  const { featureFlags } = require("react-native-screens") as typeof import("react-native-screens");
  // Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
  featureFlags.experiment.synchronousScreenUpdatesEnabled = true;
  loadedApp = require("./src/App") as typeof import("./src/App");
  return loadedApp;
}

function startAppLoad(): Promise<LoadedApp> {
  loadAppPromise ??= Promise.all([waitForEarlyStartup(), startWaitingUpdate()]).then(loadApp);
  return loadAppPromise;
}

void startAppLoad();

/** A root that shows once the app has loaded, because loading it starts what every root needs. */
function afterAppLoad<Props extends object>(render: (app: LoadedApp, props: Props) => ReactNode) {
  return function LaunchRoot(props: Props) {
    const [app, setApp] = useState(() => loadedApp);
    useEffect(() => {
      if (app !== null) return;
      let active = true;
      void startAppLoad().then((resolved) => {
        if (active) setApp(resolved);
      });
      return () => {
        active = false;
      };
    }, [app]);
    return app && render(app, props);
  };
}

registerRootComponent(afterAppLoad((app) => createElement(app.default)));
if (Platform.OS === "android") {
  AppRegistry.registerComponent("T3Dictation", () => {
    // The dictation window has no splash screen to release the on-device speech probe.
    markLaunchSettled();
    return (
      require("./src/features/voice-input/FloatingDictation") as typeof import("./src/features/voice-input/FloatingDictation")
    ).FloatingDictation;
  });
  AppRegistry.registerHeadlessTask("T3HeadlessWindow", () => () => new Promise<void>(() => {}));
  AppRegistry.registerComponent("T3HeadlessWindow", () => {
    // The window can open before T3 itself, and then no splash screen ends the launch.
    markLaunchSettled();
    return afterAppLoad((_app, props: { readonly path: string }) => {
      const { HeadlessWindow } =
        require("./src/features/headless-window/HeadlessWindow") as typeof import("./src/features/headless-window/HeadlessWindow");
      return createElement(HeadlessWindow, props);
    });
  });
  AppRegistry.registerComponent("T3Assistant", () => {
    markLaunchSettled();
    // The window can open before T3 itself, and signing in is what connects a computer over T3 Connect.
    void startAppLoad().then((app) => app.loadCloudAccount());
    return afterAppLoad(() => {
      const { AssistantSession } =
        require("./src/features/voice-input/AssistantSession") as typeof import("./src/features/voice-input/AssistantSession");
      return createElement(AssistantSession);
    });
  });
}
