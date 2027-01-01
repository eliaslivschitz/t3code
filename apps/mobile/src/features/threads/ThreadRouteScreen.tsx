import { assistantInbox } from "@t3tools/shared/assistantInbox";
import { isLiteInbox, previousLiteThreadId } from "../connection/lite";
import { AssistantFoldContext, type AssistantFoldControl } from "./assistantFolds";
import { LiteAssistantContext } from "../connection/LiteAssistantContext";
import { AssistantButton } from "../voice-input/AssistantButton";
import { LiteAssistantCall } from "../voice-input/LiteAssistantCall";
import { threadPageAttachmentId } from "@t3tools/shared/threadPage";
import { requestThreadPageSync, warmCachedThreadPage } from "../../state/threadPageCache";
import * as Dialog from "../../components/ui/Dialog";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { type EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useRememberThreadProject } from "./useRememberThreadProject";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { useWorktreeSetup } from "./use-worktree-setup";
import { worktreeSetupAgentStarted } from "@t3tools/client-runtime/worktree-setup";
import { AppBar, type AppBarMenu, type AppBarMenuItem } from "../../components/ui/AppBar";
import {
  backgroundWorkRefusedRunId,
  isBackgroundWorkRefusal,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  linkedThreadActivityLabel,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import { threadHandoffClosesComposer } from "@t3tools/client-runtime/state/peerLinks";
import {
  StackActions,
  CommonActions,
  useIsFocused,
  useNavigation,
  useRoute,
  type StaticScreenProps,
} from "@react-navigation/native";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { msg, useGT, useMessages } from "gt-react-native";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  EnvironmentId,
  MessageId,
  type ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import { isCameraThread } from "@t3tools/contracts/cameraTakes";
import { isStudioThread } from "@t3tools/contracts/studioCanvases";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useConnectionsReady, workspaceConnections } from "../../state/workspace";
import { useEnvironmentShellReadiness, useShellRemovedThread } from "../../state/shell";
import {
  forgetMobileHotThread,
  recordMobileHotThreadLeft,
  recordMobileHotThreadViewed,
} from "../../state/hot-thread-tracker";
import { restoredNewTaskDraftKey } from "../../state/new-task-draft-key";
import { clearPendingThreadCreationOutcome } from "../../state/pending-thread-creation";
import { recoverFailedThreadDraft } from "../../state/recover-failed-thread-draft";
import { useEnvironmentQuery } from "../../state/query";
import { dismissGitActionResult, useGitActionProgress } from "../../state/use-vcs-action-state";
import { vcsEnvironment } from "../../state/vcs";
import { LoadingScreen } from "../../components/LoadingScreen";
import { Platform, Pressable, View } from "react-native";
import { HeaderHeightContext } from "@react-navigation/elements";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { useStableCallback } from "../../lib/useStableCallback";
import { connectionRetryLabel } from "./floating-working-status";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useQuietThreadShell, useThreadShell } from "../../state/entities";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { connectionTone } from "../connection/connectionTone";
import { runtimeConnectionErrorText } from "../connection/environmentStatusText";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { uuidv4 } from "../../lib/uuid";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  useQuietVisibleTurnItemsValue,
  useSelectedThreadOutline,
  useThreadStructureValue,
  useSelectedThreadDetailCacheRead,
  useSelectedThreadDetailError,
  useSelectedThreadDetailHistory,
  useSelectedThreadDetailStatus,
  useSelectedThreadDetailWarmRefresh,
} from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { GitActionProgressOverlay } from "./GitActionProgressOverlay";
import type { ThreadDetailScreenProps } from "./ThreadDetailScreen";
import { ThreadScreenBinding, ThreadScreenFallback, ThreadScreenHost } from "./ThreadScreenHost";
import { draftRouteIdentity } from "./thread-route-state";
import { NewTaskDraftRouteScreen, type NewTaskDraftRouteParams } from "./NewTaskDraftRouteScreen";
import { GitOverviewSheet } from "./git/GitOverviewSheet";
import { ThreadAgentsSheet } from "./ThreadAgentsSheet";
import { ThreadBeadsPane } from "../beads/ThreadBeadsPane";
import { ThreadActionsPane } from "./ThreadActionsPane";
import { useOpenOnThreadPage } from "./useOpenOnThreadPage";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectedThreadGitActions } from "../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../state/use-selected-thread-git-state";
import { useSelectedThreadRequests } from "../../state/use-selected-thread-requests";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useMissingWorkspace } from "./useThreadWorkspace";
import { threadComposerErrorsAtom } from "../../state/thread-composer-error";
import { useThreadComposerState } from "../../state/use-thread-composer-state";
import type {
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import { resolveMergeBackTargetThreadId } from "@t3tools/client-runtime/state/thread-relationships";
import { resolveProjectDisplayTitle } from "@t3tools/client-runtime/state/project-grouping";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveLatestMergeBackRun } from "@t3tools/client-runtime/state/thread-workflows";
import { threadEnvironment } from "../../state/threads";
import { matchLiveThread, type LiveScreenAction } from "@t3tools/client-runtime/voice-input";
import { useLiveScreenActions, useLiveConfirmation } from "../voice-input/useLiveScreenActions";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useThreadListActions } from "../home/useThreadListActions";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { copyThreadReference } from "../../lib/copyThreadReference";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { useLiveThreadTools } from "../voice-input/useLiveThreadTools";
import { threadErrorText, type ThreadSyncError } from "@t3tools/client-runtime/state/threads";
import { workspacePreparationRetryRunIds } from "@t3tools/client-runtime/state/turn-item-presentation";
import { useProjects, useSideChats } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import {
  projectThreadContentPresentation,
  THREAD_CONTENT_READY,
  threadSyncStatusLabel,
} from "./threadContentPresentation";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { Inspector } from "../layout/WorkspaceInspector";
import { ThreadFileNavigatorPane } from "../files/thread-file-navigator-pane";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import type { InspectorContent } from "../layout/inspector-panes";
import {
  reopenedThreadOutcome,
  threadDetailErrorIsCurrent,
  threadRouteConnectionWait,
  threadRouteIsHydrating,
  threadRouteOpensDraft,
  threadUnavailableReason,
  type ThreadUnavailableReason,
} from "./thread-route-hydration";
import { ThreadHeader } from "./ThreadHeader";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import {
  defaultThreadStudioPlace,
  type ThreadStudioRequest,
} from "@t3tools/client-runtime/studio/thread";
import { hasStudio } from "../studio/openStudio";
import { resumeThread } from "@t3tools/client-runtime/state/resume-thread";
import {
  useAndroidWorkspaceBack,
  useWorkspaceBackAffordance,
  useWorkspaceBackNavigation,
} from "../layout/workspace/useAndroidWorkspaceNavigation";
import { ThreadInspectorHeader, type ThreadInspectorPresentation } from "./thread-inspector-header";
import { InspectorContentScope, ThreadInspectorPreview } from "./thread-inspector-preview";
import { useStartSideChat } from "./useStartSideChat";
import { useThreadStatusAnnouncements } from "./useThreadStatusAnnouncements";
import type { ThreadInspectorMode, ThreadInspectorTarget } from "./thread-inspector-navigation";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  forgetWorkspaceThread,
  workspaceThreadReopening,
} from "../layout/workspace/workspace-selection-store";

const selectHasDeferredTurnWork = (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) =>
  rows.some((row) => row.item.deferredWork?.deferredTurn === true);

const selectRetryablePreparation = (structure: ThreadStructure | null) =>
  structure !== null &&
  workspacePreparationRetryRunIds(structure.runs, structure.turnItems).size > 0;

function firstRouteParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim().length === 0 ? null : first;
}

const RECONNECT_ERROR_DELAY_MS = 5_000;
const AVAILABLE_CONNECTION_STATE_ATOM: Atom.Atom<{
  readonly connectionState: EnvironmentConnectionPhase;
}> = Atom.make({ connectionState: "available" as const });

function useRouteConnectionState(
  environmentId: EnvironmentId | null,
  runtimeConnectionState: EnvironmentConnectionPhase | undefined,
): EnvironmentConnectionPhase {
  const fallbackConnectionState = useAtomValue(
    environmentId === null ? workspaceConnections.stateAtom : AVAILABLE_CONNECTION_STATE_ATOM,
    (state) => state.connectionState,
  );
  return runtimeConnectionState ?? fallbackConnectionState;
}
const EMPTY_THREAD_KEYBOARD_COMMANDS: ReadonlyArray<never> = [];
const AGENTS_THREAD_KEYBOARD_COMMANDS = ["agents"] as const;
const UNREACHABLE_WAIT_SETTLE_MS = 1_000;

// The inspector pane's bar belongs to ThreadInspectorHeader; the fallback must not draw its own.
const InspectorHeaderShownContext = createContext(false);

