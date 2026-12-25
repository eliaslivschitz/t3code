import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useActiveNewTask } from "../../../state/active-new-task";
import { WORKSPACE_DOCK_TABS, selectedWorkspaceDockTab } from "./navigation-tab-order";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { openStudio } from "../../studio/openStudio";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import { NAVIGATION_TAB_ICONS, WORKSPACE_TAB_LABELS } from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useFloatingWorkspaceTabs, useSidebarWorkspaceTabs } from "./useSystemWorkspaceTabBar";
import { useWorkspaceCompose } from "./useWorkspaceCompose";
import {
  buildWorkspaceAppEntries,
  isWorkspaceRouteApp,
  workspaceAppRoute,
} from "./workspace-apps-menu";

const WHATSAPP_ICON = require("../../../../assets/icons/whatsapp.png");

export function WorkspaceTabToolbarButtons() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabs()!;
  const selectTab = useSelectWorkspaceTab();
  const selected = selectedWorkspaceDockTab(workspace.state.selectedTab, workspace.settingsOpen);
  const selectedTint = useControlTheme().colors["--color-primary"];
  const projectsBesideList = useProjectsPaneBesideList();
  const appEntries = buildWorkspaceAppEntries({
    labels: {
      projects: projectsBesideList ? undefined : gt`Projects`,
      sound: gt`Studio`,
      beads: gt`Beads`,
      usage: gt`Usage limits`,
      settings: gt`Settings`,
    },
    selectedTab: workspace.state.selectedTab,
    settingsOpen: workspace.settingsOpen,
  });
  return (
    <>
      {WORKSPACE_DOCK_TABS.map((tab) =>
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
                onPress={() => {
                  if (isWorkspaceRouteApp(entry.id)) {
                    navigation.navigate(workspaceAppRoute(entry.id));
                  } else if (entry.id === "sound") {
                    openStudio();
                  } else if (entry.id !== "webapps") {
                    selectTab(entry.id);
                  }
                }}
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
            icon={NAVIGATION_TAB_ICONS[tab]}
            tintColor={selected === tab ? selectedTint : undefined}
            onPress={() => selectTab(tab)}
          />
        ),
      )}
    </>
  );
}

export function useSectionHeaderCompose() {
  const sidebarTabs = useSidebarWorkspaceTabs();
  const floatingTabs = useFloatingWorkspaceTabs();
  const compose = useWorkspaceCompose();
  const activeNewTask = useActiveNewTask();
  return compose !== null && sidebarTabs !== "picker" && !floatingTabs && activeNewTask === null
    ? compose
    : null;
}

export function WorkspaceSectionToolbar({
  showCompose = true,
}: {
  readonly showCompose?: boolean;
}) {
  const sidebarTabs = useSidebarWorkspaceTabs();
  const compose = useSectionHeaderCompose();
  return (
    <>
      {showCompose && compose !== null ? (
        <Toolbar placement="right">
          <Toolbar.Button
            identifier="workspace-compose"
            accessibilityLabel={compose.label}
            icon="square.and.pencil"
            onPress={compose.onPress}
            separateBackground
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
