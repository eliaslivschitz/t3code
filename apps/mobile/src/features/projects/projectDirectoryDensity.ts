import type { ProjectDirectoryDensity } from "@t3tools/project-dashboard-dom";

export const COMPACT_PROJECTS_MAX_WIDTH = 300;
export const COMPACT_SEARCH_MAX_WIDTH = 216;
export const ICON_ONLY_PROJECTS_MAX_WIDTH = 148;

export interface ProjectDirectoryLayout {
  readonly density: ProjectDirectoryDensity;
  readonly collapseSearch: boolean;
  readonly hideBarTitle: boolean;
}

export function deriveProjectDirectoryLayout(paneWidth: number | null): ProjectDirectoryLayout {
  if (paneWidth === null || paneWidth >= COMPACT_PROJECTS_MAX_WIDTH) {
    return { density: "full", collapseSearch: false, hideBarTitle: false };
  }
  if (paneWidth < ICON_ONLY_PROJECTS_MAX_WIDTH) {
    return { density: "icon", collapseSearch: true, hideBarTitle: true };
  }
  return {
    density: "compact",
    collapseSearch: paneWidth < COMPACT_SEARCH_MAX_WIDTH,
    hideBarTitle: false,
  };
}
