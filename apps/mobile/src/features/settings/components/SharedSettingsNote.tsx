import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { userSettingsSync } from "../../../state/userSettingsSync";

/** For a page of the user's own settings, which reach every environment whichever one is chosen. */
export function SharedSettingsNote() {
  if (!useAtomValue(userSettingsSync.sharedAtom)) return null;
  return (
    <View className="px-4">
      <Text textRole="footnote" className="text-foreground-muted">
        <T>These are your settings, the same on every environment.</T>
      </Text>
    </View>
  );
}
