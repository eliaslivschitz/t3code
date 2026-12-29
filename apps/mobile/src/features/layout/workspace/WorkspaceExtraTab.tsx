import type { ReactNode } from "react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { SettingsRow } from "../../settings/components/SettingsRow";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { SettingsSection } from "../../settings/components/SettingsSection";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import type { WorkspacePageTab } from "./workspace-tabs-state";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";
import { BeadsScreen } from "../../beads/BeadsScreen";
import { QuickDictationFeedScreen } from "../../notifications/QuickDictationFeedScreen";

import { WhatsAppScreen } from "../../whatsapp/WhatsAppScreen";

export function WorkspaceExtraTab(props: {
  readonly tab: WorkspacePageTab;
  readonly headerTrailing?: ReactNode;
}) {
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "apps" ? (
        <WorkspaceApps />
      ) : props.tab === "notifications" ? (
        <QuickDictationFeedScreen />
      ) : props.tab === "whatsapp" ? (
        <WhatsAppScreen />
      ) : props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : props.tab === "beads" ? (
        <BeadsScreen workspace />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}

function WorkspaceApps() {
  const navigation = useNavigation();
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  const projectsBesideList = useProjectsPaneBesideList();
  return (
    <SettingsScreen title={gt`Apps`} workspaceRoot>
      <SettingsSection>
        <SettingsRow icon="whatsapp" label="WhatsApp" onPress={() => selectTab("whatsapp")} />
        {projectsBesideList ? null : (
          <SettingsRow
            icon="folder"
            label={gt`Projects`}
            onPress={() => navigation.navigate("ProjectDirectory")}
          />
        )}
        <SettingsRow
          icon="circle.inset.filled"
          label={gt`Beads`}
          onPress={() => selectTab("beads")}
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
