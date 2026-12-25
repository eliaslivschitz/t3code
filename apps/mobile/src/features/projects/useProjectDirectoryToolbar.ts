import type { ProjectDirectoryDensity, ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useState } from "react";
import type { AppBarMenu } from "../../components/ui/AppBar.types";

export function projectDirectoryDensityMenu(
  labels: ProjectDashboardLabels,
  density: ProjectDirectoryDensity,
  onDensityChange: (density: ProjectDirectoryDensity) => void,
): AppBarMenu {
  const densityOptions = [
    ["icon", labels.densityIcons],
    ["compact", labels.densityCompact],
    ["full", labels.densityStandard],
    ["expanded", labels.densityDetailed],
  ] as const;
  return {
    title: labels.viewSize,
    icon: "square.grid.2x2",
    items: densityOptions.map(([id, title]) => ({
      id,
      title,
      selected: id === density,
      onPress: () => onDensityChange(id),
    })),
  };
}

export function useProjectDirectoryToolbar(
  labels: ProjectDashboardLabels,
  densityControl?: {
    readonly density: ProjectDirectoryDensity;
    readonly onDensityChange: (density: ProjectDirectoryDensity) => void;
  },
) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ProjectDirectorySort>("recent");
  const options = [
    ["recent", labels.recentFirst],
    ["name", labels.projectName],
    ["newest", labels.newestFirst],
  ] as const;
  const menus: readonly AppBarMenu[] = [
    {
      title: labels.sortBy,
      icon: "arrow.up.arrow.down",
      items: options.map(([id, title]) => ({
        id,
        title,
        selected: id === sort,
        onPress: () => setSort(id),
      })),
    },
    ...(densityControl
      ? [
          projectDirectoryDensityMenu(
            labels,
            densityControl.density,
            densityControl.onDensityChange,
          ),
        ]
      : []),
  ];
  const search = { value: query, onChangeText: setQuery, placeholder: labels.projectSearch };
  return { query, sort, search, menus };
}