function ThreadRouteFallbackLayout(props: {
  readonly children: ReactNode;
  readonly subtitle?: string;
}) {
  const gt = useGT();
  const goBack = useWorkspaceBackNavigation();
  const showBack = useWorkspaceBackAffordance();
  const inspectorHeaderShown = use(InspectorHeaderShownContext);
  return (
    <ThreadScreenFallback
      header={
        inspectorHeaderShown ? undefined : (
          <AppBar
            title={gt`Thread`}
            {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
            onBackToList={showBack ? goBack : undefined}
            hideBottomBorder
          />
        )
      }
    >
      {props.children}
    </ThreadScreenFallback>
  );
}

function OpeningThreadLoadingScreen() {
  const gt = useGT();
  return (
    <ThreadRouteFallbackLayout>
      <LoadingScreen message={gt`Opening thread…`} messagePlacement="above-spinner" embedded />
    </ThreadRouteFallbackLayout>
  );
}

type ThreadRouteScreenRouteProps = StaticScreenProps<{
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly studio?: import("@t3tools/client-runtime/studio/thread").ThreadStudioRequest | undefined;
  readonly draft?: NewTaskDraftRouteParams;
  readonly inspector?: ThreadInspectorTarget;
  readonly prompt?: string | string[];
}>;

interface ThreadRouteScreenProps extends ThreadRouteScreenRouteProps {
  readonly inspectorPresentation?: ThreadInspectorPresentation;
  readonly onReturnToThread?: () => void;
  readonly renderInspector?: () => ReactNode;
}

/** A centered message column for the thread route, the same width on every screen. */
function ThreadRouteMessage(props: {
  readonly title: string;
  readonly detail: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  // iOS draws the header over this view. Even padding keeps the block centered on the whole screen
  // while text too large to fit still starts below the header and scrolls.
  const headerInset = use(HeaderHeightContext) ?? 0;
  const inset = Platform.OS === "ios" ? headerInset : 0;
  return (
    <ThreadRouteFallbackLayout
      {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
    >
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="never"
        contentContainerClassName="flex-grow items-center justify-center px-8"
        contentContainerStyle={{ paddingTop: inset, paddingBottom: inset }}
      >
        {/* One fixed width for every message, so the buttons are the same size on each screen. The
        bottom margin lifts the block a little above center, where it reads as centered. */}
        <View className="mb-24 w-[256px] max-w-full items-center">
          <Text textRole="title" className="text-center font-t3-bold text-foreground">
            {props.title}
          </Text>
          <Text
            textRole="body"
            className="mt-1.5 text-center font-sans leading-normal text-foreground-muted"
          >
            {props.detail}
          </Text>
          <View className="mt-6 flex-row flex-wrap justify-center gap-2 self-stretch">
            {props.children}
          </View>
        </View>
      </ScreenScrollView>
    </ThreadRouteFallbackLayout>
  );
}

/**
 * One of the thread route's pill buttons. Two split the message column's width evenly; a label
 * too wide for its half puts each button on its own line.
 */
function ThreadRouteButton(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly tone: "primary" | "secondary";
  readonly busy?: boolean;
}) {
  const busy = props.busy === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={props.onPress}
      className={cn(
        "min-h-[44px] min-w-[124px] max-w-full grow flex-row items-center justify-center gap-2 rounded-full px-3 py-2 active:opacity-70 android:min-h-[48px]",
        props.tone === "primary" ? "bg-primary" : "border border-foreground/15",
        busy && "opacity-55",
      )}
    >
      {busy ? <AppActivityIndicator size={14} colorClassName="accent-primary-foreground" /> : null}
      <Text
        textRole="footnote"
        className={cn(
          "shrink text-center font-t3-bold",
          props.tone === "primary" ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function ThreadUnavailableScreen(props: {
  readonly reason: ThreadUnavailableReason;
  readonly environment: string;
  readonly onReconnect: () => void;
  readonly onOpenConnections?: () => void;
  readonly onAddEnvironment?: () => void;
}) {
  const gt = useGT();
  const { environment } = props;
  if (props.reason === "unknown-environment") {
    return (
      <ThreadRouteMessage
        title={gt`Environment not added`}
        detail={gt`Add it to open this thread.`}
      >
        {props.onAddEnvironment ? (
          <ThreadRouteButton
            tone="primary"
            label={gt`Add environment`}
            onPress={props.onAddEnvironment}
          />
        ) : null}
      </ThreadRouteMessage>
    );
  }
  if (props.reason === "unsupported") {
    // The supervisor pauses an incompatible environment, so Reconnect could not help here.
    return (
      <ThreadRouteMessage
        title={gt`Client not supported`}
        detail={gt`Use compatible versions of the app and server to connect.`}
        subtitle={environment}
      >
        {props.onOpenConnections ? (
          <ThreadRouteButton
            tone="primary"
            label={gt`Connections`}
            onPress={props.onOpenConnections}
          />
        ) : null}
      </ThreadRouteMessage>
    );
  }
  const switchedOff = props.reason === "switched-off";
  return (
    <ThreadRouteMessage
      title={switchedOff ? gt`${{ environment }} is switched off` : gt`Thread not found`}
      detail={
        switchedOff
          ? gt`Turn it on to open this thread.`
          : gt`It may be deleted or not on ${{ environment }}.`
      }
      subtitle={environment}
    >
      <ThreadRouteButton
        tone="primary"
        label={switchedOff ? gt({ context: "switch an environment on" })`Turn on` : gt`Reconnect`}
        onPress={props.onReconnect}
      />
      {props.onOpenConnections ? (
        <ThreadRouteButton
          tone="secondary"
          label={gt`Connections`}
          onPress={props.onOpenConnections}
        />
      ) : null}
    </ThreadRouteMessage>
  );
}

function ThreadConnectionWaitScreen(props: {
  readonly environment: string;
  readonly connecting: boolean;
  readonly onRetry: () => void;
  readonly onOpenConnections?: () => void;
}) {
  const gt = useGT();
  return (
    <ThreadRouteMessage
      title={
        props.connecting
          ? gt`Connecting to ${{ environment: props.environment }}`
          : gt`Can't reach ${{ environment: props.environment }}`
      }
      detail={gt`The thread opens once it connects.`}
      subtitle={props.environment}
    >
      <ThreadRouteButton
        tone="primary"
        label={props.connecting ? gt`Retrying…` : gt`Retry`}
        busy={props.connecting}
        onPress={props.onRetry}
      />
      {props.onOpenConnections ? (
        <ThreadRouteButton
          tone="secondary"
          label={gt`Connections`}
          onPress={props.onOpenConnections}
        />
      ) : null}
    </ThreadRouteMessage>
  );
}

/** A thread that can't load opens a new task in its environment instead of a dead end. */
function UnavailableThreadDraftRedirect(props: { readonly environmentId: EnvironmentId }) {
  const navigation = useNavigation();
  const isFocused = useIsFocused();
  const projects = useProjects();
  const openDraft = useEffectEvent(() => {
    // A retained copy of this route in another tab can see focus in the same commit.
    if (!navigation.isFocused()) return;
    const project = projects.find((candidate) => candidate.environmentId === props.environmentId);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: project
          ? {
              requestId: uuidv4(),
              environmentId: String(project.environmentId),
              projectId: String(project.id),
            }
          : { requestId: uuidv4() },
      }),
    );
  });
  // A route under another screen waits until it is shown again: replace acts on the focused route.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replaces this route with a new draft thread route once it is focused
  useEffect(() => {
    if (isFocused) openDraft();
  }, [isFocused]);
  return <OpeningThreadLoadingScreen />;
}

/**
 * A chat the workspace reopened by itself and that is archived or deleted: back to the list, for
 * good. Render it only for the focused route: going back acts on the page in front.
 */
function ReopenedThreadClose(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const goBack = useWorkspaceBackNavigation();
  const close = useEffectEvent(() => {
    forgetWorkspaceThread(props.environmentId, props.threadId);
    goBack();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves this route for the list on mount: the workspace reopened the chat by itself and it is gone
  useEffect(() => {
    close();
  }, []);
  return <OpeningThreadLoadingScreen />;
}

export function ThreadRouteScreen(props: ThreadRouteScreenProps) {
  const [control, publish] = useState<AssistantFoldControl | null>(null);
  return (
    <AssistantFoldContext value={{ control, publish }}>
      <ThreadScreenHost>
        {props.route.params?.draft ? (
          <NewTaskDraftRouteScreen
            key={draftRouteIdentity(props.route.params.draft)}
            route={{ ...props.route, params: props.route.params.draft }}
          />
        ) : (
          <LiveThreadRouteController {...props} />
        )}
      </ThreadScreenHost>
    </AssistantFoldContext>
  );
}

function LiveThreadRouteController(props: ThreadRouteScreenProps) {
  const gt = useGT();
  useAndroidWorkspaceBack();
  const connectionsReady = useConnectionsReady();
  const { selectedThread, selectedThreadListed, selectedThreadDetailRef } = useThreadSelection();
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const threadIdRaw = firstRouteParam(params.threadId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const viewedDetailEnvironmentId =
    selectedThreadDetailRef !== null &&
    environmentId !== null &&
    threadIdRaw !== null &&
    selectedThreadDetailRef.environmentId === environmentId &&
    selectedThreadDetailRef.threadId === threadIdRaw
      ? selectedThreadDetailRef.environmentId
      : null;
  const viewedDetailThreadId =
    viewedDetailEnvironmentId !== null ? selectedThreadDetailRef!.threadId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the open thread with the hot keep-alive pool once its creation is delivered
  useEffect(() => {
    if (viewedDetailEnvironmentId === null || viewedDetailThreadId === null) return;
    const ref = { environmentId: viewedDetailEnvironmentId, threadId: viewedDetailThreadId };
    recordMobileHotThreadViewed(ref);
    return () => {
      recordMobileHotThreadLeft(ref);
    };
  }, [viewedDetailEnvironmentId, viewedDetailThreadId]);
  const { presentation: routeEnvironmentPresentation } = useEnvironmentPresentation(environmentId);
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const routeEnvironmentShellState = useEnvironmentShellReadiness(environmentId);
  const onReconnectEnvironment = useRetryEnvironment();
  const navigation = useNavigation();
  const routeName = useRoute().name;
  const routeConnectionState = useRouteConnectionState(
    environmentId,
    routeEnvironmentRuntime?.connectionState,
  );
  const routeThreadKey =
    environmentId !== null && threadIdRaw !== null
      ? scopedThreadKey(environmentId, ThreadId.make(threadIdRaw))
      : null;
  const selectedThreadKey =
    selectedThread === null
      ? null
      : scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  const detailStatus = useSelectedThreadDetailStatus();
  const detailError = useSelectedThreadDetailError();
  const [errorBeforeConnected, setErrorBeforeConnected] = useState(() =>
    routeConnectionState === "connected" ? Option.none<ThreadSyncError>() : detailError,
  );
  if (routeConnectionState !== "connected" && errorBeforeConnected !== detailError) {
    setErrorBeforeConnected(detailError);
  }
  const routeThreadShown = selectedThread !== null && selectedThreadKey === routeThreadKey;
  const focused = useIsFocused();
  const reopening =
    routeName === "Thread" &&
    !props.inspectorPresentation &&
    environmentId !== null &&
    threadIdRaw !== null
      ? workspaceThreadReopening(environmentId, ThreadId.make(threadIdRaw))
      : null;
  // A row of the synced shell proves a reopened chat exists; a cached row can predate its removal.
  // Until that proof arrives, its detail can still close it.
  const [provenReopening, setProvenReopening] = useState<number | null>(null);
  if (
    reopening !== null &&
    selectedThreadListed &&
    routeEnvironmentShellState.synced &&
    provenReopening !== reopening
  ) {
    setProvenReopening(reopening);
  }
  const reopenedUnproven = reopening !== null && provenReopening !== reopening;
  const removedByShell = useShellRemovedThread(
    environmentId,
    threadIdRaw === null ? null : ThreadId.make(threadIdRaw),
  );
  const [shownThreadKey, setShownThreadKey] = useState<string | null>(null);
  // The screen is reused across threads, so a thread shown on an earlier visit doesn't count.
  const nextShownThreadKey =
    routeThreadShown || shownThreadKey === routeThreadKey ? routeThreadKey : null;
  if (nextShownThreadKey !== shownThreadKey) {
    setShownThreadKey(nextShownThreadKey);
  }
  const [unreachableThreadKey, setUnreachableThreadKey] = useState<string | null>(null);
  const attemptWait = routeThreadShown
    ? null
    : threadRouteConnectionWait({
        environmentActive:
          routeEnvironmentRuntime !== null && routeEnvironmentPresentation?.entry.enabled === true,
        connectionState: routeConnectionState,
        detailStatus,
      });
  // A failed attempt holds for a moment before it replaces the loading screen, so a cached thread's
  // local read or a quick reconnect never flashes the waiting screen.
  const attemptFailed =
    useDelayedStatus(
      `unreachable:${routeThreadKey ?? ""}`,
      attemptWait === "unreachable" ? "unreachable" : null,
      UNREACHABLE_WAIT_SETTLE_MS,
    ) !== null;
  const waitedBefore = unreachableThreadKey === routeThreadKey;
  const connectionWait =
    attemptWait === "unreachable" && !attemptFailed && !waitedBefore ? "connecting" : attemptWait;
  if (
    unreachableThreadKey !== null &&
    (unreachableThreadKey !== routeThreadKey || routeThreadShown)
  ) {
    setUnreachableThreadKey(null);
  } else if (connectionWait === "unreachable" && unreachableThreadKey !== routeThreadKey) {
    setUnreachableThreadKey(routeThreadKey);
  }
  const withInspectorHeader = (content: ReactNode) =>
    props.inspectorPresentation ? (
      <InspectorHeaderShownContext value>
        <ThreadInspectorHeader
          title={selectedThread?.title ?? gt`Thread`}
          {...props.inspectorPresentation}
        />
        {content}
      </InspectorHeaderShownContext>
    ) : (
      content
    );

  if (environmentId === null || threadIdRaw === null) {
    return withInspectorHeader(<OpeningThreadLoadingScreen />);
  }

  const detailHasError = threadDetailErrorIsCurrent({
    connectionState: routeConnectionState,
    error: detailError,
    errorBeforeConnected,
  });
  const reopened = reopenedUnproven
    ? reopenedThreadOutcome({
        // A subagent opened beside the chat lives in this route's params, not on a route above.
        alone: focused && params.inspector === undefined,
        removed: removedByShell,
        isLoadingConnections: !connectionsReady,
        environmentRegistered: routeEnvironmentRuntime !== null,
        connectionState: routeConnectionState,
        detailStatus,
        detailHasError,
        thread: routeThreadShown ? selectedThread : null,
      })
    : "keep";
  if (reopened === "close") {
    return (
      <ReopenedThreadClose environmentId={environmentId} threadId={ThreadId.make(threadIdRaw)} />
    );
  }
  if (reopened === "wait") return <OpeningThreadLoadingScreen />;

  if (routeThreadShown) {
    // ThreadRouteContent draws its own inspector header so it can show the sync status.
    return (
      <InspectorHeaderShownContext value={props.inspectorPresentation !== undefined}>
        <ThreadRouteContent
          {...props}
          detailStatus={detailStatus}
          detailError={Option.getOrNull(detailError)}
        />
      </InspectorHeaderShownContext>
    );
  }

  const stillHydrating = threadRouteIsHydrating({
    isLoadingConnections: !connectionsReady,
    environmentRegistered: routeEnvironmentRuntime !== null,
    localCacheRead: routeEnvironmentShellState.cacheRead,
    connectionState: routeConnectionState,
    shellStatus: routeEnvironmentShellState.status,
    shellHasError: routeEnvironmentShellState.hasError,
    detailStatus,
    detailHasError,
  });

  // Once an attempt has failed, later attempts show on the wait screen instead of the loading screen.
  if (connectionWait === "unreachable" || (connectionWait === "connecting" && waitedBefore)) {
    return withInspectorHeader(
      <ThreadConnectionWaitScreen
        environment={routeEnvironmentPresentation?.entry.target.label ?? environmentId}
        connecting={connectionWait === "connecting"}
        onRetry={() => onReconnectEnvironment(environmentId)}
        {...(navigation.getState()?.routeNames.includes("Connections")
          ? {
              onOpenConnections: () => {
                void navigation.navigate("Connections");
              },
            }
          : {})}
      />,
    );
  }

  if (stillHydrating || connectionWait === "connecting") {
    return withInspectorHeader(<OpeningThreadLoadingScreen />);
  }

  if (
    routeName === "Thread" &&
    !props.inspectorPresentation &&
    navigation.getState()?.routeNames.includes("Home") &&
    threadRouteOpensDraft({
      detailStatus,
      threadWasShown: shownThreadKey === routeThreadKey,
    })
  ) {
    return <UnavailableThreadDraftRedirect environmentId={environmentId} />;
  }

  return withInspectorHeader(
    <ThreadUnavailableScreen
      reason={threadUnavailableReason({
        environmentRegistered: routeEnvironmentRuntime !== null,
        environmentEnabled: routeEnvironmentPresentation?.entry.enabled !== false,
        connectionState: routeConnectionState,
      })}
      environment={routeEnvironmentPresentation?.entry.target.label ?? environmentId}
      onReconnect={() => onReconnectEnvironment(environmentId)}
      {...(navigation.getState()?.routeNames.includes("Connections")
        ? {
            onOpenConnections: () => {
              void navigation.navigate("Connections");
            },
          }
        : {})}
      {...(navigation.getState()?.routeNames.includes("ConnectionsNew")
        ? {
            onAddEnvironment: () => {
              void navigation.navigate("ConnectionsNew", { linked: environmentId });
            },
          }
        : {})}
    />,
  );
}

function ThreadRouteHeader(
  props: Omit<ComponentProps<typeof ThreadHeader>, "subtitle"> & {
    readonly project: EnvironmentProject | null;
    readonly statusLabel: string | null;
    readonly environmentLabel: string | null;
    readonly originLabel: string | null;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const projectGroupingSettings = useMobileProjectGroupingSettings();
  const { project, statusLabel, environmentLabel, originLabel, ...headerProps } = props;
  const projectTitle = isStudioThread(headerProps.threadId)
    ? gt`Studio`
    : project
      ? (scratchProjectDefaultLabel(project, m) ??
        resolveProjectDisplayTitle(project, projects, projectGroupingSettings))
      : null;
  const subtitle =
    statusLabel ?? [projectTitle, environmentLabel, originLabel].filter(Boolean).join(" · ");
  return <ThreadHeader {...headerProps} subtitle={subtitle} />;
}

function ThreadRouteContent(
  props: ThreadRouteScreenProps & {
    readonly detailStatus: ReturnType<typeof useSelectedThreadDetailStatus>;
    readonly detailError: ThreadSyncError | null;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const { layout, showInspector, toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const onReconnectEnvironment = useRetryEnvironment();
  const {
    selectedThread,
    selectedThreadListed,
    selectedThreadCreation,
    selectedThreadDetailRef,
    selectedThreadProject,
    selectedEnvironmentConnection,
  } = useThreadSelection();
  useRememberThreadProject(selectedThreadProject);
  const canOperateThread = useEnvironmentScope(
    selectedThread?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const selectedThreadDetail = useSelectedThreadOutline()?.projection ?? null;
  const retryablePreparation = useThreadStructureValue(
    selectedThreadDetailRef,
    selectRetryablePreparation,
  );
  const detailHistory = useSelectedThreadDetailHistory();
  const detailWarmRefresh = useSelectedThreadDetailWarmRefresh();
  const detailCacheRead = useSelectedThreadDetailCacheRead();
  const { selectedThreadCwd, selectedThreadWorktreePath } = useSelectedThreadWorktree();
  const lite = use(LiteAssistantContext);
  const inbox =
    lite && !!selectedThread && isLiteInbox(selectedThread.environmentId, selectedThread.id);
  const assistantControl = use(AssistantFoldContext)?.control;
  const startSideChat = useStartSideChat();
  const missingWorkspace = useMissingWorkspace(selectedThread);
  const [studioControls, publishStudio] = useState<ThreadStudioControls | null>(null);
  const [studioVisitedKey, setStudioVisitedKey] = useState<string | null>(null);
  const lastStudioPlaceRef = useRef<{ threadKey: string; place: ThreadStudioRequest } | null>(null);
  const route = props.route;
  const canShowStudio =
    selectedThread &&
    !props.inspectorPresentation &&
    hasStudio() &&
    selectedThread.id === route.params?.threadId &&
    selectedThread.environmentId === route.params.environmentId;
  const studioOpen = canShowStudio && route.params?.studio !== undefined;
  const currentThreadStudioKey = selectedThread
    ? scopedThreadKey(selectedThread.environmentId, selectedThread.id)
    : null;
  if (studioOpen && currentThreadStudioKey !== null) {
    if (studioVisitedKey !== currentThreadStudioKey) setStudioVisitedKey(currentThreadStudioKey);
  }
  const setStudio = (open: boolean) => {
    if (!selectedThread) return;
    if (!open) {
      if (currentThreadStudioKey !== null) {
        const focused = studioControls?.focus;
        if (focused?.feature) {
          lastStudioPlaceRef.current = {
            threadKey: currentThreadStudioKey,
            place: {
              feature: focused.feature,
              ...(focused.canvasId ? { at: focused.canvasId } : {}),
              env: selectedThread.environmentId,
            },
          };
        } else if (route.params?.studio?.feature) {
          lastStudioPlaceRef.current = {
            threadKey: currentThreadStudioKey,
            place: route.params.studio,
          };
        }
      }
      navigation.dispatch(CommonActions.setParams({ studio: undefined }));
      return;
    }
    const remembered =
      lastStudioPlaceRef.current?.threadKey === currentThreadStudioKey
        ? lastStudioPlaceRef.current.place
        : undefined;
    navigation.dispatch(
      CommonActions.setParams({
        studio: defaultThreadStudioPlace({
          threadId: selectedThread.id,
          env: selectedThread.environmentId,
          lastPlace: remembered,
        }),
      }),
    );
  };
  const closeStudio = () => setStudio(false);
  const showStudioToggleInHeader =
    canShowStudio &&
    !studioOpen &&
    (isStudioThread(selectedThread.id) ||
      isCameraThread(selectedThread.id) ||
      studioVisitedKey === currentThreadStudioKey);
  const composer = useThreadComposerState({
    startSideChat: (source, message, settings) =>
      startSideChat(source, inbox ? { ...message, stayInInbox: true } : message, settings),
    workspaceMissing: missingWorkspace !== null,
    studioFocus: studioOpen ? studioControls?.focus : undefined,
  });
  const gitState = useSelectedThreadGitState();
  const gitActions = useSelectedThreadGitActions();
  const requests = useSelectedThreadRequests();
  useThreadStatusAnnouncements({
    threadKey:
      selectedThread === null || isProviderNativeSubagentThread(selectedThread.source)
        ? null
        : scopedThreadKey(selectedThread.environmentId, selectedThread.id),
    // A preview beside its host names its thread, so the two threads' statuses can't be confused.
    subject:
      props.inspectorPresentation !== undefined && "onMaximize" in props.inspectorPresentation
        ? (selectedThread?.title ?? null)
        : null,
    approvalRequestId: requests.activePendingApproval?.requestId ?? null,
    userInputRequestId: requests.activePendingUserInput?.requestId ?? null,
    shellRequestId: selectedThread?.source.pendingRuntimeRequest?.id ?? null,
    shellPendingUserInput: selectedThread?.hasPendingUserInput === true,
    working: composer.activeWorkStartedAt !== null || composer.isCompacting,
    run: composer.selectedThreadAnnouncedRun,
    detailBehind: composer.selectedThreadDetailBehindShell,
  });
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, "thread interrupt");
  const resumeThreadQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    label: "resume queue",
    reportFailure: false,
  });
  const continueThreadRun = useAtomCommand(threadEnvironment.startTurn, {
    label: "continue thread",
    reportFailure: false,
  });
  const setThreadRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, {
    label: "set thread runtime mode",
    reportFailure: false,
  });
  const setThreadInteractionMode = useAtomCommand(threadEnvironment.setInteractionMode, {
    label: "set thread interaction mode",
    reportFailure: false,
  });
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const hasDeferredTurnWork = useQuietVisibleTurnItemsValue(
    selectedThreadDetailRef,
    selectHasDeferredTurnWork,
  );
  const historyControls = (() => {
    const history = detailHistory;
    if (!selectedThread) {
      return undefined;
    }
    const gaps = history.gaps ?? [];
    if (
      !history.hasMoreHistory &&
      history.error === null &&
      gaps.length === 0 &&
      !hasDeferredTurnWork
    ) {
      return undefined;
    }
    return {
      hasMoreHistory: history.hasMoreHistory,
      loading: history.loading,
      error: history.error === null ? null : threadErrorText(history.error, m),
      gaps,
      hasDeferredTurnWork,
      onLoadGap: (gapSeamItemId: string) =>
        loadEarlierHistory({
          environmentId: selectedThread.environmentId,
          input: { threadId: selectedThread.id, gapSeamItemId },
        }),
      onLoadEarlier: () => {
        void loadEarlierHistory({
          environmentId: selectedThread.environmentId,
          input: { threadId: selectedThread.id },
        });
      },
      onLoadThrough: (throughEntryId: string) => {
        void loadEarlierHistory({
          environmentId: selectedThread.environmentId,
          // The feed draws gaps, so a message far back loads as the page around it.
          input: { threadId: selectedThread.id, throughEntryId, detach: true },
        });
      },
    };
  })();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const liveTools = useLiveThreadTools();
  const openPullRequest = useOpenPullRequest();
  const mergeBack = useAtomCommand(threadEnvironment.mergeBack, "merge thread back");
  const mergeBackTargetThreadId = resolveMergeBackTargetThreadId(selectedThreadDetail);
  const mergeBackTargetThread = useThreadShell(
    selectedThread !== null && mergeBackTargetThreadId !== null
      ? scopeThreadRef(selectedThread.environmentId, mergeBackTargetThreadId)
      : null,
  );
  const mergeBackRun =
    selectedThreadDetail === null ? null : resolveLatestMergeBackRun(selectedThreadDetail);
  const mergeBackBusyRef = useRef(false);
  const handleMergeBack = async () => {
    if (
      mergeBackBusyRef.current ||
      !selectedThread ||
      !readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope) ||
      mergeBackTargetThreadId === null ||
      mergeBackRun === null
    ) {
      return;
    }
    mergeBackBusyRef.current = true;
    const result = await mergeBack({
      environmentId: selectedThread.environmentId,
      input: {
        sourceThreadId: selectedThread.id,
        targetThreadId: mergeBackTargetThreadId,
        runId: mergeBackRun.id,
        creationSource: "mobile",
      },
    });
    mergeBackBusyRef.current = false;
    if (result._tag !== "Success") return;
    selectDetail({
      name: "Thread",
      params: { environmentId: selectedThread.environmentId, threadId: mergeBackTargetThreadId },
    });
  };
  const params = props.route.params ?? {};
  const environmentIdRaw = firstRouteParam(params.environmentId);
  const environmentId = environmentIdRaw ? EnvironmentId.make(environmentIdRaw) : null;
  const threadId = firstRouteParam(params.threadId);
  const routeThreadIdentity =
    environmentIdRaw !== null && threadId !== null ? `${environmentIdRaw}:${threadId}` : null;
  // The chosen mode survives thread switches; "route" only applies while the route
  // supplies an inspector, which is also the default whenever it does.
  const [chosenInspectorMode, setChosenInspectorMode] = useState<ThreadInspectorMode | null>(null);
  const [filesFromActions, setFilesFromActions] = useState(false);
  const previewTarget = props.inspectorPresentation ? undefined : params.inspector;
  const inspectorMode = (() => {
    if (previewTarget) return "preview";
    const mode =
      props.renderInspector === undefined
        ? chosenInspectorMode === "route"
          ? null
          : chosenInspectorMode
        : chosenInspectorMode === null || chosenInspectorMode === "route"
          ? "route"
          : chosenInspectorMode;
    return mode === "files" && selectedThreadCwd === null ? null : mode;
  })();
  const revealPreview = useEffectEvent(() => showInspector());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the workspace navigator's inspector pane when route params bring a preview target
  useEffect(() => {
    if (previewTarget) revealPreview();
  }, [previewTarget]);
  const routeEnvironmentRuntime = useRemoteEnvironmentRuntime(environmentId);
  const routeConnectionState = useRouteConnectionState(
    environmentId,
    routeEnvironmentRuntime?.connectionState,
  );
  const routeConnectionError = routeEnvironmentRuntime
    ? runtimeConnectionErrorText(routeEnvironmentRuntime, m)
    : null;
  const selectedThreadWithDraftSettings = selectedThread
    ? {
        ...selectedThread,
        modelSelection: composer.modelSelection ?? selectedThread.modelSelection,
        runtimeMode: composer.runtimeMode ?? selectedThread.runtimeMode,
        interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      }
    : null;

  const usesNativeHeaderGlass = NATIVE_LIQUID_GLASS_SUPPORTED;
  const delegatedFrom = selectedThread?.delegatedFrom ?? null;
  const delegatedFromRef =
    delegatedFrom === null
      ? null
      : scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId);
  // The title it had at delegation, until this client sees the parent itself.
  const delegatedFromThread = useQuietThreadShell(delegatedFromRef);
  // A linked environment's delegated task names its parent; other linked work its origin.
  const headerOriginLabel =
    delegatedFrom !== null
      ? gt`Subagent of ${{ title: delegatedFromThread?.title ?? delegatedFrom.title }}`
      : selectedThread?.linkOrigin
        ? gt`From ${{ origin: selectedThread.linkOrigin.label }}`
        : null;
  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );
  const handleReconnectEnvironment = () => {
    if (!environmentId) {
      return;
    }
    onReconnectEnvironment(environmentId);
  };

  const gitActionProgressTarget = {
    environmentId: selectedThread?.environmentId ?? null,
    cwd: selectedThreadCwd,
  };
  const gitActionThreadRef =
    selectedThread === null
      ? null
      : { environmentId: selectedThread.environmentId, threadId: selectedThread.id };
  const gitActionProgress = useGitActionProgress(gitActionProgressTarget, gitActionThreadRef);

  const handleOpenGitInspector = () => {
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("git");
    showInspector();
  };
  const handleOpenFilesInspector = () => {
    if (selectedThread === null || selectedThreadCwd === null) {
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode(props.renderInspector === undefined ? "files" : "route");
    setFilesFromActions(false);
    showInspector();
  };
  const handleOpenBeadsInspector = () => {
    if (selectedThread === null) {
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("beads");
    showInspector();
  };
  const handleOpenActionsInspector = () => {
    if (selectedThread === null) {
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("actions");
    showInspector();
  };
  const handleOpenFilesFromActions = () => {
    handleOpenFilesInspector();
    setFilesFromActions(true);
  };
  const handleOpenAgentsInspector = () => {
    if (selectedThread === null) {
      return;
    }
    navigation.setParams({ inspector: undefined });
    setChosenInspectorMode("agents");
    showInspector();
  };
  useHardwareKeyboardCommand(
    props.inspectorPresentation ? EMPTY_THREAD_KEYBOARD_COMMANDS : AGENTS_THREAD_KEYBOARD_COMMANDS,
    () => {
      if (selectedThread === null || !navigation.isFocused()) return false;
      handleOpenAgentsInspector();
      return true;
    },
  );
  const handleSelectInspectorFile = (path: string) => {
    if (selectedThread === null) {
      return;
    }
    const params = {
      environmentId: String(selectedThread.environmentId),
      threadId: String(selectedThread.id),
      path: projectPanelPath(path)
        .split("/")
        .filter((segment) => segment.length > 0),
    };
    navigation.navigate("ThreadFile", params);
  };
  const threadPageId = selectedThread ? threadPageAttachmentId(selectedThread.id) : null;
  const handleOpenThreadPage =
    selectedThread &&
    threadPageId !== null &&
    // Lite uses this route only for files. The cover screen has no attachment route.
    !lite &&
    navigation.getState()?.routeNames.includes("ThreadAttachment")
      ? () => {
          const ref = {
            environmentId: selectedThread.environmentId,
            threadId: selectedThread.id,
          };
          warmCachedThreadPage(ref);
          requestThreadPageSync(ref, { force: true });
          void navigation.navigate("ThreadAttachment", {
            environmentId: String(selectedThread.environmentId),
            threadId: String(selectedThread.id),
            attachmentId: threadPageId,
            name: selectedThread.title || gt`Thread page`,
            mimeType: "text/html",
            sizeBytes: "0",
            htmlRender: "1",
            threadPage: "1",
          });
        }
      : undefined;
  useOpenOnThreadPage(
    // The page opens over the thread itself, not over its files or a link into a preview.
    selectedThread &&
      !props.inspectorPresentation &&
      props.renderInspector === undefined &&
      previewTarget === undefined
      ? scopedThreadKey(selectedThread.environmentId, selectedThread.id)
      : null,
    selectedThread,
    handleOpenThreadPage,
    route.params?.studio?.feature === "video",
  );

  const threadGitControlProps = {
    environmentId: environmentIdRaw ?? "",
    threadId: threadId ?? "",
    onOpenFilesInspector: selectedThreadCwd !== null ? handleOpenFilesInspector : undefined,
    onOpenGitInspector: handleOpenGitInspector,
    currentBranch: selectedThread?.branch ?? null,
    tracksRepositories: (selectedThreadProject?.trackedFolders?.length ?? 0) > 0,
    gitStatus: gitStatus.data,
    gitOperationLabel: gitState.gitOperationLabel,
    canOpenFiles: Boolean(selectedThreadProject?.workspaceRoot),
    onOpenThreadPage: handleOpenThreadPage,
    onPull: gitActions.onPullSelectedThreadBranch,
    onRunAction: gitActions.onRunSelectedThreadGitAction,
  };
  const requiresWorktreePath =
    selectedThreadDetail === null ||
    selectedThreadCreation?.message.creation?.workspaceMode === "worktree" ||
    selectedThreadDetail.runs.findLast((run) => run.workspacePreparation !== undefined)
      ?.workspacePreparation?.type === "worktree";
  const renderGitInspector = () => (
    <GitOverviewSheet
      presentation="inspector"
      route={{ params: { environmentId: environmentId!, threadId: threadId! } }}
    />
  );
  const renderAgentsInspector = () =>
    environmentId !== null && threadId !== null ? (
      <ThreadAgentsInspectorWhileVisible
        key={`${environmentId}:${threadId}`}
        active={inspectorMode === "agents"}
        environmentId={environmentId}
        threadId={ThreadId.make(threadId)}
      />
    ) : null;
  const renderBeadsInspector = () =>
    environmentId !== null && threadId !== null && selectedThread !== null ? (
      <ThreadBeadsInspectorWhileVisible
        active={inspectorMode === "beads"}
        environmentId={environmentId}
        projectId={selectedThread.projectId}
        threadId={ThreadId.make(threadId)}
      />
    ) : null;
  const routeNames = navigation.getState()?.routeNames;
  const renderActionsInspector = () =>
    selectedThread !== null ? (
      <ThreadActionsInspectorWhileVisible
        active={inspectorMode === "actions"}
        environmentId={selectedThread.environmentId}
        threadId={selectedThread.id}
        gitControls={threadGitControlProps}
        cwd={requiresWorktreePath ? selectedThreadWorktreePath : selectedThreadCwd}
        worktreePath={selectedThreadWorktreePath}
        onOpenFiles={selectedThreadCwd !== null ? handleOpenFilesFromActions : null}
        onOpenAgents={handleOpenAgentsInspector}
        studio={
          canShowStudio
            ? {
                context: isStudioThread(selectedThread.id)
                  ? undefined
                  : {
                      id: selectedThread.id,
                      project: selectedThread.projectId,
                      model: selectedThread.modelSelection.model,
                      status: threadStatusLabel ?? selectedThread.latestRun?.status ?? null,
                      hooks: routeEnvironmentRuntime?.serverConfig?.settings.lifecycleHooks,
                    },
                shown: Boolean(studioOpen),
                onPress: () => setStudio(!studioOpen),
              }
            : null
        }
        sideChats={
          canShowSideChats
            ? {
                shown: activity?.kind === "side-chats",
                onToggle: () => toggleActivity("side-chats"),
              }
            : null
        }
        backgroundWork={
          canShowBackground
            ? {
                shown: activity?.kind === "background",
                onToggle: () => toggleActivity("background"),
              }
            : null
        }
        mergeBack={
          mergeBackTargetThreadId !== null && mergeBackRun !== null
            ? {
                targetTitle: mergeBackTargetThread?.title ?? null,
                onPress: () => void handleMergeBack(),
              }
            : null
        }
        onOpenConnections={
          routeNames?.includes("Connections") && !routeNames.includes("Home")
            ? () => void navigation.navigate("Connections")
            : null
        }
        onOpenPhoneAssistant={
          (routeNames as readonly string[] | undefined)?.includes("PhoneAssistant")
            ? () => navigation.dispatch(CommonActions.navigate("PhoneAssistant"))
            : null
        }
      />
    ) : null;
  const renderFilesInspector = () =>
    selectedThread !== null && selectedThreadCwd !== null ? (
      <InspectorSheetContext.Consumer>
        {(closeInspectorSheet) => (
          <ThreadFileNavigatorPane
            cwd={selectedThreadCwd}
            environmentId={selectedThread.environmentId}
            projectName={selectedThreadProject?.title ?? gt`Files`}
            selectedPath={null}
            onBack={filesFromActions ? handleOpenActionsInspector : undefined}
            onSelectFile={(path) =>
              closeInspectorSheet
                ? closeInspectorSheet(() => handleSelectInspectorFile(path))
                : handleSelectInspectorFile(path)
            }
          />
        )}
      </InspectorSheetContext.Consumer>
    ) : null;
  const renderPreviewInspector = () =>
    previewTarget ? (
      <ThreadInspectorPreviewWhileVisible
        target={previewTarget}
        onBack={previewTarget.fromAgents ? handleOpenAgentsInspector : undefined}
        renderThread={(screen) => <ThreadRouteScreen {...screen} />}
        onClose={toggleAuxiliaryPane}
        onOpen={(inspector) => {
          if (
            inspector.type === "thread" &&
            inspector.environmentId === environmentId &&
            inspector.threadId === threadId
          ) {
            toggleAuxiliaryPane();
            return;
          }
          navigation.setParams({
            inspector:
              previewTarget.fromAgents && inspector.fromAgents === undefined
                ? { ...inspector, fromAgents: true }
                : inspector,
          });
        }}
      />
    ) : null;
  const inspectorContent: InspectorContent | null =
    inspectorMode === null
      ? null
      : {
          active: inspectorMode,
          resetKeys: [routeThreadIdentity, selectedThreadCwd],
          panes: [
            ...(inspectorMode === "preview"
              ? [
                  {
                    key: "preview",
                    render: renderPreviewInspector,
                  },
                ]
              : []),
            { key: "files", render: renderFilesInspector, prewarm: true },
            { key: "git", render: renderGitInspector, prewarm: true },
            { key: "agents", render: renderAgentsInspector },
            { key: "beads", render: renderBeadsInspector },
            { key: "actions", render: renderActionsInspector },
            ...(props.renderInspector ? [{ key: "route", render: props.renderInspector }] : []),
          ],
        };

  const handleOpenConnectionEditor = () => {
    void navigation.navigate("Connections");
  };
  const confirmedStopTargetsRef = useRef(new Set<string>());
  const handleStopThread = useStableCallback((threadKey: string, confirmedRunId: RunId | null) => {
    if (
      !selectedThread ||
      scopedThreadKey(selectedThread.environmentId, selectedThread.id) !== threadKey ||
      !readEnvironmentScope(selectedThread.environmentId, AuthOrchestrationOperateScope) ||
      composer.interruptibleRunId === null ||
      (confirmedRunId !== null && confirmedRunId !== composer.interruptibleRunId)
    ) {
      return;
    }
    confirmedStopTargetsRef.current.add(
      JSON.stringify([
        selectedThread.environmentId,
        selectedThread.id,
        composer.interruptibleRunId,
      ]),
    );
    return interruptThreadTurn({
      environmentId: selectedThread.environmentId,
      input: {
        threadId: selectedThread.id,
        runId: composer.interruptibleRunId,
      },
    });
  });

  const handleResumeQueue = async () => {
    if (!selectedThread || missingWorkspace) return;
    const result = await resumeThread({
      thread: selectedThread,
      resumableRunId: composer.resumableRunId,
      queueHeld: composer.queueHeld,
      runtimeMode: composer.runtimeMode ?? selectedThread.runtimeMode,
      interactionMode: composer.interactionMode ?? selectedThread.interactionMode,
      modelSelection: composer.modelSelection,
      messageId: MessageId.make(uuidv4()),
      createdAt: new Date().toISOString(),
      setRuntimeMode: setThreadRuntimeMode,
      setInteractionMode: setThreadInteractionMode,
      startTurn: continueThreadRun,
      resumeQueue: resumeThreadQueue,
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        if (isBackgroundWorkRefusal(error)) {
          setActivity({ thread: routeThreadIdentity, kind: "background" });
        }
        Dialog.alert(gt`Could not resume thread`, errorDisplayMessage(error, m) ?? gt`Try again.`);
      }
      return;
    }
    armAgentAwarenessLiveActivityForLocalWork({
      environmentId: selectedThread.environmentId,
      threadTitle: selectedThread.title,
      projectTitle: selectedEnvironmentConnection?.environmentLabel ?? "T3 Code",
    });
  };

  const handleEditFailedCreation = async () => {
    const creation = selectedThreadCreation?.message;
    if (!creation?.creation || routeThreadIdentity === null) {
      return;
    }
    // Open recovery by draft id or the sheet creates an empty draft and strands restored content.
    try {
      await recoverFailedThreadDraft(creation);
    } catch (error) {
      Dialog.alert(gt`Could not restore draft`, errorDisplayMessage(error, m) ?? String(error));
      return;
    }
    forgetMobileHotThread({
      environmentId: creation.environmentId,
      threadId: creation.threadId,
    });
    clearPendingThreadCreationOutcome(routeThreadIdentity);
    navigation.dispatch(
      StackActions.replace("Thread", {
        draft: {
          draftId: restoredNewTaskDraftKey(creation.messageId),
          environmentId: String(creation.environmentId),
          projectId: String(creation.creation.projectId),
          ...(selectedThreadProject ? { title: selectedThreadProject.title } : {}),
        },
      }),
    );
  };
  const setupTurnStartedAt = composer.selectedThreadActivityRun?.startedAt ?? null;
  const { visible: worktreeSetup } = useWorktreeSetup({
    environmentId: selectedThread?.environmentId ?? null,
    threadId: selectedThread?.id ?? null,
    preparing:
      composer.selectedThreadActivityRun?.status === "preparing" ||
      selectedThread?.runtime?.status === "preparing" ||
      (selectedThreadCreation?.message.creation?.workspaceMode === "worktree" &&
        selectedThreadCreation.outcome == null),
    hasWorktree: selectedThread?.worktreePath != null,
    retryablePreparation,
    runs: selectedThreadDetail?.runs ?? [],
    userMessages: [
      ...(selectedThreadDetail?.messages ?? []).flatMap((message) =>
        message.role === "user"
          ? [{ id: message.id, createdAt: DateTime.formatIso(message.createdAt) }]
          : [],
      ),
      ...(selectedThreadCreation !== null &&
      !selectedThreadDetail?.messages.some(
        (message) => message.id === selectedThreadCreation.message.messageId,
      )
        ? [
            {
              id: selectedThreadCreation.message.messageId,
              createdAt: selectedThreadCreation.message.createdAt,
            },
          ]
        : []),
      ...composer.selectedThreadPendingAcknowledgedMessages.map((message) => ({
        id: message.messageId,
        createdAt: message.createdAt,
      })),
      ...composer.selectedThreadQueuedMessages.map((message) => ({
        id: message.messageId,
        createdAt: message.createdAt,
      })),
    ],
  });
  const awaitingBootstrapTurn =
    worktreeSetup !== null
      ? worktreeSetup.phase === "running" && !worktreeSetupAgentStarted(worktreeSetup)
      : composer.selectedThreadActivityRun?.status === "preparing";
  const cancelWorktreeSetup = useAtomCommand(vcsEnvironment.cancelWorktreeSetup);
  const handleCancelWorktreeSetup = () => {
    if (!selectedThread) return;
    return cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
  };
  const stopTarget =
    selectedThread && (awaitingBootstrapTurn || composer.interruptibleRunId !== null)
      ? JSON.stringify([
          selectedThread.environmentId,
          selectedThread.id,
          composer.interruptibleRunId ?? worktreeSetup?.startedAt,
        ])
      : null;
  const stopConfirmedRun = useStableCallback(async (target: string) => {
    if (!selectedThread || target !== stopTarget) return;
    confirmedStopTargetsRef.current.add(target);
    if (awaitingBootstrapTurn) {
      const result = await handleCancelWorktreeSetup();
      if (result?._tag !== "Success" || result.value.cancelled) return;
    }
    void handleStopThread(
      scopedThreadKey(selectedThread.environmentId, selectedThread.id),
      composer.interruptibleRunId,
    );
  });
  const handleRequestStopThread = () => {
    if (!selectedThread || stopTarget === null) return;
    if (confirmedStopTargetsRef.current.has(stopTarget)) {
      void stopConfirmedRun(stopTarget);
      return;
    }
    Dialog.confirm({
      title: gt`Stop agent?`,
      message: gt`Stop ${{ label: selectedThread.title }}?`,
      confirmText: gt({ context: "verb, confirm button" })`Stop`,
      destructive: true,
      onConfirm: () => void stopConfirmedRun(stopTarget),
    });
  };
  const startLocalThread = useAtomCommand(threadEnvironment.startTurn, "work locally");
  const localResendBusy = useRef(false);
  const setupMessage = selectedThreadDetail?.messages.find((message) => message.role === "user");
  const handleWorkLocally = async () => {
    if (!selectedThread || !selectedThreadProject || !setupMessage || localResendBusy.current)
      return;
    localResendBusy.current = true;
    const result = await cancelWorktreeSetup({
      environmentId: selectedThread.environmentId,
      input: { threadId: selectedThread.id },
    });
    if (result._tag !== "Success" || !result.value.cancelled) {
      localResendBusy.current = false;
      return;
    }
    // V2 accepts launch before setup; cancellation cannot reject that delivery, so reuse server-owned prompt and uploads.
    const metadata = makeTurnCommandMetadata();
    const launched = await startLocalThread({
      environmentId: selectedThread.environmentId,
      input: buildProjectThreadStartTurnInput(
        {
          ...metadata,
          projectId: selectedThread.projectId,
          projectCwd: selectedThreadProject.workspaceRoot,
          text: setupMessage.text,
          titleText: selectedThread.title,
          ...(setupMessage.context ? { context: setupMessage.context } : {}),
          uploadedAttachments: setupMessage.attachments,
          modelSelection: selectedThread.modelSelection,
          runtimeMode: selectedThread.runtimeMode,
          interactionMode: selectedThread.interactionMode,
          workspaceMode: "local",
          branch: null,
          worktreePath: null,
          startFromOrigin: false,
        },
        m,
      ),
    });
    localResendBusy.current = false;
    if (launched._tag !== "Success") return;
    armAgentAwarenessLiveActivityForLocalWork({
      environmentId: selectedThread.environmentId,
      threadTitle: selectedThread.title,
      projectTitle: selectedEnvironmentConnection?.environmentLabel ?? "T3 Code",
    });
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: String(selectedThread.environmentId),
        threadId: metadata.threadId,
      }),
    );
  };
  const creationState = ((): ThreadDetailScreenProps["creationState"] => {
    if (selectedThreadCreation === null) {
      return awaitingBootstrapTurn
        ? { kind: "preparing", preparingWorktree: true, serverOwned: true }
        : null;
    }
    // The creation is held until its detail loads, so a failed load would read as preparing forever.
    if (
      selectedThreadCreation.outcome?.kind === "delivered" &&
      selectedThreadDetail === null &&
      props.detailError !== null
    ) {
      return null;
    }
    if (selectedThreadCreation.outcome?.kind === "failed") {
      return {
        kind: "failed",
        reason: selectedThreadCreation.outcome.reason,
        onEditTask: handleEditFailedCreation,
      };
    }
    return {
      kind: "preparing",
      preparingWorktree: selectedThreadCreation.message.creation?.workspaceMode === "worktree",
      serverOwned: false,
    };
  })();
  // Queued creation displays its prompt before server creation; temporary not-found is expected.
  const contentPresentation =
    creationState !== null
      ? THREAD_CONTENT_READY
      : projectThreadContentPresentation({
          hasDetail: selectedThreadDetail !== null,
          cacheRead: detailCacheRead,
          detailError: props.detailError === null ? null : threadErrorText(props.detailError, m),
          detailDeleted: props.detailStatus === "deleted",
          warmRefresh: detailWarmRefresh,
          connectionState: routeConnectionState,
          resolve: m,
        });
  const connectionRetrying =
    routeConnectionState === "connecting" || routeConnectionState === "reconnecting";
  // Connection failures survive retries and app suspension.
  const retryConnectionError = useDelayedStatus(
    `${environmentId}:${connectionRetrying && routeConnectionError !== null}`,
    connectionRetrying ? routeConnectionError : null,
    RECONNECT_ERROR_DELAY_MS,
  );
  const connectionStatusLabel = connectionRetryLabel(
    {
      connectionError: retryConnectionError,
      connectionState: routeConnectionState,
      connectionAwaitingApproval: routeEnvironmentRuntime?.connectionAwaitingApproval === true,
    },
    m,
  );
  const syncError = props.detailError !== null;
  const threadSyncLabel =
    creationState === null &&
    connectionStatusLabel === null &&
    (contentPresentation.kind !== "ready" || syncError)
      ? threadSyncStatusLabel(
          props.detailStatus,
          contentPresentation.kind,
          syncError,
          m,
          detailWarmRefresh,
        )
      : null;
  // Transient states go in the header subtitle so the composer's status slot doesn't jump.
  const statusKey =
    selectedThread === null ? "" : scopedThreadKey(selectedThread.environmentId, selectedThread.id);
  const delayedConnectionLabel = useDelayedStatus(statusKey, connectionStatusLabel);
  const delayedSyncLabel = useDelayedStatus(statusKey, threadSyncLabel);
  const threadStatusLabel =
    delayedConnectionLabel ?? delayedSyncLabel ?? linkedThreadActivityLabel(selectedThread, m);
  const sideChats = useSideChats(selectedThreadDetailRef);
  const pendingSideChats = sideChats.filter(resolveThreadRequest);
  const tasks = selectedThread?.pendingBackgroundTasks ?? [];
  const canShowActivity =
    contentPresentation.kind === "ready" && !threadHandoffClosesComposer(selectedThread?.handoff);
  // Work waiting on the user always shows its own line; the toggle is for the rest.
  const canShowBackground = canShowActivity && tasks.some((task) => task.needsUserAction !== true);
  const canShowSideChats = !inbox && canShowActivity && sideChats.length > pendingSideChats.length;
  const [activity, setActivity] = useState<{
    thread: string | null;
    kind: "side-chats" | "background";
  } | null>(null);
  if (
    activity &&
    (activity.thread !== routeThreadIdentity ||
      (activity.kind === "side-chats" ? !canShowSideChats : !canShowBackground))
  ) {
    setActivity(null);
  }
  // A refused message says to press Stop, which only the background line has.
  const composerError = useAtomValue(threadComposerErrorsAtom)[routeThreadIdentity ?? ""];
  const refusal = !canShowBackground
    ? null
    : composerError?.blockedByBackgroundWork
      ? composerError.messageId
      : backgroundWorkRefusedRunId(selectedThread);
  const [seenRefusal, setSeenRefusal] = useState<string | null>(null);
  if (refusal !== seenRefusal) {
    setSeenRefusal(refusal);
    if (refusal !== null) setActivity({ thread: routeThreadIdentity, kind: "background" });
  }
  const hideActivity = () => setActivity(null);
  const toggleActivity = (kind: "side-chats" | "background") =>
    setActivity((current) =>
      current?.kind === kind ? null : { thread: routeThreadIdentity, kind },
    );
  const activityItems: AppBarMenuItem[] = [];
  if (canShowSideChats) {
    activityItems.push({
      id: "thread-side-chats",
      title: m(msg("Side chats")),
      icon: "bubble.left.and.bubble.right",
      selected: activity?.kind === "side-chats",
      onPress: () => toggleActivity("side-chats"),
    });
  }
  if (canShowBackground) {
    activityItems.push({
      id: "thread-background-work",
      title: gt`Background work`,
      icon: "terminal",
      selected: activity?.kind === "background",
      onPress: () => toggleActivity("background"),
    });
  }
  const threadActions = useThreadListActions();
  const rowPermissions = useAtomValue(threadRowPermissionsAtom);
  const openSideChat = useOpenLinkedThread();
  const confirmActivity = useLiveConfirmation(activity);
  useLiveScreenActions(
    selectedThread?.environmentId,
    selectedThread?.id,
    canShowActivity && canOperateThread && !studioOpen,
    () => {
      const actions: LiveScreenAction[] = [];
      /* oxlint-disable t3code/no-untranslated-copy -- live screen action descriptors and receipts */
      if (selectedThread && selectedThreadListed && !selectedThreadCreation) {
        const thread = selectedThread;
        const ref = { environmentId: thread.environmentId, threadId: thread.id };
        actions.push(
          {
            id: "request_delete_thread",
            description:
              "Ask the user to confirm permanent deletion of the entire current thread. Never use for an individual message.",
            value: "exact current thread ID: " + thread.id,
            run: (target) => {
              if (target !== thread.id)
                throw new Error("Choose the current thread by its exact ID.");
              threadActions.confirmDeleteThread(thread);
              return "Deletion requested. Only the user can confirm. Do not report deletion.";
            },
          },
          {
            id: "copy_thread",
            description: "Copy a reference to the current thread to the clipboard",
            run: async () => {
              if (
                !(await copyThreadReference(threadChipCopyTarget(ref, thread.title, undefined, m)))
              )
                throw new Error("Could not copy thread.");
              return "Copied thread reference.";
            },
          },
          {
            id: "copy_thread_id",
            description: "Copy the current thread ID to the clipboard",
            run: async () => {
              if (!(await tryCopyTextWithHaptic(thread.id, { target: "thread-id" })))
                throw new Error("Could not copy ID.");
              return "Copied thread ID.";
            },
          },
        );
        if (!lite) {
          actions.push({
            id: "open_rename_thread",
            description: "Open the rename dialog for the current thread",
            run: () => {
              threadActions.renameThread(thread);
              return "Requested rename dialog. The user enters the title.";
            },
          });
          if (rowPermissions.get(thread.environmentId)?.canShareWithGuest)
            actions.push({
              id: "open_guest_sharing",
              description: "Open guest sharing options for this thread. The user grants access.",
              run: () => {
                navigation.navigate("ThreadGuestShare", ref);
                return "Requested guest sharing settings. No access granted.";
              },
            });
        }
      }
      for (const item of activityItems) {
        if (!("onPress" in item) || item.disabled || item.destructive) continue;
        const side = item.id === "thread-side-chats";
        if (!side && item.id !== "thread-background-work") continue;
        if (lite && (!side || selectedThread?.lineage.sideChat)) continue;
        const kind = side ? "side-chats" : "background";
        const shown = activity?.kind === kind;
        actions.push({
          id: (shown ? "hide_" : "show_") + (side ? "side_chats" : "background_work"),
          description:
            (shown ? "Hide " : "Show ") +
            (side ? "side chats" : "background tasks") +
            " in this thread",
          run: async () => {
            const confirmed = confirmActivity((next) =>
              shown ? next === null : next?.thread === routeThreadIdentity && next.kind === kind,
            );
            item.onPress();
            await confirmed;
            return shown ? "Panel closed." : "Panel opened.";
          },
        });
      }
      const visible =
        canShowSideChats && activity?.kind === "side-chats" ? sideChats : pendingSideChats;
      if (visible.length) {
        actions.push(
          {
            id: "list_side_chats",
            description: "List the side chats shown in this thread",
            run: () => JSON.stringify(visible.slice(0, 40).map((chat) => chat.title.slice(0, 120))),
          },
          {
            id: "open_side_chat",
            description: "Open one of the listed side chats",
            value: "unique side chat title or part of it",
            run: (value) => {
              const chat = matchLiveThread(visible, value ?? "");
              if (!chat || chat === "many")
                throw new Error("Choose one visible side chat by its unique title.");
              hideActivity();
              openSideChat({ environmentId: chat.environmentId, threadId: chat.id });
              return "Requested side chat navigation.";
            },
          },
        );
      }
      if (lite && selectedThread?.lineage.sideChat && navigation.canGoBack())
        actions.push({
          id: "back_to_assistant",
          description: "Return from this side chat to the assistant",
          run: () => {
            navigation.goBack();
          },
        });
      /* oxlint-enable t3code/no-untranslated-copy */
      return actions;
    },
  );
  const activityMenu: AppBarMenu | null = activityItems.length
    ? { title: gt`More actions`, icon: "ellipsis", items: activityItems }
    : null;
  const inspectorHeader = props.inspectorPresentation ? (
    <ThreadInspectorHeader
      title={selectedThread?.title ?? gt`Thread`}
      subtitle={threadStatusLabel ?? undefined}
      activityMenu={activityMenu}
      {...props.inspectorPresentation}
    />
  ) : null;
  if (!environmentId || !threadId || !selectedThread) {
    return (
      <>
        {inspectorHeader}
        <OpeningThreadLoadingScreen />
      </>
    );
  }

  const personalLite =
    lite &&
    selectedThread.environmentId === assistantInbox.environmentId &&
    selectedThread.projectId === assistantInbox.projectId;
  const previousLite = personalLite && selectedThread.id === previousLiteThreadId;
  const serverConfig = routeEnvironmentRuntime?.serverConfig ?? null;
  const live = liveTools(selectedThread, selectedThreadCreation !== null, !!missingWorkspace);
  return (
    <>
      {inspectorHeader}
      {!props.inspectorPresentation && inspectorContent ? (
        <Inspector
          // A route's own inspector (files) opens once per thread; going back keeps the user's choice.
          revealKey={
            props.renderInspector !== undefined && selectedThreadCwd !== null
              ? (routeThreadIdentity ?? undefined)
              : undefined
          }
          content={inspectorContent}
        />
      ) : null}
      <GitActionProgressOverlay
        progress={gitActionProgress}
        onDismiss={() => dismissGitActionResult(gitActionThreadRef)}
        onOpenPullRequest={openPullRequest}
      />
      <ThreadScreenBinding
        studioPlace={route.params?.studio}
        studioControls={studioOpen ? studioControls : null}
        publishStudio={publishStudio}
        onCloseStudio={studioOpen ? closeStudio : undefined}
        header={
          props.inspectorPresentation ? null : lite ? (
            <AppBar
              title={
                selectedThread.lineage.sideChat || previousLite
                  ? selectedThread.title
                  : gt`T3 Assistant`
              }
              onBack={
                previousLite && navigation.canGoBack() ? () => navigation.goBack() : undefined
              }
              subtitle={delayedConnectionLabel}
              trailing={
                selectedThread.lineage.sideChat ? (
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-[48px] justify-center px-2 active:opacity-70"
                    onPress={() => navigation.goBack()}
                  >
                    <Text className="font-t3-medium text-sm text-foreground">{gt`T3 Assistant`}</Text>
                  </Pressable>
                ) : inbox && assistantControl ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: assistantControl.expanded }}
                    className="min-h-[48px] justify-center px-3 active:opacity-70"
                    onPress={assistantControl.toggle}
                  >
                    <Text className="font-t3-medium text-sm text-foreground">
                      {assistantControl.expanded ? gt`Collapse all` : gt`Expand all`}
                    </Text>
                  </Pressable>
                ) : canShowSideChats ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: activity?.kind === "side-chats" }}
                    className="min-h-[48px] justify-center px-2 active:opacity-70"
                    onPress={() => toggleActivity("side-chats")}
                  >
                    <Text className="font-t3-medium text-sm text-foreground">
                      {gt`Side chats`} ({sideChats.length})
                    </Text>
                  </Pressable>
                ) : undefined
              }
            />
          ) : (
            <ThreadRouteHeader
              studio={
                studioOpen && studioControls
                  ? { controls: studioControls, close: closeStudio }
                  : undefined
              }
              onOpenStudio={canShowStudio && !studioOpen ? () => setStudio(true) : undefined}
              showStudioToggle={Boolean(showStudioToggleInHeader)}
              {...(selectedThreadListed ? { thread: selectedThread } : {})}
              title={selectedThread.title}
              project={selectedThreadProject}
              statusLabel={threadStatusLabel}
              environmentLabel={selectedEnvironmentConnection?.environmentLabel ?? null}
              originLabel={headerOriginLabel}
              environmentId={selectedThread.environmentId}
              threadId={selectedThread.id}
              projectId={selectedThread.projectId}
              inspectorMode={inspectorMode}
              onOpenThreadPage={handleOpenThreadPage}
              onOpenBeadsInspector={handleOpenBeadsInspector}
              onOpenActionsInspector={handleOpenActionsInspector}
              onReturnToThread={props.onReturnToThread}
            />
          )
        }
        canOperateThread={canOperateThread}
        selectedThread={selectedThreadWithDraftSettings ?? selectedThread}
        selectedThreadDetailRef={selectedThreadDetailRef}
        floatingCall={
          lite &&
          !(previousLite && navigation.canGoBack()) &&
          canOperateThread &&
          !missingWorkspace &&
          selectedThreadCreation === null ? (
            <LiteAssistantCall thread={selectedThread} options={live} />
          ) : !lite &&
            !props.inspectorPresentation &&
            selectedThreadProject !== null &&
            selectedThreadCreation === null ? (
            <AssistantButton
              size={48}
              hideWhenKeyboardVisible
              sourceThread={{
                environmentId: selectedThread.environmentId,
                projectId: selectedThreadProject.id,
                projectTitle: selectedThreadProject.title,
                threadId: selectedThread.id,
                threadTitle: selectedThread.title,
              }}
              style={{ position: "relative" }}
            />
          ) : null
        }
        sideChats={
          canShowSideChats && activity?.kind === "side-chats" ? sideChats : pendingSideChats
        }
        onCloseSideChats={
          canShowSideChats && activity?.kind === "side-chats" ? hideActivity : undefined
        }
        onCloseBackground={activity?.kind === "background" ? hideActivity : undefined}
        onOpenAgentsInspector={props.inspectorPresentation ? undefined : handleOpenAgentsInspector}
        contentPresentation={contentPresentation}
        screenTone={connectionTone(
          routeConnectionState,
          routeEnvironmentRuntime?.connectionAwaitingApproval === true,
          m,
        )}
        connectionError={routeConnectionError}
        environmentLabel={selectedEnvironmentConnection?.environmentLabel ?? null}
        feedbackSubmissions={composer.feedbackSubmissions}
        onDismissFeedback={composer.dismissFeedback}
        pendingCreationMessage={selectedThreadCreation?.message ?? null}
        pendingHandoff={composer.pendingHandoff}
        activityRun={composer.selectedThreadActivityRun}
        activeWorkStartedAt={
          creationState?.kind === "preparing" ||
          (worktreeSetup !== null && setupTurnStartedAt === null)
            ? null
            : composer.activeWorkStartedAt
        }
        isCompacting={composer.isCompacting}
        compactBeforeSend={composer.compactBeforeSend}
        runlessWorkActive={composer.runlessWorkActive}
        extensionStatuses={composer.extensionStatuses}
        providerSubagentStatus={composer.providerSubagentStatus}
        creationState={creationState}
        worktreeSetup={
          worktreeSetup
            ? {
                environmentId: selectedThread.environmentId,
                snapshot: worktreeSetup,
                turnStarted: setupTurnStartedAt !== null,
                onCancel: () => void handleCancelWorktreeSetup(),
                onWorkLocally: setupMessage && selectedThreadProject ? handleWorkLocally : null,
              }
            : null
        }
        activePendingApproval={requests.activePendingApproval}
        activePendingApprovals={requests.activePendingApprovals}
        respondingApprovalId={requests.respondingApprovalId}
        activePendingUserInput={requests.activePendingUserInput}
        activePendingUserInputDrafts={requests.activePendingUserInputDrafts}
        activePendingUserInputAnswers={requests.activePendingUserInputAnswers}
        respondingUserInputId={requests.respondingUserInputId}
        connectionStateLabel={routeConnectionState}
        historyControls={historyControls}
        activeThreadBusy={composer.activeThreadBusy}
        canStopThread={stopTarget !== null}
        queuedRunEdit={composer.queuedRunEdit}
        composerDraftKey={composer.composerDraftKey}
        followUpBehavior={composer.followUpBehavior}
        canSteerActiveTurn={composer.canSteerActiveTurn}
        isSavingQueuedEdit={composer.isSavingQueuedEdit}
        onCancelQueuedRunEdit={composer.cancelQueuedRunEdit}
        onRemoveQueuedEditAttachment={composer.onRemoveQueuedEditAttachment}
        environmentId={selectedThread.environmentId}
        projectWorkspaceRoot={selectedThreadProject?.workspaceRoot ?? null}
        threadCwd={selectedThreadCwd}
        selectedThreadQueueCount={composer.selectedThreadQueueCount}
        promptSuggestion={composer.promptSuggestion}
        queuedMessages={
          selectedThreadCreation && selectedThreadCreation.outcome?.kind !== "delivered"
            ? [selectedThreadCreation.message, ...composer.selectedThreadQueuedMessages]
            : composer.selectedThreadQueuedMessages
        }
        dispatchingMessageId={composer.dispatchingQueuedMessageId}
        layoutVariant={layout.variant}
        usesAutomaticContentInsets={usesNativeHeaderGlass}
        onOpenConnectionEditor={handleOpenConnectionEditor}
        onChangeDraftMessage={composer.onChangeDraftMessage}
        onPickDraftMedia={composer.onPickDraftMedia}
        onPickDraftFiles={composer.onPickDraftFiles}
        onNativePasteImages={composer.onNativePasteImages}
        onAttachPreviewFile={composer.onAttachPreviewFile}
        onNativePasteText={composer.onNativePasteText}
        onRemoveDraftImage={composer.onRemoveDraftImage}
        serverConfig={serverConfig}
        onStopThread={handleRequestStopThread}
        missingWorkspace={missingWorkspace}
        onResumeQueue={composer.canResume && missingWorkspace === null ? handleResumeQueue : null}
        onSendMessage={composer.onSendMessage}
        offersSideChat={composer.sideChatUnavailableReason === null}
        liveThreadFeed={live.threadFeed}
        onLiveQueue={live.queue}
        onLiveUi={live.uiActions}
        onLiveStop={live.onStopThread}
        onLiveMessage={live.onSendMessage}
        onSendCommand={composer.onSendCommand}
        onReconnectEnvironment={handleReconnectEnvironment}
        canSwitchThreadProvider={composer.canSwitchThreadProvider}
        onRespondToApproval={requests.onRespondToApproval}
        onSelectUserInputOption={requests.onSelectUserInputOption}
        onChangeUserInputCustomAnswer={requests.onChangeUserInputCustomAnswer}
        onSubmitUserInput={requests.onSubmitUserInput}
        onDismissUserInput={requests.onDismissUserInput}
      />
    </>
  );
}

