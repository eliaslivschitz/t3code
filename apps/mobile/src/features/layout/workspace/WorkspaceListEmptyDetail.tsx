import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import { Toolbar } from "../../../components/ui/Toolbar";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useWorkspacePaneState } from "../adaptive-workspace-context";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";
import { workspaceListFilterIcon } from "./WorkspaceListHeader.types";

/**
 * The thread list's route in split view, where the list is the sidebar beside it: an empty
 * detail. iOS clears the list's bar and keeps only New task.
 */
export function WorkspaceListEmptyDetail(props: {
  readonly hasConnections: boolean;
  /** Android: the thread list's filter, shown at this header's end beside the projects it scopes. */
  readonly filter?: {
    readonly customized: boolean;
    readonly items: ReadonlyArray<AppBarMenuItem>;
  };
  readonly onAddConnection: () => void;
  readonly onStartNewTask: () => void;
}) {
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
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
        title={gt({ context: "screen title, list of chat threads" })`Threads`}
        menus={
          props.filter && props.hasConnections
            ? [
                {
                  title: gt`Filter threads`,
                  icon: workspaceListFilterIcon(props.filter.customized),
                  items: props.filter.items,
                },
              ]
            : undefined
        }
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
