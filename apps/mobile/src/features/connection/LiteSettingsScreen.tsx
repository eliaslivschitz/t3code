import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/tailnet";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { pushSettingsPage } from "../settings/settings-navigation";

/** The few Settings pages T3 Lite has; the rest are set in T3Code+. */
export function LiteSettingsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt`Settings`}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection separated>
          <ListRow
            icon="quote.bubble"
            label={gt`Settings threads`}
            onPress={() => pushSettingsPage(navigation, "SettingsThreadHub")}
          />
          <ListRow
            icon="wand.and.stars"
            label={gt`Skills`}
            onPress={() => pushSettingsPage(navigation, "SettingsSkills")}
          />
          {isEmbeddedTailscaleAvailable() ? (
            <ListRow
              icon="link"
              label={gt`Connection`}
              onPress={() => navigation.navigate("Connections")}
            />
          ) : null}
        </SettingsSection>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
