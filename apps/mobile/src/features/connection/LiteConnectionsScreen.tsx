import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { TailscaleSection } from "./TailscaleSection";

/** T3 Lite has one environment, which T3Code+ picks, so only how to reach it is a setting here. */
export function LiteConnectionsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar title={gt`Connection`} onBack={() => navigation.goBack()} />
      <ScrollView className="flex-1" contentContainerClassName="px-5">
        <TailscaleSection />
      </ScrollView>
    </View>
  );
}
