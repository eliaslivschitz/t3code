import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { SettingsRow } from "../../settings/components/SettingsRow";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { SettingsSection } from "../../settings/components/SettingsSection";
import { openSettings } from "../../settings/settings-navigation";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { type NavigationTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";

import { WhatsAppScreen } from "../../whatsapp/WhatsAppScreen";
import { WorkItemsScreen } from "../../work-items/WorkItemsScreen";

export function WorkspaceExtraTab(props: {
  tab: Extract<NavigationTab, "tasks" | "usage" | "workflows" | "whatsapp" | "apps">;
}) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "apps" ? (
        <WorkspaceApps />
      ) : props.tab === "tasks" ? (
        <WorkItemsScreen />
      ) : props.tab === "whatsapp" ? (
        <WhatsAppScreen />
      ) : props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : (
        <UsageRouteScreen workspace />
      )}
    </>
  );
}

function WorkspaceApps() {
  const navigation = useNavigation();
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  return (
    <SettingsScreen title={gt`Apps`} workspaceRoot>
      <SettingsSection>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision */}
        <SettingsRow icon="checklist" label="Tasks" onPress={() => selectTab("tasks")} />
        <SettingsRow icon="whatsapp" label="WhatsApp" onPress={() => selectTab("whatsapp")} />
        <SettingsRow
          icon="folder"
          label={gt`Projects`}
          onPress={() => navigation.navigate("ProjectDirectory")}
        />
        <SettingsRow
          icon="circle.inset.filled"
          label={gt`Beads`}
          onPress={() => openSettings(navigation, "SettingsBeads")}
        />
        <SettingsRow
          icon="chart.bar.xaxis"
          label={gt`Usage limits`}
          onPress={() => selectTab("usage")}
        />
      </SettingsSection>
    </SettingsScreen>
  );
}
