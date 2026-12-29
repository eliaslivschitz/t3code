import { useNavigation } from "@react-navigation/native";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { isEmbeddedTailscaleAvailable } from "../../lib/native/tailnet";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentScopeDenied } from "../../state/session";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { pushSettingsPage } from "../settings/settings-navigation";
import { liteEnvironmentId } from "./lite";

/** The few Settings pages T3 Lite has; the rest are set in T3Code+. */
export function LiteSettingsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const skillsInPlus = useEnvironmentScopeDenied(
    EnvironmentId.make(liteEnvironmentId),
    AuthFilesystemReadScope,
  );
  const openSkills = async () => {
    if (!skillsInPlus) {
      pushSettingsPage(navigation, "SettingsSkills");
      return;
    }
    if (!(await tryOpenExternalUrl("t3code://settings/skills"))) {
      Dialog.alert(gt`Could not open T3Code+`, gt`Open Skills in T3Code+ on this phone.`);
    }
  };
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
            detail={skillsInPlus ? gt`Opens in T3Code+` : undefined}
            onPress={() => void openSkills()}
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
