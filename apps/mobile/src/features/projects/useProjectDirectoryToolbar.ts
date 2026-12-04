import type { ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useState } from "react";
import type { AppBarMenu } from "../../components/ui/AppBar.types";

export function useProjectDirectoryToolbar(labels: ProjectDashboardLabels) {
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
  ];
  const search = { value: query, onChangeText: setQuery, placeholder: labels.projectSearch };
  return { query, sort, search, menus };
}
