import type { ReactNode } from "react";
import { useGT } from "gt-react-native";
import {
  isAndroidControlAvailable,
  openAndroidControlScreen,
} from "../../../lib/native/android-control";
import { SettingsRow } from "../../settings/components/SettingsRow";
import { SettingsScreen } from "../../settings/components/SettingsScreen";
import { SettingsSection } from "../../settings/components/SettingsSection";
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
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  const webAppsAvailable = isAndroidControlAvailable();
  return (
    <SettingsScreen title={gt`Apps`} workspaceRoot>
      <SettingsSection>
        <SettingsRow icon="whatsapp" label="WhatsApp" onPress={() => selectTab("whatsapp")} />
        {webAppsAvailable ? (
          <SettingsRow
            icon="globe"
            label={gt`Web apps`}
            onPress={() => openAndroidControlScreen("webapps")}
          />
        ) : null}
        <SettingsRow
          icon="circle.inset.filled"
          label={gt`Beads`}
          onPress={() => selectTab("beads")}
        />
      </SettingsSection>
    </SettingsScreen>
  );
}
