import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { deriveProjectDirectoryLayout } from "./projectDirectoryDensity";

export function useProjectDirectoryLayout() {
  const settledContentWidth = useWorkspaceSettledContentWidth();
  const { buttonSize } = useAndroidControlSizing();
  const { layout } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const paneWidth = settledContentWidth ?? (layout.usesSplitView ? panes.contentPaneWidth : null);
  // Leave room for Back, the sidebar toggle and the project name before adding actions.
  const slots = (settledContentWidth ?? Infinity) / buttonSize;
  const projectHeader =
    slots < 4.5 ? "rail" : slots < 7.5 ? "menu" : slots < 10 ? "title" : "breadcrumb";
  return { ...deriveProjectDirectoryLayout(paneWidth), projectHeader };
}
