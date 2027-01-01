import { useNavigation } from "@react-navigation/native";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHardwareBack } from "../../lib/backHandler";
import { useProjectDirectoryDensityPreference } from "../projects/useProjectDirectoryDensity";
import { projectDirectoryDensityMenu } from "../projects/useProjectDirectoryToolbar";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { ThreadHomeProjects } from "./ThreadHomeProjects";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/**
 * Narrow Projects: always opens on the project directory and pushes each chosen project as its
 * own ProjectDashboard route, keeping browsing independent from the thread-list filter.
 */
export function ProjectDirectoryScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const barOverlap = useBarOverlap();
  const [density, setDensity] = useProjectDirectoryDensityPreference();
  const labels = projectDashboardLabels(m);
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
        title={gt`Projects`}
        onBack={leave}
        actions={[
          {
            icon: "gearshape",
            accessibilityLabel: gt`Projects settings`,
            onPress: () => navigation.navigate("SettingsAllProjects"),
          },
        ]}
        menus={[projectDirectoryDensityMenu(labels, density, setDensity)]}
      />
      <View className="min-h-0 flex-1" style={{ paddingTop: barOverlap }}>
        <ThreadHomeProjects
          mode="route"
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

/**
 * The bar's title over a drilled project. Android's bar draws no subtitle beside custom title
 * content, so the one-line project subtitle sits under the breadcrumb here.
 */
export function ProjectPaneBreadcrumb(props: {
  readonly title: string;
  readonly subtitle?: string | null | undefined;
  readonly onExit: () => void;
}) {
  const gt = useGT();
  const typography = useScaledTextRole("title");
  return (
    <View className="min-w-0">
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
      {props.subtitle ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted" style={NATURAL_DIRECTION}>
          {props.subtitle}
        </Text>
      ) : null}
    </View>
  );
}
