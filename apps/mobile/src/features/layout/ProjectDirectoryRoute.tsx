import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHardwareBack } from "../../lib/backHandler";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { ThreadHomeProjects } from "./ThreadHomeProjects";
import { useProjectPane } from "./useProjectPane";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/**
 * Narrow Projects: the same directory/filter pane as the wide-screen empty detail, pushed as a
 * page so the thread list slides under it instead of sitting beside it.
 */
export function ProjectDirectoryScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { drilled, exit } = useProjectPane();
  const barOverlap = useBarOverlap();
  // Leave the page with the thread-list filter intact. Breadcrumb All projects still clears it.
  const leave = () => {
    navigation.goBack();
  };
  useHardwareBack(true, () => {
    leave();
    return true;
  });
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={drilled?.title ?? gt`Projects`}
        titleContent={
          drilled && exit ? (
            <ProjectPaneBreadcrumb title={drilled.title} onExit={exit} />
          ) : undefined
        }
        onBack={leave}
      />
      <View className="min-h-0 flex-1" style={{ paddingTop: barOverlap }}>
        <ThreadHomeProjects
          fallback={
            <View className="max-w-[360px] items-center gap-3">
              <Text className="text-center text-xl font-t3-bold">{gt`No projects yet`}</Text>
              <Text className="text-center text-base text-foreground-muted">
                {gt`Add an environment to load projects and start coding sessions.`}
              </Text>
            </View>
          }
        />
      </View>
    </View>
  );
}

export function ProjectPaneBreadcrumb(props: {
  readonly title: string;
  readonly onExit: () => void;
}) {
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
