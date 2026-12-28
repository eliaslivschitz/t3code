import { useGT } from "gt-react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";

export function useWorkspaceCompose() {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const { startNewTask, dictateNewThread } = useAdaptiveWorkspaceLayout();
  if (!workspace) return null;
  return {
    label: gt`New chat`,
    hint: gt`Hold to dictate`,
    onPress: startNewTask,
    onLongPress: dictateNewThread,
  } as const;
}
