import * as Linking from "expo-linking";
import Storage from "expo-sqlite/kv-store";
import * as Updates from "expo-updates";

import {
  resolveNavigationTabOrder,
  type NavigationTab,
} from "../layout/workspace/navigation-tab-order";
import { restartReturnsTo, type PlaceOnScreen } from "./private-update-rules";

const KEY = "t3.restart-place";

// T3 Lite has one screen, so it never reports one.
let onScreen: PlaceOnScreen | undefined;
let returnedTab: NavigationTab | undefined;

export function reportPlaceOnScreen(place: PlaceOnScreen) {
  onScreen = place;
}

export function restartReturnsHere(): boolean {
  return onScreen === undefined || restartReturnsTo(onScreen);
}

export function saveRestartPlace() {
  if (onScreen) Storage.setItemSync(KEY, JSON.stringify(onScreen));
}

/** The page that was on screen before a restart into an update. Null on any other launch. */
export function takeRestartURL(): string | null {
  if (!Updates.latestContext.restartCount) return null;
  const saved = Storage.getItemSync(KEY);
  if (saved === null) return null;
  Storage.removeItemSync(KEY);
  const place = JSON.parse(saved) as PlaceOnScreen;
  // The version before the update saved this, and may have had a list that is gone.
  [returnedTab] = resolveNavigationTabOrder([place.tab]);
  // createURL would encode the path a second time.
  return `${Linking.createURL("/")}${place.pathname.slice(1)}`;
}

/** The main list to start on, once `takeRestartURL` found a place. */
export function restartTab(): NavigationTab | undefined {
  return returnedTab;
}
