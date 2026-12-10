import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { selectedNavigationTab, visibleNavigationTabs } from "./navigation-tab-order";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useDeviceType } from "../../../native/native-layout-metrics";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
} from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useCompactWorkspaceTabs, useSidebarWorkspaceTabs } from "./useSystemWorkspaceTabBar";
import {
  buildWorkspaceAppEntries,
  isWorkspaceRouteApp,
  isWorkspaceSettingsApp,
  workspaceAppRoute,
  workspaceAppSettingsPage,
} from "./workspace-apps-menu";
import { openSettings } from "../../settings/settings-navigation";

const PULL_REQUEST_ICON = require("../../../../assets/icons/pull-request.png");
const WHATSAPP_ICON = require("../../../../assets/icons/whatsapp.png");
const ISSUE_ICON = require("../../../../assets/icons/issue.png");

export function WorkspaceTabToolbarButtons() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const workspace = useWorkspaceTabs()!;
  const selectTab = useSelectWorkspaceTab();
  const selected = selectedNavigationTab(
    order,
    workspace.state.selectedTab,
    workspace.settingsOpen,
    hidden,
  );
  const selectedTint = useControlTheme().colors["--color-primary"];
  const appEntries = buildWorkspaceAppEntries({
    labels: { projects: gt`Projects`, beads: gt`Beads`, usage: gt`Usage limits` },
    selectedTab: workspace.state.selectedTab,
    settingsOpen: workspace.settingsOpen,
  });
  return (
    <>
      {visibleNavigationTabs(order, hidden).map((tab) =>
        tab === "apps" ? (
          <Toolbar.Menu
            key={tab}
            identifier={`workspace-tab-${tab}`}
            accessibilityLabel={m(WORKSPACE_TAB_LABELS[tab])}
            icon={NAVIGATION_TAB_ICONS[tab]}
            tintColor={selected === tab ? selectedTint : undefined}
          >
            {appEntries.map((entry) => (
              <Toolbar.MenuAction
                key={entry.id}
                icon={
                  entry.id === "whatsapp"
                    ? { type: "image", source: WHATSAPP_ICON, tinted: true }
                    : entry.icon
                }
                isOn={entry.selected}
                onPress={() =>
                  isWorkspaceSettingsApp(entry.id)
                    ? openSettings(navigation, workspaceAppSettingsPage(entry.id))
                    : isWorkspaceRouteApp(entry.id)
                      ? navigation.navigate(workspaceAppRoute(entry.id))
                      : selectTab(entry.id)
                }
              >
                {entry.title}
              </Toolbar.MenuAction>
            ))}
          </Toolbar.Menu>
        ) : (
          <Toolbar.Button
            key={tab}
            identifier={`workspace-tab-${tab}`}
            accessibilityLabel={m(WORKSPACE_TAB_LABELS[tab])}
            icon={
              tab === "pullRequests"
                ? { type: "image", source: PULL_REQUEST_ICON, tinted: true }
                : tab === "issues" || tab === "whatsapp"
                  ? {
                      type: "image",
                      source: tab === "whatsapp" ? WHATSAPP_ICON : ISSUE_ICON,
                      tinted: true,
                    }
                  : NAVIGATION_TAB_ICONS[tab]
            }
            tintColor={selected === tab ? selectedTint : undefined}
            onPress={() => selectTab(tab)}
          />
        ),
      )}
      <Toolbar.Button
        identifier="workspace-tab-settings"
        accessibilityLabel={gt`Settings`}
        icon="gearshape"
        tintColor={selected === "settings" ? selectedTint : undefined}
        onPress={() => selectTab("settings")}
      />
    </>
  );
}

export function WorkspaceSectionToolbar({
  onNewTask,
  showCompose = true,
}: {
  readonly onNewTask: () => void;
  readonly showCompose?: boolean;
}) {
  const gt = useGT();
  const sidebarTabs = useSidebarWorkspaceTabs();
  const compactTabs = useCompactWorkspaceTabs();
  const deviceType = useDeviceType();
  return (
    <>
      {showCompose && sidebarTabs !== "picker" && deviceType !== "duo-unfolded" && !compactTabs ? (
        <Toolbar placement="right">
          <Toolbar.Button
            accessibilityLabel={gt`New chat`}
            icon="square.and.pencil"
            onPress={onNewTask}
          />
        </Toolbar>
      ) : null}
      {sidebarTabs === "toolbar" ? (
        <Toolbar placement="bottom">
          <WorkspaceTabToolbarButtons />
        </Toolbar>
      ) : null}
    </>
  );
}
