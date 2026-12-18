import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useActiveNewTask } from "../../../state/active-new-task";
import { selectedNavigationTab, visibleNavigationTabs } from "./navigation-tab-order";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useProjectsPaneBesideList } from "../adaptive-workspace-context";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
} from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useFloatingWorkspaceTabs, useSidebarWorkspaceTabs } from "./useSystemWorkspaceTabBar";
import { useWorkspaceCompose } from "./useWorkspaceCompose";
import {
  buildWorkspaceAppEntries,
  isWorkspaceRouteApp,
  workspaceAppRoute,
} from "./workspace-apps-menu";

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
  const projectsBesideList = useProjectsPaneBesideList();
  const appEntries = buildWorkspaceAppEntries({
    labels: {
      projects: projectsBesideList ? undefined : gt`Projects`,
      beads: gt`Beads`,
      usage: gt`Usage limits`,
    },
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
                  isWorkspaceRouteApp(entry.id)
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
