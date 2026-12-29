import { assistantInbox } from "@t3tools/shared/assistantInbox";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { missingWorkspacePath } from "@t3tools/contracts/orchestrationV2";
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
  type AssistantIntent,
  type AssistantSourceThread,
} from "@t3tools/client-runtime/voice-input";
import { useRef, useSyncExternalStore } from "react";
import { useGT, useMessages } from "gt-react-native";
import { Alert, AppState, Pressable, type ViewStyle } from "react-native";
import { scopedThreadKey } from "../../lib/scopedEntities";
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
import { useStartQuickDictation } from "./useQuickDictation";

export function useOpenAssistant(
  select?: ReturnType<typeof useSelectWorkspaceDetail>,
  sourceThread?: AssistantSourceThread,
  intent?: AssistantIntent,
) {
  const gt = useGT();
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const liveTools = useLiveThreadTools(select);
  const workspace = useWorkspaceTabControls();
  const openingRef = useRef(false);

  const startCall = (target: {
    readonly kind: "global" | "project";
    readonly environmentId: AssistantSourceThread["environmentId"];
    readonly projectId: AssistantSourceThread["projectId"];
    readonly projectTitle: string;
    readonly threadId: AssistantSourceThread["threadId"];
    readonly title: string;
    readonly runtimeMode: Parameters<typeof liveTools>[0]["runtimeMode"];
    readonly worktreePath: string | null;
    readonly lastError: string | null;
  }) => {
    const alertTitle = target.kind === "project" ? gt`Development Assistant` : gt`T3 Assistant`;
    if (
      !readEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope) ||
      Option.isNone(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(target.environmentId)),
      )
    ) {
      Alert.alert(
        alertTitle,
        gt`Connect to the assistant server with permission to send messages.`,
      );
      return;
    }
    const project = appAtomRegistry
      .get(environmentProjects.projectsAtom)
      .find((p) => p.id === target.projectId && p.environmentId === target.environmentId);
    const cwd = target.worktreePath ?? project?.workspaceRoot;
    if (cwd && missingWorkspacePath(target.lastError) === cwd) {
      Alert.alert(alertTitle, gt`Check the assistant workspace before starting a call.`);
      return;
    }
    requestAssistant(
      { environmentId: target.environmentId, id: target.threadId },
      () => ({
        screen: [
          rootNavigationRef.getCurrentRoute()?.name ?? "Workspace",
          workspace && appAtomRegistry.get(workspace.stateAtom).selectedTab,
        ]
          .filter(Boolean)
          .join("/"),
        projects: appAtomRegistry.get(environmentProjects.projectsAtom),
        threads: appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom),
      }),
      target.kind === "project"
        ? {
            projectTitle: target.projectTitle,
            sourceThread,
          }
        : undefined,
      intent,
    );
    const openAssistantThread = () =>
      (select ?? selectDetail)({
        name: "Thread",
        params: { environmentId: target.environmentId, threadId: target.threadId },
      });
    const request = assistantRequest.get();
    const options =
      request &&
      takeAssistantRequest(request, target.environmentId, {
        ...liveTools(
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
        thread: target.title,
        threadId: target.threadId,
        onOpenAssistantThread: openAssistantThread,
      });
    if (!options) return;
    const book = mobileLiveNotebook(
      target.environmentId === assistantInbox.environmentId &&
        target.threadId === assistantInbox.threadId &&
        target.projectId === assistantInbox.projectId &&
        target.kind !== "project",
    );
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
        alertTitle,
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
    const title = target.kind === "project" ? target.projectTitle : gt`T3 Assistant`;
    void liveCallSession().start(
      {
        key: scopedThreadKey(target.environmentId, target.threadId),
        assistant: true,
        title,
        environmentId: target.environmentId,
        open: openAssistantThread,
      },
      { ...selected, onRecord: book.saveCall },
      { title: gt`${{ name }} call`, text: title, hangUp: gt`Hang up` },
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
  const open = useOpenAssistant(undefined, props.sourceThread);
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
      accessibilityLabel={label}
      accessibilityHint={gt`Hold to dictate a message`}
      accessibilityActions={[{ name: "longpress", label: gt`Dictate to Assistant` }]}
      onAccessibilityAction={() => dictate(dictateIntent)}
      delayLongPress={QUICK_DICTATION_HOLD_MS}
      onLongPress={() => dictate(dictateIntent)}
      onPress={open}
      className="absolute items-center justify-center bg-primary shadow-md shadow-black/10 active:scale-95 active:opacity-80"
      style={{
        width: props.size,
        height: props.size,
        borderRadius: props.size / 2,
        borderCurve: "continuous",
        ...props.style,
      }}
    >
      <AssistantWave size={props.size * 0.53} />
    </Pressable>
  );
}
