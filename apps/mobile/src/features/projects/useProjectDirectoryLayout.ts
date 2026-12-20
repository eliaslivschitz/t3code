import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import {
  deriveProjectDirectoryLayout,
  type ProjectDirectoryLayout,
} from "./projectDirectoryDensity";

export function useProjectDirectoryLayout(): ProjectDirectoryLayout {
  const settledContentWidth = useWorkspaceSettledContentWidth();
  const { layout } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const paneWidth = settledContentWidth ?? (layout.usesSplitView ? panes.contentPaneWidth : null);
  return deriveProjectDirectoryLayout(paneWidth);
}
