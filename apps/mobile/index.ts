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
import { createElement, useEffect, useState, type ComponentType } from "react";
import { AppRegistry, LogBox, Platform } from "react-native";

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

let loadedApp: ComponentType | null = null;
let loadAppPromise: Promise<ComponentType> | null = null;

function loadApp(): ComponentType {
  if (loadedApp !== null) return loadedApp;
  require("react-native-gesture-handler");
  const { featureFlags } = require("react-native-screens") as typeof import("react-native-screens");
  // Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
  featureFlags.experiment.synchronousScreenUpdatesEnabled = true;
  loadedApp = (require("./src/App") as typeof import("./src/App")).default;
  return loadedApp;
}

function startAppLoad(): Promise<ComponentType> {
  loadAppPromise ??= Promise.all([waitForEarlyStartup(), startWaitingUpdate()]).then(loadApp);
  return loadAppPromise;
}

void startAppLoad();

function LaunchRoot() {
  const [App, setApp] = useState<ComponentType | null>(() => loadedApp);
  useEffect(() => {
    if (App !== null) return;
    let active = true;
    void startAppLoad().then((resolved) => {
      if (active) setApp(() => resolved);
    });
    return () => {
      active = false;
    };
  }, [App]);
  return App === null ? null : createElement(App);
}

registerRootComponent(LaunchRoot);
if (Platform.OS === "android") {
  AppRegistry.registerComponent("T3Dictation", () => {
    // The dictation window has no splash screen to release the on-device speech probe.
    markLaunchSettled();
    return (
      require("./src/features/voice-input/FloatingDictation") as typeof import("./src/features/voice-input/FloatingDictation")
    ).FloatingDictation;
  });
}
