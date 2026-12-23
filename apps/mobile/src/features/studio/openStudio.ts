import {
  CommonActions,
  type NavigationState,
  type PartialState,
  type StaticScreenProps,
} from "@react-navigation/native";
import Storage from "expo-sqlite/kv-store";

import {
  isAndroidControlAvailable,
  openAndroidControlScreen,
} from "../../lib/native/android-control";
import { rootNavigationRef } from "../../lib/rootNavigation";

export type StudioScreenProps = StaticScreenProps<
  { readonly feature?: string; readonly env?: string; readonly at?: string } | undefined
>;

const LAST_USED_KEY = "t3code:studio-last-used";

// There is one studio: with `pop` it goes back to the open one instead of stacking a second.
const goToStudio = (params?: object) => CommonActions.navigate("Studio", params, { pop: true });

export function studioLinkAction(state: PartialState<NavigationState>) {
  const route = state.routes.at(-1);
  return route?.name === "Studio" ? goToStudio(route.params) : undefined;
}

export function rememberStudioScreen() {
  Storage.setItemSync(LAST_USED_KEY, "screen");
}

/** T3Code+ keeps Sound in a native window of its own. */
export function openSoundWindow() {
  Storage.setItemSync(LAST_USED_KEY, "sound");
  openAndroidControlScreen("sound-studio");
}

/** T3 Lite is one chat with screens of its own, and has no studio. */
export const hasStudio = () =>
  rootNavigationRef.isReady() &&
  rootNavigationRef.getRootState()?.routeNames.includes("Studio") === true;

/** Opens the studio on one feature, and `at` one canvas of it, such as a scheduled task. */
export function openStudioAt(place: { feature: string; env?: string; at?: string }) {
  rootNavigationRef.dispatch(goToStudio(place));
}

/** Opens the part of the studio that was used last. */
export function openStudio() {
  if (isAndroidControlAvailable() && Storage.getItemSync(LAST_USED_KEY) !== "screen") {
    openSoundWindow();
  } else rootNavigationRef.dispatch(goToStudio());
}
