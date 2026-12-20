import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useHardwareBack } from "../../../lib/backHandler";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useEmbeddedProjectHeader } from "../../projects/projectHeader";
import { useProjectDirectoryLayout } from "../../projects/useProjectDirectoryLayout";
import { useWorkspacePaneState } from "../adaptive-workspace-context";
import { ProjectPaneBreadcrumb } from "../ProjectDirectoryRoute";
import { useProjectPane } from "../useProjectPane";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";

/**
 * The thread list's route in split view, where the list is the sidebar beside it: the projects
 * pane. iOS clears the list's bar and keeps only New task.
 */
export function WorkspaceListEmptyDetail(props: {
  readonly hasConnections: boolean;
  readonly onAddConnection: () => void;
  readonly onStartNewTask: () => void;
}) {
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
  const { drilled, exit } = useProjectPane();
  const { hideBarTitle } = useProjectDirectoryLayout();
  const header = useEmbeddedProjectHeader();
  // A drilled project is a level of this pane, so Back climbs out of it before it leaves Home.
  useHardwareBack(exit !== undefined, () => {
    exit?.();
    return true;
  });
  return (
    <>
      <NativeStackScreenOptions
        options={{
          title: "",
          headerTitle: "",
          unstable_headerLeftItems: () => [],
          headerSearchBarOptions: undefined,
          unstable_headerRightItems: () => [],
          unstable_headerToolbarItems: () => [],
        }}
      />
      <Toolbar placement="left">
        <Toolbar.Button
          accessibilityLabel={gt`New task`}
          icon="square.and.pencil"
          onPress={props.onStartNewTask}
        />
      </Toolbar>
      <AppBar
        embedded
        title={!drilled && hideBarTitle ? "" : (drilled?.title ?? gt`Projects`)}
        subtitle={drilled ? header?.subtitle : undefined}
        actions={drilled ? header?.actions : undefined}
        titleContent={
          drilled && exit ? (
            <ProjectPaneBreadcrumb
              title={drilled.title}
              subtitle={header?.subtitle}
              onExit={exit}
            />
          ) : undefined
        }
        onBack={exit}
      />
      <WorkspaceEmptyDetail
        onAddConnection={
          Platform.OS === "android" && !props.hasConnections ? props.onAddConnection : undefined
        }
        onStartNewTask={
          Platform.OS === "android" && panes.primarySidebarVisible
            ? undefined
            : props.onStartNewTask
        }
      />
    </>
  );
}
