import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { FixedChrome } from "../layout/ScrollChrome";
import { ScrollLinkedChrome } from "../layout/ScrollLinkedChrome.android";
import {
  AndroidWorkspaceNavigation,
  workspaceTabsHeight,
} from "../layout/workspace/AndroidWorkspaceNavigation.android";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import type { ThreadChromeProps } from "./ThreadChrome";

/** The header over the conversation and the workspace tabs under its composer. */
export function ThreadChrome(props: ThreadChromeProps) {
  const { layout, startNewTask } = useAdaptiveWorkspaceLayout();
  const { scale } = useAndroidControlSizing();
  // A split shows the tabs beside the chat, and T3 Lite has none.
  const showsTabs =
    useWorkspaceTabControls() !== null && !layout.usesSplitView && !props.studioOpen;
  return (
    <FixedChrome>
      <ScrollLinkedChrome
        header={props.header}
        resetKey={props.threadKey}
        bottomBarHeight={workspaceTabsHeight(scale, true)}
        bottomBarStays={props.questionOpen}
        bottomBar={
          showsTabs ? (
            <AndroidWorkspaceNavigation linked short onNewThread={startNewTask} />
          ) : undefined
        }
      >
        {props.children}
      </ScrollLinkedChrome>
    </FixedChrome>
  );
}
