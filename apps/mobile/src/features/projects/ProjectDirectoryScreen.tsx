import { useNavigation } from "@react-navigation/native";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";

import { SearchField } from "../../components/ui/SearchField";
import { useProjects } from "../../state/entities";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { ProjectDirectoryList } from "./ProjectDashboardScreen";
import { ProjectsFleetStrip } from "./ProjectsFleetStrip";
import { useProjectDirectoryDensityPreference } from "./useProjectDirectoryDensity";
import { useProjectDirectoryToolbar } from "./useProjectDirectoryToolbar";

export function ProjectDirectoryScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const projects = useProjects().filter((project) => project.archivedAt == null);
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);
  const [density, setDensity] = useProjectDirectoryDensityPreference();
  const labels = projectDashboardLabels(m);
  const { query, sort, menus, search } = useProjectDirectoryToolbar(labels, {
    density,
    onDensityChange: setDensity,
  });
  return (
    <SettingsScreen
      title={gt`Projects`}
      menus={projects.length ? menus : undefined}
      actions={
        projects.length
          ? [
              {
                icon: "gearshape",
                accessibilityLabel: gt`Projects settings`,
                onPress: () => navigation.navigate("SettingsAllProjects"),
              },
              {
                icon: searchOpen ? "xmark" : "magnifyingglass",
                accessibilityLabel: searchOpen ? gt`Close search` : labels.projectSearch,
                onPress: () => {
                  if (searchOpen) search.onChangeText("");
                  setSearchOpen(!searchOpen);
                },
              },
            ]
          : undefined
      }
    >
      {searchOpen && (
        <View className="px-4 pt-2">
          <SearchField
            {...search}
            inputRef={inputRef}
            accessibilityLabel={labels.projectSearch}
            clearAccessibilityLabel={gt`Clear search`}
          />
        </View>
      )}
      <ProjectDirectoryList
        header={query.trim() ? undefined : <ProjectsFleetStrip />}
        projects={projects}
        query={query}
        sort={sort}
        density={density}
        onDensityChange={setDensity}
        onSelect={(project) =>
          navigation.navigate("ProjectDashboard", {
            environmentId: project.environmentId,
            projectId: project.id,
          })
        }
      />
    </SettingsScreen>
  );
}
