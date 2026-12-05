import Constants from "expo-constants";
import { Dimensions, Platform } from "react-native";
import { useSyncExternalStore } from "react";

export const isPlusFold =
  Platform.OS === "android" &&
  Constants.expoConfig?.extra?.appVariant === "plus" &&
  /^SM-F971/i.test(Platform.constants.Model);

function subscribe(listener: () => void) {
  if (!isPlusFold) return () => {};
  const subscription = Dimensions.addEventListener("change", listener);
  return () => subscription.remove();
}

export function isPlusFoldCoverDisplay() {
  if (!isPlusFold) return false;
  // The Fold's inner display is nearly square. Physical screen proportions survive
  // rotation, display zoom, keyboard changes and split-window resizing.
  const { width, height } = Dimensions.get("screen");
  return Math.min(width, height) > 0 && Math.max(width, height) > 1.6 * Math.min(width, height);
}

export function usePlusFoldCover() {
  return useSyncExternalStore(subscribe, isPlusFoldCoverDisplay);
}
