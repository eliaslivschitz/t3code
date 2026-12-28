import { AuthOrchestrationOperateScope, missingWorkspacePath } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { mobileLiveNotebook } from "./geminiLiveNotebook";
import { mobileAssistantPipelines, openMobileAssistantInput } from "./assistantPipeline";
import { openStudioAt } from "../studio/openStudio";
import { useLiveThreadTools } from "./useLiveThreadTools";
import {
  assistantRequest,
  assistantCallOptions,
  QUICK_DICTATION_HOLD_MS,
  liveCallFailureText,
  takeAssistantRequest,
  liveProviderNames,
  requestAssistant,
  resolveAssistantThread,
} from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";
import { useGT, useMessages } from "gt-react-native";
import { Alert, AppState, Pressable, type ViewStyle } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { voiceInputAtom } from "./VoiceInputProvider";
import { liveCallSession } from "./geminiLiveMobileSession";
import { useStartQuickDictation } from "./useQuickDictation";

export function useOpenAssistant(select?: ReturnType<typeof useSelectWorkspaceDetail>) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const liveTools = useLiveThreadTools(select);
  const workspace = useWorkspaceTabControls();
  return () => {
    if (AppState.currentState !== "active") return;
    const session = liveCallSession().getSnapshot();
    if (session.phase !== "idle" && session.call) {
      if (!session.call.owner.assistant) session.call.owner.open();
      return;
    }
    const { session: mic, hexLiveSession } = appAtomRegistry.get(voiceInputAtom);
    if (
      [mic, hexLiveSession].some((source) => {
        const { phase } = source.getSnapshot().state;
        return phase !== "idle" && phase !== "error";
      })
    ) {
      Alert.alert(
        gt`T3 Assistant`,
        gt`Another call or recording is using audio. Try again when it ends.`,
      );
      return;
    }
    const thread = resolveAssistantThread(
      appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
      appAtomRegistry.get(environmentProjects.projectsAtom),
    );
    if (!thread) {
      Alert.alert(
        gt`T3 Assistant`,
        gt`The assistant thread is unavailable. Check your connection and try again.`,
      );
      return;
    }
    if (
      !readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) ||
      Option.isNone(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(thread.environmentId)),
      )
    ) {
      Alert.alert(
        gt`T3 Assistant`,
        gt`Connect to the assistant server with permission to send messages.`,
      );
      return;
    }
    const project = appAtomRegistry
      .get(environmentProjects.projectsAtom)
      .find((p) => p.id === thread.projectId && p.environmentId === thread.environmentId);
    const cwd = thread.worktreePath ?? project?.workspaceRoot;
    if (cwd && missingWorkspacePath(thread.runtime?.lastError) === cwd) {
      Alert.alert(gt`T3 Assistant`, gt`Check the assistant workspace before starting a call.`);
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
    const request = assistantRequest.get();
    const options =
      request &&
      takeAssistantRequest(request, thread.environmentId, {
        ...liveTools(thread, false, false),
        thread: thread.title,
        threadId: thread.id,
      });
    if (!options) return;
    const book = mobileLiveNotebook();
    let selected;
    try {
      selected = assistantCallOptions(
        options,
        book,
        mobileAssistantPipelines,
        openMobileAssistantInput,
      );
    } catch {
      Alert.alert(
        gt`T3 Assistant`,
        liveCallFailureText("pipeline", { provider: book.provider(), machine: "" }, m),
        [
          { text: gt`Cancel`, style: "cancel" },
          {
            text: gt`Assistant pipeline`,
            onPress: () => openStudioAt({ feature: "assistant", at: "select" }),
          },
        ],
      );
      return;
    }
    const name = liveProviderNames[selected.provider];
    const title = gt`T3 Assistant`;
    void liveCallSession().start(
      {
        key: `assistant:${thread.environmentId}:${thread.id}`,
        assistant: true,
        title,
        environmentId: thread.environmentId,
        open: () =>
          (select ?? selectDetail)({
            name: "Thread",
            params: { environmentId: thread.environmentId, threadId: thread.id },
          }),
      },
      { ...selected, onRecord: book.saveCall },
      { title: gt`${{ name }} call`, text: title, hangUp: gt`Hang up` },
    );
  };
}

export function AssistantButton(props: { size: number; style: ViewStyle }) {
  const gt = useGT();
  const open = useOpenAssistant();
  const dictate = useStartQuickDictation();
  const session = liveCallSession();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (snapshot.call) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`T3 Assistant`}
      accessibilityHint={gt`Hold to dictate a message`}
      accessibilityActions={[{ name: "longpress", label: gt`Dictate to Assistant` }]}
      onAccessibilityAction={() => dictate({ kind: "assistant" })}
      delayLongPress={QUICK_DICTATION_HOLD_MS}
      onLongPress={() => dictate({ kind: "assistant" })}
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
