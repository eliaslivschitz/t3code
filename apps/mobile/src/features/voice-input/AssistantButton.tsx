import { requestAssistant, resolveAssistantThread } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";
import { useGT } from "gt-react-native";
import { Alert, Pressable, type ViewStyle } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { liveCallSession } from "./geminiLiveMobileSession";

export function useOpenAssistant(select?: ReturnType<typeof useSelectWorkspaceDetail>) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const workspace = useWorkspaceTabControls();
  return () => {
    const session = liveCallSession().getSnapshot();
    if (session.phase !== "idle" && session.call) {
      session.call.owner.open();
      return;
    }
    const thread = resolveAssistantThread(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      appAtomRegistry.get(environmentProjects.projectsAtom),
    );
    if (!thread) {
      Alert.alert(gt`T3 Assistant`, gt`Name one thread “T3 Assistant” in the assistant project.`);
      return;
    }
    requestAssistant(thread, () => ({
      screen: [
        rootNavigationRef.getCurrentRoute()?.name ?? "Workspace",
        workspace && appAtomRegistry.get(workspace.stateAtom).selectedTab,
      ]
        .filter(Boolean)
        .join("/"),
      projects: appAtomRegistry.get(environmentProjects.projectsAtom),
      threads: appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
    }));
    (select ?? selectDetail)({
      name: "Thread",
      params: { environmentId: thread.environmentId, threadId: thread.id },
    });
  };
}

export function AssistantButton(props: { size: number; style: ViewStyle }) {
  const gt = useGT();
  const open = useOpenAssistant();
  const session = liveCallSession();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (snapshot.call) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`T3 Assistant`}
      onPress={open}
      className="absolute items-center justify-center rounded-full border border-border bg-card shadow-md active:opacity-70"
      style={{ width: props.size, height: props.size, ...props.style }}
    >
      <SymbolView
        name="robot"
        size={Math.round(props.size * 0.5)}
        tintColorClassName="accent-primary"
        type="monochrome"
      />
    </Pressable>
  );
}
