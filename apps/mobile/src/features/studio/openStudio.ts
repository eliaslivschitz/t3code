import {
  CommonActions,
  type NavigationState,
  type PartialState,
  type StaticScreenProps,
} from "@react-navigation/native";

import { rootNavigationRef } from "../../lib/rootNavigation";

export type StudioScreenProps = StaticScreenProps<
  { readonly feature?: string; readonly env?: string; readonly at?: string } | undefined
>;

// There is one studio: with `pop` it goes back to the open one instead of stacking a second.
const goToStudio = (params?: object) => CommonActions.navigate("Studio", params, { pop: true });

export function studioLinkAction(state: PartialState<NavigationState>) {
  const route = state.routes.at(-1);
  return route?.name === "Studio" ? goToStudio(route.params) : undefined;
}

/** T3 Lite is one chat with screens of its own, and has no studio. */
export const hasStudio = () =>
  rootNavigationRef.isReady() &&
  rootNavigationRef.getRootState()?.routeNames.includes("Studio") === true;

/** Opens the studio on one feature, and `at` one canvas of it, such as a scheduled task. */
export function openStudioAt(place: { feature: string; env?: string; at?: string }) {
  rootNavigationRef.dispatch(goToStudio(place));
}

/** Opens the studio, whose page goes back to the feature that was used last. */
export function openStudio() {
  rootNavigationRef.dispatch(goToStudio());
}
