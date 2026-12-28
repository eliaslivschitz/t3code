import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useHardwareBack } from "../../../lib/backHandler";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useEmbeddedProjectHeader } from "../../projects/projectHeader";
import { useProjectDirectoryLayout } from "../../projects/useProjectDirectoryLayout";
import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "../adaptive-workspace-context";
import { ProjectPaneBreadcrumb } from "../ProjectDirectoryRoute";
import { useProjectPane } from "../useProjectPane";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";
import { HoldToolbarButton } from "./HoldToolbarButton";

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
  const { dictateNewThread } = useAdaptiveWorkspaceLayout();
  const { drilled, exit } = useProjectPane();
  const { hideBarTitle, projectHeader } = useProjectDirectoryLayout();
  const header = useEmbeddedProjectHeader();
  const rail = drilled !== undefined && projectHeader === "rail";
  const actions = drilled && !rail ? header?.actions : undefined;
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
        <Toolbar.Custom>
          <HoldToolbarButton
            icon="square.and.pencil"
            label={gt`New task`}
            hint={gt`Hold to dictate`}
            onPress={props.onStartNewTask}
            onLongPress={dictateNewThread}
          />
        </Toolbar.Custom>
      </Toolbar>
      <AppBar
        embedded
        title={hideBarTitle ? "" : (drilled?.title ?? gt`Projects`)}
        subtitle={drilled && !rail ? header?.subtitle : undefined}
        actions={
          projectHeader === "menu"
            ? actions?.map((action) => ({ ...action, overflowOnly: true, pinned: false }))
            : actions
        }
        titleContent={
          drilled && exit && projectHeader === "breadcrumb" ? (
            <ProjectPaneBreadcrumb
              title={drilled.title}
              subtitle={header?.subtitle}
              onExit={exit}
            />
          ) : undefined
        }
        onBack={rail ? undefined : exit}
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
