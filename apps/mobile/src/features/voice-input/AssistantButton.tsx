import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { openStudioAt } from "../studio/openStudio";
import { useLiveThreadTools } from "./useLiveThreadTools";
import {
  QUICK_DICTATION_HOLD_MS,
  resolveAssistantThread,
  type AssistantIntent,
  type AssistantSourceThread,
} from "@t3tools/client-runtime/voice-input";
import { useRef, useState, useSyncExternalStore } from "react";
import { useGT, useMessages } from "gt-react-native";
import { Alert, AppState, Pressable, type ViewStyle } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { AssistantWave } from "./LiveCallPill";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import { useWorkspacePaneState } from "../layout/adaptive-workspace-context";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { voiceInputAtom } from "./VoiceInputProvider";
import { liveCallSession } from "./geminiLiveMobileSession";
import { ensureMobileProjectDevAssistantThread } from "./projectAssistant";
import { assistantCallProblemText, startAssistantCall } from "./startAssistantCall";
import { useStartQuickDictation } from "./useQuickDictation";

export function useOpenAssistant(
  select?: ReturnType<typeof useSelectWorkspaceDetail>,
  sourceThread?: AssistantSourceThread,
  intent?: AssistantIntent,
  onOpeningChange?: (opening: boolean) => void,
) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const liveTools = useLiveThreadTools(select);
  const workspace = useWorkspaceTabControls();
  const openingRef = useRef(false);

  const startCall = (
    target: Parameters<typeof startAssistantCall>[0]["target"] & {
      readonly runtimeMode: Parameters<typeof liveTools>[0]["runtimeMode"];
    },
  ) => {
    const problem = startAssistantCall({
      target,
      tools: liveTools(
        {
          environmentId: target.environmentId,
          id: target.threadId,
          projectId: target.projectId,
          runtimeMode: target.runtimeMode,
        },
        false,
        false,
        "workspace",
      ),
      screen: () =>
        [
          rootNavigationRef.getCurrentRoute()?.name ?? "Workspace",
          workspace && appAtomRegistry.get(workspace.stateAtom).selectedTab,
        ]
          .filter(Boolean)
          .join("/"),
      open: () =>
        (select ?? selectDetail)({
          name: "Thread",
          params: { environmentId: target.environmentId, threadId: target.threadId },
        }),
      sourceThread,
      intent,
      m,
    });
    if (!problem) return;
    Alert.alert(
      target.kind === "project" ? gt`Development Assistant` : gt`T3 Assistant`,
      assistantCallProblemText(problem, m),
      problem === "pipeline"
        ? [
            { text: gt`Cancel`, style: "cancel" },
            {
              text: gt`Assistant pipeline`,
              onPress: () => openStudioAt({ feature: "assistant", at: "select" }),
            },
          ]
        : undefined,
    );
  };

  return () => {
    if (AppState.currentState !== "active" || openingRef.current) return;
    const session = liveCallSession().getSnapshot();
    if (session.phase !== "idle" && session.call) {
      if (session.call.owner.assistant) liveCallSession().present("full");
      else session.call.owner.open();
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
        sourceThread ? gt`Development Assistant` : gt`T3 Assistant`,
        gt`Another call or recording is using audio. Try again when it ends.`,
      );
      return;
    }
    if (sourceThread) {
      openingRef.current = true;
      onOpeningChange?.(true);
      void ensureMobileProjectDevAssistantThread({
        environmentId: sourceThread.environmentId,
        projectId: sourceThread.projectId,
        sourceThread,
      })
        .then((target) => {
          if (AppState.currentState !== "active") return;
          startCall(target);
        })
        .catch((error: unknown) => {
          Alert.alert(
            gt`Development Assistant`,
            errorDisplayMessage(error, m) ??
              gt`The assistant thread is unavailable. Check your connection and try again.`,
          );
        })
        .finally(() => {
          openingRef.current = false;
          onOpeningChange?.(false);
        });
      return;
    }
    const thread = resolveAssistantThread(
      appAtomRegistry.get(environmentThreadShells.allThreadShellsAtom),
      appAtomRegistry.get(environmentProjects.projectsAtom),
    );
    if (!thread) {
      Alert.alert(
        gt`T3 Assistant`,
        gt`The assistant thread is unavailable. Check your connection and try again.`,
      );
      return;
    }
    startCall({
      kind: "global",
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      projectTitle: thread.title,
      threadId: thread.id,
      title: thread.title,
      runtimeMode: thread.runtimeMode,
      worktreePath: thread.worktreePath,
      lastError: thread.runtime?.lastError ?? null,
    });
  };
}

export function AssistantButton(props: {
  size: number;
  style: ViewStyle;
  sourceThread?: AssistantSourceThread;
  hideWhenKeyboardVisible?: boolean;
}) {
  const gt = useGT();
  const [opening, setOpening] = useState(false);
  const open = useOpenAssistant(undefined, props.sourceThread, undefined, setOpening);
  const dictate = useStartQuickDictation();
  const keyboardVisible = useSoftKeyboardShowing();
  const { floatingSidebarOpen } = useWorkspacePaneState();
  const session = liveCallSession();
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (
    snapshot.call ||
    (props.sourceThread && floatingSidebarOpen) ||
    (props.hideWhenKeyboardVisible && keyboardVisible)
  )
    return null;
  const label = props.sourceThread ? gt`Development Assistant` : gt`T3 Assistant`;
  const dictateIntent = props.sourceThread
    ? ({ kind: "assistant", sourceThread: props.sourceThread } as const)
    : ({ kind: "assistant" } as const);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={opening ? gt`Connecting to ${{ name: label }}...` : label}
      accessibilityLiveRegion="polite"
      accessibilityState={{ busy: opening }}
      accessibilityHint={gt`Hold to dictate a message`}
      accessibilityActions={[{ name: "longpress", label: gt`Dictate to Assistant` }]}
      onAccessibilityAction={() => dictate(dictateIntent)}
      delayLongPress={QUICK_DICTATION_HOLD_MS}
      onLongPress={() => dictate(dictateIntent)}
      onPress={open}
      className="absolute flex-row items-center justify-center gap-2 bg-primary shadow-md shadow-black/10 active:scale-95 active:opacity-80"
      style={{
        ...(opening ? { paddingHorizontal: 12 } : { width: props.size }),
        height: props.size,
        borderRadius: props.size / 2,
        borderCurve: "continuous",
        ...props.style,
      }}
    >
      <AssistantWave size={props.size * 0.53} />
      {opening ? (
        <Text className="font-t3-medium text-sm text-primary-foreground" numberOfLines={1}>
          {gt`Connecting...`}
        </Text>
      ) : null}
    </Pressable>
  );
}
