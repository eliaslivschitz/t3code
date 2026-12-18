import { useGT } from "gt-react-native";
import { Platform, Pressable, View } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { AppText as Text } from "../../../components/ui/AppText";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useHardwareBack } from "../../../lib/backHandler";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { useScaledTextRole } from "../../settings/appearance/useScaledTextRole";
import { useWorkspacePaneState } from "../adaptive-workspace-context";
import { useProjectPane } from "../useProjectPane";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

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
        title={drilled?.title ?? gt`Projects`}
        titleContent={
          drilled && exit ? (
            <ProjectPaneBreadcrumb title={drilled.title} onExit={exit} />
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

function ProjectPaneBreadcrumb(props: { readonly title: string; readonly onExit: () => void }) {
  const gt = useGT();
  const typography = useScaledTextRole("title");
  return (
    <View className="min-w-0 flex-row items-center gap-2">
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={props.onExit}
        className="shrink-0 active:opacity-70"
      >
        <Text numberOfLines={1} className="text-foreground-muted" style={typography}>
          {gt`All projects`}
        </Text>
      </Pressable>
      <Text importantForAccessibility="no" className="text-foreground-muted" style={typography}>
        /
      </Text>
      <Text
        numberOfLines={1}
        className="min-w-0 flex-1 text-header-foreground"
        style={[typography, NATURAL_DIRECTION]}
      >
        {props.title}
      </Text>
    </View>
  );
}