export function FullscreenThreadRouteScreen(
  props: StaticScreenProps<{
    readonly environmentId: string;
    readonly threadId: string;
  }>,
) {
  const navigation = useNavigation();
  return (
    <InspectorContentScope>
      <ThreadRouteScreen
        route={props.route}
        inspectorPresentation={{ onClose: () => navigation.goBack() }}
      />
    </InspectorContentScope>
  );
}

/** Reads the pane state itself, so a sidebar toggle doesn't re-render the whole thread screen. */
function ThreadInspectorPreviewWhileVisible(props: Parameters<typeof ThreadInspectorPreview>[0]) {
  const { panes } = useWorkspacePaneState();
  return panes.auxiliaryPaneVisible ? <ThreadInspectorPreview {...props} /> : null;
}

/** Keeps the Beads pane's query idle while it is detached or hidden. */
function ThreadBeadsInspectorWhileVisible(props: {
  readonly active: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
}) {
  const { panes } = useWorkspacePaneState();
  const closeInspectorSheet = use(InspectorSheetContext);
  if (!props.active || (!panes.auxiliaryPaneVisible && closeInspectorSheet === null)) return null;
  return (
    <ThreadBeadsPane
      environmentId={props.environmentId}
      projectId={props.projectId}
      threadId={props.threadId}
    />
  );
}

/** Keeps the actions pane's git, terminal and editor subscriptions idle while it is detached or hidden. */
function ThreadActionsInspectorWhileVisible({
  active,
  ...pane
}: ComponentProps<typeof ThreadActionsPane> & { readonly active: boolean }) {
  const { panes } = useWorkspacePaneState();
  const closeInspectorSheet = use(InspectorSheetContext);
  if (!active || (!panes.auxiliaryPaneVisible && closeInspectorSheet === null)) return null;
  return <ThreadActionsPane {...pane} />;
}

/** Avoids keeping overview derivations and live timers active while the Agents pane is detached or hidden. */
function ThreadAgentsInspectorWhileVisible(props: {
  readonly active: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { panes } = useWorkspacePaneState();
  const closeInspectorSheet = use(InspectorSheetContext);
  if (!props.active || (!panes.auxiliaryPaneVisible && closeInspectorSheet === null)) return null;
  return (
    <ThreadAgentsSheet
      presentation="inspector"
      route={{ params: { environmentId: props.environmentId, threadId: props.threadId } }}
    />
  );
}
