import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { useCallback } from "react";
import { BackHandler, Keyboard, Platform } from "react-native";
import { returnToAndroidWorkspaceList } from "../../../lib/android-workspace-navigation";

function stackHasHome(navigation: { getState(): { routeNames: readonly string[] } | undefined }) {
  return navigation.getState()?.routeNames.includes("Home") ?? false;
}

export function useWorkspaceBackAffordance() {
  const navigation = useNavigation();
  return navigation.canGoBack() || stackHasHome(navigation);
}

export function useWorkspaceBackNavigation() {
  const navigation = useNavigation();
  return () => {
    const hasHome = stackHasHome(navigation);
    if (Platform.OS === "android" && hasHome) returnToAndroidWorkspaceList(navigation);
    else if (navigation.canGoBack()) navigation.goBack();
    else if (hasHome) navigation.dispatch(StackActions.replace("Home"));
  };
}

export function useAndroidWorkspaceBack() {
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (Keyboard.isVisible()) {
          Keyboard.dismiss();
          return true;
        }
        if (!navigation.canGoBack() && !stackHasHome(navigation)) return false;
        goBack();
        return true;
      });
      return () => subscription.remove();
    }, [goBack, navigation]),
  );
  return goBack;
}
