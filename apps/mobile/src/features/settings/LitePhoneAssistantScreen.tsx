import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AssistantSettingsSection } from "./AssistantSettingsSection";

/** T3 Lite has no settings, so its thread menu opens this one. */
export function LitePhoneAssistantScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar title={gt`Phone assistant`} onBack={() => navigation.goBack()} />
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-5">
        <AssistantSettingsSection />
      </ScrollView>
    </View>
  );
}
