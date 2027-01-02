import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import type { AssistantFoldControl } from "./assistantFolds";
import { isLiteInbox } from "../connection/lite";
import { LiteAssistantContext } from "../connection/LiteAssistantContext";
import { useContext } from "react";
import { leadingBoundary } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { Button } from "../../components/ui/Button";
import type { VoicePopupAnchor } from "../voice-input/VoiceButtonPopup";
import { MagicComposerQuickConfig } from "./MagicComposerQuickConfig";
import { MagicRouteCard } from "./MagicRouteCard";
import * as Dialog from "../../components/ui/Dialog";
import type { ComposerTextPaste } from "../../native/T3ComposerEditor.types";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { isSkillReloadCommand } from "@t3tools/client-runtime/providerSkills";
import {
  MAGIC_ROUTE_UNDO_MS,
  magicComposerFinalSendContextKey,
  magicComposerReason,
  magicComposerSettingsFor,
  magicRewriteNote,
} from "@t3tools/client-runtime/state/magic-composer";
import { isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";
import { serverEnvironment } from "../../state/server";
import {
  createMagicComposerSession,
  magicComposerSessionDisplay,
  magicComposerEnvironment,
  type MagicComposerDeliveryOutcome,
  type MagicComposerSessionIdentity,
  type MagicComposerSessionInput,
} from "../../state/magicComposer";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import {
  type MagicComposerCandidateInput,
  type MagicComposerDeliverInput,
  type MagicComposerPrepareNewInput,
  DEFAULT_MAGIC_COMPOSER_SETTINGS,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UsageLimitsReport } from "@t3tools/contracts/providerUsageLimits";
import type { ServerConfig as T3ServerConfig } from "@t3tools/contracts/server";
import { magicComposerRemainingDraft } from "@t3tools/client-runtime/state/magic-composer-session";
import { useAtomCommand } from "../../state/use-atom-command";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { clampFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";
import { pastedTextDisposition, replaceTextSelection } from "@t3tools/client-runtime/text-paste";
import {
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  isUsageLimitsCommand,
} from "@t3tools/shared/usageLimits";
import { isForkComposerCommand } from "@t3tools/shared/composerTrigger";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import type { ComponentProps, ReactNode } from "react";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { Keyboard, Platform, Pressable, ScrollView, View } from "react-native";
import { composerImageGallery } from "../../lib/composerImageGallery";
import { filePreviewGallery } from "../../lib/filePreviewGallery";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
  composerAttachmentUploadsAtom,
} from "../../state/composer-attachment-uploads";
import Animated, {
  type AnimatedRef,
  FadeIn,
  FadeOut,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
} from "react-native-reanimated";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  type ComposerDraftInsertion,
  captureComposerDraftInsertion,
  insertComposerDraftText,
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  setComposerDraftText,
  setComposerDraftTextWithPictures,
  composerContextImportsAtom,
  getComposerDraftAfterSelection,
  useComposerDraft,
  useComposerDraftResetGeneration,
  waitForComposerContextImport,
} from "../../state/use-composer-drafts";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  getQueuedRunEdit,
  keptQueuedEditAttachments,
  type QueuedRunEdit,
} from "../../state/queued-run-edit";
import type { ComposerDocumentAttachment } from "../../lib/composerContext";
import { useProject, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useMentionableEnvironments } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentScopeDenied } from "../../state/session";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { openThreadAction } from "./thread-inspector-navigation";
import { ComposerAttachmentButton } from "./ComposerAttachmentButton";
import { ComposerAddSecretSheet } from "./ComposerAddSecretSheet";
import { ComposerPromptsSheet } from "./ComposerPromptsSheet";
import { useSecurePastedKeys } from "./useSecurePastedKeys";
import { savedPromptInsertion, supportsSavedPrompts } from "@t3tools/client-runtime/saved-prompts";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import {
  ComposerAttachmentStrip,
  ComposerAttachmentThumbnail,
} from "../../components/ComposerAttachmentStrip";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { ComposerEditor, type ComposerEditorHandle } from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  COMPOSER_TRANSITION_DURATION_MS,
  ComposerSurface,
  INLINE_EDITOR_MIN_WIDTH,
  useComposerChrome,
  useCompactComposerEditor,
} from "../../components/ComposerSurface";
import { COMPOSER_PADDING_TOP, CompactComposerBar } from "./CompactComposerBar";
import { useReadingHistory } from "../layout/ScrollLinkedChrome";
import { fileRoutePathSegments } from "../files/filePath";
import { ComposerActionButton, ComposerInlineControl } from "../../components/ComposerToolbar";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { ComposerModelControl } from "../../components/ComposerModelControl";
import {
  composerStripAttachments,
  type DraftComposerFileAttachment,
  type ComposerMediaSource,
} from "../../lib/composerImages";
import { composerAttachmentUploadKey } from "../../lib/composerAttachmentUploadQueue";
import {
  buildModelOptions,
  findSelectedModel,
  isModelSelectionUnavailable,
  serverConfigForCwd,
  withoutCloudModelOptions,
} from "../../lib/modelOptions";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { Menu } from "../../components/ui/Menu";
import {
  composerRunsDraftLocally,
  assistantTopicAssessment,
  assistantTopicSuggested,
  defaultToSideChat,
  type ComposerSendIntent,
  FORK_UNAVAILABLE,
  type ActiveTurnComposerAction,
  type ForkLatest,
} from "@t3tools/client-runtime/state/composer-dispatch";
import type { FollowUpBehavior } from "../../lib/followUpBehavior";
import {
  resolveComposerSendPresentation,
  type ComposerSendPresentation,
} from "./composerSendPresentation";
import { useSubmitAfterNativeImages } from "./useSubmitAfterNativeImages";
import { ComposerCommandPopover } from "./ComposerCommandPopover";
import { ComposerPopoverAnchor } from "./ComposerPopoverAnchor";
import { ComposerQueuedEditAttachments } from "./ComposerQueuedEdit";
import { watchShownPage } from "./threadForkNavigation";
import { useComposerCommandMenu } from "./use-composer-command-menu";
import type { ComposerEnvironmentCandidate } from "@t3tools/client-runtime/composerThreadItems";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { KeptRecordingNotice } from "../voice-input/KeptRecordingNotice";
import { ComposerCorrectionBar } from "../voice-input/ComposerCorrectionBar";
import {
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
} from "../voice-input/ComposerDictationControl";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { rawAudioChoiceAtom } from "../voice-input/VoiceInputProvider";
import {
  GeminiLiveCallPanel,
  GeminiLiveComposerControl,
  useGeminiLiveCall,
} from "../voice-input/GeminiLiveComposerControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { useLiveItemControls } from "../voice-input/useLiveItemControls";
import { draftPictures } from "../voice-input/draftPictures";
import { attachVoiceRecording } from "../voice-input/rawAudio";
import { mobileTranscripts } from "../voice-input/recordingTranscripts";
import { recordingEditorText } from "@t3tools/client-runtime/voice-input";
import { hasEnvironmentVoiceCapture } from "../voice-input/voiceDestination";
import { isAppActive } from "../../lib/appState";
import { phoneSteps } from "../voice-input/phoneSteps";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import type { ExistingThreadSettingsRouteParams } from "./ThreadSettingsSheet";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { perfProbe } from "../development/perf-probe-hooks";
import {
  useThreadSettingsSheetPresentation,
  type NavigationWithFinishTransitioning,
} from "./use-thread-settings-sheet-presentation";

export const COMPOSER_COLLAPSED_CHROME = 60;
export const THREAD_COMPOSER_BOTTOM_GUTTER = COMPOSER_BOTTOM_GUTTER;
const COMPOSER_FADE_HEIGHT = 24;
/** The Magic Composer card in the composer shows its progress or asks for an answer. */
const MAGIC_IN_PROGRESS: ReadonlySet<string> = new Set([
  "assessing",
  "holding",
  "review",
  "sending",
  "retry",
  "not-sent",
  "unknown",
]);

const NO_MACHINES: ReadonlyArray<ComposerEnvironmentCandidate> = [];

export interface ThreadComposerProps {
  readonly isDraft?: boolean;
  readonly magicComposerChoices?: {
    readonly project: boolean;
    readonly environment: boolean;
    readonly model: boolean;
    readonly effort: boolean;
    readonly effortValue?: string;
    readonly workspace: boolean;
    readonly wandOverride?: boolean;
  };
  readonly onMagicWandOverrideChange?: (enabled: boolean) => void;
  readonly canOperateThread: boolean;
  readonly placeholder: string;
  /** The provider's predicted next prompt; a space typed into the empty composer inserts it. */
  readonly promptSuggestion?: string | null;
  readonly contentMaxWidth?: number;
  readonly draftControls?: ReactNode;
  readonly assistantCall?: ReactNode;
  readonly assistantWork?:
    | {
        readonly startedAt: string | null;
        readonly control: AssistantFoldControl | null;
        readonly onOpenAgents: (() => void) | undefined;
      }
    | undefined;
  readonly commandMenuStyle?: ComponentProps<typeof Animated.View>["style"];
  readonly bottomInset?: number;
  /** The editor row, and its height on the UI thread, which leads the row's layout while it animates. */
  readonly rowRef?: AnimatedRef<Animated.View>;
  readonly rowHeight?: SharedValue<number | null>;
  /** Pixels the compact bar leaves free above it. The screen sinks the composer by them. */
  readonly drop?: SharedValue<number>;
  /** Keeps the whole composer on a screen without a conversation to read. */
  readonly staysFull?: boolean;
  readonly connectionState: RemoteClientConnectionState;
  readonly environmentLabel: string | null;
  readonly selectedThread: EnvironmentThreadShell;
  readonly reportedModelSelection?: ModelSelection | null;
  readonly hasCompactableConversation: boolean;
  /** Set while the next send compacts the thread first. */
  readonly compactBeforeSend?: {
    readonly tokens: number;
    readonly keepFullHistory: boolean;
    readonly toggleKeepFullHistory: () => void;
  } | null;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  readonly onFreshSession?: () => void;
  readonly onForkLatest?: ForkLatest | undefined;
  readonly offersSideChat?: boolean;
  readonly serverConfig: T3ServerConfig | null;
  readonly queueCount: number;
  readonly activeThreadBusy: boolean;
  /** Sending declines a pending approval and redirects the agent, so `/side` is plain text. */
  readonly redirectsApproval: boolean;
  readonly canStopThread: boolean;
  readonly environmentId: EnvironmentId;
  readonly projectCwd: string | null;
  readonly sendBlockedReason?: string | null;
  readonly interactionLocked?: boolean;
  readonly draftKey?: string;
  readonly queuedEdit?: {
    readonly edit: QueuedRunEdit;
    readonly saving: boolean;
    readonly onRemoveExistingAttachment: (attachmentId: string) => void;
  } | null;
  readonly followUpBehavior: FollowUpBehavior;
  readonly canSteerActiveTurn: boolean;
  readonly hidden: boolean;
  readonly editorRef?: RefObject<ComposerEditorHandle | null>;
  readLiveThread?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["readVisibleThread"];
  readonly onLiveMessage?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["onSendMessage"];
  readonly onLiveStop?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["onStopThread"];
  readonly onLiveQueue?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["queue"];
  readonly onLiveUi?: import("@t3tools/client-runtime/voice-input").LiveCallOptions["uiActions"];
  readonly liveThreadFeed?:
    | import("@t3tools/client-runtime/voice-input").LiveThreadFeed
    | undefined;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickDraftFiles: () => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<boolean>;
  readonly onNativePasteText: (paste: ComposerTextPaste) => Promise<boolean>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  /** Present while the thread's queue is held. */
  readonly onResumeQueue: (() => Promise<void>) | null;
  /** `stillSendable` reports whether the draft is unchanged after any wait before sending. */
  readonly onSendMessage: (
    followUp?: ComposerSendIntent,
    stillSendable?: () => boolean,
  ) => Promise<MessageId | "side-chat" | null>;
  readonly onShowUsageLimits: (report: UsageLimitsReport | null) => void;
  readonly canSwitchProvider: boolean;
  readonly onHeightChange?: (height: number) => void;
  readonly onEditorFocusChange?: (focused: boolean) => void;
  readonly onOpenThread?:
    | ((thread: { readonly environmentId: string; readonly threadId: string }) => void)
    | undefined;
}

const COMPOSER_ATTACHMENT_ENTERING =
  Platform.OS === "android"
    ? FadeIn.duration(160)
    : FadeIn.delay(COMPOSER_TRANSITION_DURATION_MS).duration(160).reduceMotion(ReduceMotion.System);

const FOLLOW_UP_ACTION_LABEL = {
  queue: msg({ context: "verb, send after the current turn" })`Queue`,
  steer: msg("Steer now"),
  restart: msg("Restart turn"),
} as const;

const FOLLOW_UP_ACTION_SUBTITLE = {
  queue: msg("Run after the current turn"),
  steer: msg("Interrupt what the agent is doing"),
  restart: msg("Start the turn over with this message"),
} as const;

function SendActionButton(props: {
  readonly size?: "regular" | "large";
  readonly accessibilityLabel: string;
  readonly presentation: ComposerSendPresentation;
  readonly disabled: boolean;
  readonly onSend: (followUp?: ActiveTurnComposerAction) => void;
}) {
  const { presentation } = props;
  const gt = useGT();
  const m = useMessages();
  const button = (
    <ComposerActionButton
      accessibilityLabel={props.accessibilityLabel}
      size={props.size}
      icon={presentation.icon}
      variant="primary"
      disabled={props.disabled}
      onPress={() => props.onSend()}
    />
  );
  if (!presentation.offersFollowUpChoice || presentation.action === null || props.disabled) {
    return button;
  }
  const actions = [presentation.action, presentation.alternate].filter(
    (action): action is ActiveTurnComposerAction => action !== null,
  );
  return (
    <Menu
      accessibilityLabel={gt`Choose how to send this message`}
      shouldOpenOnLongPress
      actions={[
        ...(presentation.independent
          ? [{ id: "side-chat", title: gt`Side chat`, state: "on" as const }]
          : []),
        ...actions.map((action) => ({
          id: action,
          title: m(FOLLOW_UP_ACTION_LABEL[action]),
          subtitle: m(FOLLOW_UP_ACTION_SUBTITLE[action]),
          state:
            !presentation.independent && action === presentation.action
              ? ("on" as const)
              : ("off" as const),
        })),
      ]}
      onPressAction={({ nativeEvent }) =>
        props.onSend(
          nativeEvent.event === "side-chat"
            ? undefined
            : (nativeEvent.event as ActiveTurnComposerAction),
        )
      }
    >
      {button}
    </Menu>
  );
}

function AssistantActivity(props: {
  readonly environmentId: EnvironmentId;
  readonly work: NonNullable<ThreadComposerProps["assistantWork"]>;
  readonly onStop: () => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { startedAt, control, onOpenAgents } = props.work;
  const now = toServerClock(props.environmentId, useVisibleSecondClock(!!startedAt));
  const action = control?.toggle;
  return (
    <View className="mx-1 mb-1 min-h-[48px] flex-row items-center gap-1 rounded-2xl bg-primary/5 pl-3 pr-1">
      <Pressable
        accessibilityRole={action ? "button" : "text"}
        disabled={!action}
        accessibilityState={control ? { expanded: control.expanded } : undefined}
        onPress={action}
        className="min-h-[48px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
      >
        <View className="size-2 rounded-full bg-primary" />
        <Text
          numberOfLines={1}
          className="shrink font-t3-medium text-sm tabular-nums text-foreground"
        >
          {startedAt
            ? gt`Working · ${{ duration: formatWholeSecondsDuration(now - Date.parse(startedAt), messages) }}`
            : gt`Working`}
        </Text>
        {control ? (
          <SymbolView
            name={control.expanded ? "chevron.up" : "chevron.down"}
            size={13}
            tintColorClassName="accent-icon-muted"
          />
        ) : null}
      </Pressable>
      {onOpenAgents ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open agents`}
          onPress={onOpenAgents}
          className="min-h-[48px] flex-row items-center gap-1 px-2 active:opacity-60"
        >
          <Text className="font-t3-medium text-sm text-foreground-muted">{gt`Agents`}</Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      <View className="h-4 w-px bg-border" />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Stop background work`}
        disabled={props.disabled}
        onPress={props.onStop}
        className="min-h-[48px] min-w-[48px] flex-row items-center justify-center gap-1.5 px-2 active:opacity-60"
      >
        <View className="size-2.5 rounded-sm bg-danger-foreground" />
        <Text className="font-t3-medium text-sm text-danger-foreground">{gt`Stop`}</Text>
      </Pressable>
    </View>
  );
}

export const ThreadComposer = function ThreadComposer(props: ThreadComposerProps) {
  const gt = useGT();
  const messages = useMessages();
  const project = useProject(scopeProjectRef(props.environmentId, props.selectedThread.projectId));
  const projects = useProjects();
  const { themeVariables: materialTheme } = useAppearancePreferences();
  const composerPanel = materialTheme["--color-composer-panel"];
  const navigation = useNavigation();
  const openLinkedThread = useOpenLinkedThread();
  const colors = useUniwindTheme();
  const foregroundColor = colors["--color-foreground"];
  const bodyText = useComposerTextRole();
  const fallbackInputRef = useRef<ComposerEditorHandle>(null);
  const inputRef = props.editorRef ?? fallbackInputRef;
  const { rowRef, rowHeight } = props;
  const acceptedSuggestionRef = useRef<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const settingsRoutePresentedRef = useRef(false);
  const settingsSheetPresentation = useThreadSettingsSheetPresentation({
    editorRef: inputRef,
    onPresent: () => {
      if (settingsRoutePresentedRef.current) return;
      settingsRoutePresentedRef.current = true;
      // The draft composer edits the new-task flow, which owns its own settings route.
      navigation.dispatch(
        props.isDraft
          ? StackActions.push("NewTaskThreadSettings")
          : StackActions.push("ThreadSettingsSheet", {
              environmentId: props.environmentId,
              threadId: props.selectedThread.id,
              draftKey: composerDraftKey,
              ...(wandOverride !== undefined ? { wandOverride } : {}),
            } satisfies ExistingThreadSettingsRouteParams),
      );
    },
  });
  const openThreadSettings = () => {
    const route = props.isDraft ? "NewTaskThreadSettings" : "ThreadSettingsSheet";
    if (!navigation.getState()?.routeNames.includes(route)) return;
    settingsSheetPresentation.open();
  };
  const disposeSettingsSheetPresentation = useEffectEvent(settingsSheetPresentation.dispose);
  const wasExpandedBeforePreviewRef = useRef(false);
  const inFlightThreadIdsRef = useRef(new Set<string>());

  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const [previewVideo, setPreviewVideo] = useState<VideoPreviewSource | null>(null);
  const composerOwnerKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const composerDraftKey = props.draftKey ?? composerOwnerKey;
  const readResetGeneration = useComposerDraftResetGeneration(composerDraftKey);
  const {
    text: draftMessage,
    attachments: draftAttachments,
    context: draftContext,
  } = useComposerDraft(composerDraftKey);
  const queuedEdit = props.queuedEdit ?? null;
  const ownsActiveDraft = () =>
    props.isDraft || getQueuedRunEdit(composerOwnerKey)?.runId === queuedEdit?.edit.runId;
  const queuedEditAttachments =
    queuedEdit === null ? [] : keptQueuedEditAttachments(queuedEdit.edit, draftContext);
  const hasContent =
    draftMessage.trim().length > 0 ||
    draftAttachments.length > 0 ||
    queuedEditAttachments.length > 0;
  const showStopAction = !hasContent && props.canStopThread && queuedEdit === null;
  const onResumeQueue = props.onResumeQueue;
  const [resumingQueue, setResumingQueue] = useState(false);
  const showResumeAction =
    !hasContent && !showStopAction && queuedEdit === null && onResumeQueue !== null;
  const handleResumeQueue = async () => {
    if (resumingQueue || onResumeQueue === null) return;
    setResumingQueue(true);
    await onResumeQueue();
    setResumingQueue(false);
  };

  const operateDenied = useEnvironmentScopeDenied(
    props.environmentId,
    AuthOrchestrationOperateScope,
  );
  const uploadStates = useAtomValue(composerAttachmentUploadsAtom);
  const stripAttachments = composerStripAttachments(
    draftAttachments,
    (attachment) => uploadStates[composerAttachmentUploadKey(props.environmentId, attachment.id)],
  );
  const attachmentsUploading =
    props.connectionState === "connected" &&
    composerAttachmentsStillUploading({
      environmentId: props.environmentId,
      attachments: draftAttachments,
      serverConfig: props.serverConfig,
      states: uploadStates,
    });
  const currentModelSelection = props.selectedThread.modelSelection;
  const workspaceConfig = serverConfigForCwd(props.serverConfig, props.projectCwd);
  const [initialModelOwner] = useState({
    draftKey: composerDraftKey,
    selection: currentModelSelection,
  });
  const initialModelSelection =
    initialModelOwner.draftKey === composerDraftKey
      ? initialModelOwner.selection
      : currentModelSelection;
  const existingModelChanged =
    !props.isDraft &&
    JSON.stringify(currentModelSelection) !== JSON.stringify(initialModelSelection);
  const modelUnavailable =
    props.connectionState === "connected" &&
    isModelSelectionUnavailable(
      workspaceConfig,
      currentModelSelection,
      props.selectedThread.projectId,
    );
  const selectedProviderStatus =
    workspaceConfig?.providers.find((p) => p.instanceId === currentModelSelection.instanceId) ??
    null;
  const openDraftDocument = (attachment: ComposerDocumentAttachment) => {
    Keyboard.dismiss();
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      threadId: String(props.selectedThread.id),
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: String(attachment.sizeBytes),
      draftKey: composerDraftKey,
    });
  };
  const { onChangeDraftMessage, onShowUsageLimits } = props;
  const magicRevisionRef = useRef(0);
  const lastMagicContextKeyRef = useRef<string | null>(null);
  const changeDraftMessage = (text: string) => {
    if (getComposerDraftSnapshot(composerDraftKey).text !== text) {
      magicRevisionRef.current += 1;
    }
    onChangeDraftMessage(text);
  };
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const magicLatestRef = useRef({
    props,
    currentModelSelection,
    refreshProviders,
    sendBlockedReason: null as string | null,
    currentInputRevision: null as number | null,
    isPastePending: (() => false) as () => boolean,
  });
  const canMagicAssess = useAtomValue(
    magicComposerEnvironment.assess.permissionAtom(props.environmentId),
  );
  const runMagicAssess = useAtomCommand(magicComposerEnvironment.assess);
  const assessTopic = useAtomCommand(magicComposerEnvironment.assess, { reportFailure: false });
  const liteAssistant = useContext(LiteAssistantContext);
  const inbox = liteAssistant && isLiteInbox(props.environmentId, props.selectedThread.id);
  const runMagicCandidate = useAtomCommand(magicComposerEnvironment.candidate, {
    reportFailure: false,
  });
  const runMagicPrepareNew = useAtomCommand(magicComposerEnvironment.prepareNew, {
    reportFailure: false,
  });
  const runMagicDeliver = useAtomCommand(magicComposerEnvironment.deliver, {
    reportFailure: false,
  });
  const magicCommandsRef = useRef({ runMagicCandidate, runMagicPrepareNew, runMagicDeliver });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps session transport callbacks on the current guarded atom commands.
  useEffect(() => {
    magicCommandsRef.current = { runMagicCandidate, runMagicPrepareNew, runMagicDeliver };
  }, [runMagicCandidate, runMagicPrepareNew, runMagicDeliver]);
  const magicSendRef = useRef<{
    readonly identity: MagicComposerSessionIdentity;
    readonly attachmentIds: ReadonlyArray<string>;
    readonly followUp?: ComposerSendIntent;
  } | null>(null);
  const sendMagicHere = useEffectEvent(async (identity: MagicComposerSessionIdentity) => {
    const pending = magicSendRef.current;
    const draft = getComposerDraftSnapshot(identity.draftKey);
    const latest = magicLatestRef.current;
    if (
      !pending ||
      pending.identity.draftKey !== identity.draftKey ||
      pending.identity.revision !== identity.revision ||
      pending.identity.text !== identity.text ||
      pending.identity.environmentId !== identity.environmentId ||
      latest.currentInputRevision !== identity.revision ||
      latest.props.environmentId !== identity.environmentId ||
      draft.text !== identity.text ||
      draft.attachments.map((attachment) => attachment.id).join("\0") !==
        pending.attachmentIds.join("\0") ||
      latest.sendBlockedReason != null
    )
      throw new Error("The draft changed before it could be sent.");
    const sent = await settlePromise(() =>
      latest.props.onSendMessage(pending.followUp, () => {
        const current = getComposerDraftSnapshot(identity.draftKey);
        return (
          magicLatestRef.current.currentInputRevision === identity.revision &&
          magicLatestRef.current.props.environmentId === identity.environmentId &&
          current.text === identity.text &&
          current.attachments.map((attachment) => attachment.id).join("\0") ===
            pending.attachmentIds.join("\0") &&
          !magicLatestRef.current.isPastePending()
        );
      }),
    );
    if (AsyncResult.isFailure(sent) || sent.value === null) {
      throw new Error("The message was not accepted.");
    }
    phoneSteps.accepted(identity.draftKey, identity.text);
    if (sent.value === "side-chat") return "accepted" as const;
    if (isSkillReloadCommand(identity.text) && latest.props.projectCwd) {
      void latest.refreshProviders({
        environmentId: latest.props.environmentId,
        input: {
          instanceId: latest.currentModelSelection.instanceId,
          cwd: latest.props.projectCwd,
          fresh: true,
        },
      });
    }
    armAgentAwarenessLiveActivityForLocalWork({
      environmentId: latest.props.environmentId,
      threadTitle: latest.props.selectedThread.title,
      projectTitle: latest.props.environmentLabel ?? "T3 Code",
    });
    return "accepted" as const;
  });
  const candidateMagic = useEffectEvent(
    async (environmentId: EnvironmentId, input: MagicComposerCandidateInput) => {
      const outcome = await magicCommandsRef.current.runMagicCandidate({ environmentId, input });
      if (outcome._tag !== "Success") throw new Error("Magic Composer request failed.");
      return outcome.value;
    },
  );
  const prepareMagicNew = useEffectEvent(
    async (environmentId: EnvironmentId, input: MagicComposerPrepareNewInput) => {
      const outcome = await magicCommandsRef.current.runMagicPrepareNew({ environmentId, input });
      if (outcome._tag !== "Success") throw new Error("Magic Composer request failed.");
      return outcome.value;
    },
  );
  const deliverMagic = useEffectEvent(
    async (environmentId: EnvironmentId, input: MagicComposerDeliverInput) => {
      const outcome = await magicCommandsRef.current.runMagicDeliver({ environmentId, input });
      if (outcome._tag !== "Success") throw new Error("Magic Composer request failed.");
      return outcome.value;
    },
  );
  const [magicSession] = useState(() =>
    createMagicComposerSession({
      sendHere: (_outcome, identity) => sendMagicHere(identity),
      transport: {
        candidate: (environmentId, input) => candidateMagic(environmentId, input),
        prepareNew: (environmentId, input) => prepareMagicNew(environmentId, input),
        deliver: (environmentId, input) => deliverMagic(environmentId, input),
      },
    }),
  );
  const magicSnapshot = useSyncExternalStore(magicSession.subscribe, magicSession.getSnapshot);
  const magicDisplay = magicComposerSessionDisplay(magicSnapshot);
  const hasCurrentMagicOutcome = magicSnapshot.outcome !== undefined;
  const currentMagicSendReceipt =
    magicSnapshot.outcome === undefined || magicSnapshot.outcome._tag === "send-here"
      ? (magicSnapshot.sendReceipt ?? magicSnapshot.detachedSendReceipt)
      : undefined;
  const magicKeptHere =
    magicSnapshot.outcome?._tag === "send-here" ||
    (!hasCurrentMagicOutcome && currentMagicSendReceipt?.reason === "engine-send");
  const sameDraftDetachedDelivery =
    magicSnapshot.detachedDelivery?.review.draftKey === composerDraftKey &&
    magicSnapshot.detachedDelivery.review.environmentId === props.environmentId
      ? magicSnapshot.detachedDelivery
      : undefined;
  const magicSettings = magicComposerSettingsFor(props.serverConfig, {
    projectId: props.selectedThread.projectId,
    threadOverride: props.selectedThread.magicComposerOverride,
  });
  const magicComposerSettings = magicSettings?.magicComposer ?? DEFAULT_MAGIC_COMPOSER_SETTINGS;
  const [magicNow, setMagicNow] = useState(0);
  const detailsDisplay = magicDisplay;
  const configuredUndoMs =
    magicSnapshot.outcome?._tag === "review"
      ? (magicSnapshot.outcome.undoMs ?? MAGIC_ROUTE_UNDO_MS)
      : MAGIC_ROUTE_UNDO_MS;
  const undoSeconds =
    magicSnapshot.undoUntil === undefined
      ? 0
      : Math.min(
          Math.ceil(configuredUndoMs / 1000),
          Math.max(0, Math.ceil((magicSnapshot.undoUntil - magicNow) / 1000)),
        );
  const [magicDetailsOverride, setMagicDetailsOverride] = useState<boolean | null>(null);
  const magicDetailsOpen =
    magicDetailsOverride ??
    (magicDisplay.showStatus && magicComposerSettings.detailLevel === "expanded");
  const idleMagicPreview = magicSnapshot.status === "idle" ? magicDisplay.preview : undefined;
  const idleMagicPreviewResult =
    idleMagicPreview?.status === "ready" ? idleMagicPreview.result : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates the visible undo countdown only while the shared session's one-shot hold is active.
  useEffect(() => {
    if (magicSnapshot.status !== "holding" || magicSnapshot.undoUntil === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setMagicNow(Date.now());
      if (magicSnapshot.undoUntil !== undefined && magicSnapshot.undoUntil > Date.now()) {
        timer = setTimeout(tick, 1000);
      }
    };
    timer = setTimeout(tick, 1000);
    return () => clearTimeout(timer);
  }, [magicSnapshot.status, magicSnapshot.undoUntil]);
  const magicUnmountGeneration = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the shared session aligned with the external draft store after native editor commits.
  useEffect(() => {
    const generation = ++magicUnmountGeneration.current;
    return () => {
      void Promise.resolve().then(() => {
        if (magicUnmountGeneration.current === generation) magicSession.dispose();
      });
    };
  }, [magicSession]);
  const magicSettingsKey = useMemo(
    () => JSON.stringify(magicComposerSettings),
    [magicComposerSettings],
  );
  const [wandOverrideState, setWandOverrideState] = useState<{
    readonly draftKey: string;
    readonly value: boolean | undefined;
  }>({ draftKey: composerDraftKey, value: undefined });
  const wandOverride =
    wandOverrideState.draftKey === composerDraftKey ? wandOverrideState.value : undefined;
  const makeMagicInput = (draft: ReturnType<typeof getComposerDraftSnapshot>) => {
    const settingsKey = magicSettingsKey;
    const target = props.isDraft
      ? { kind: "new" as const, projectId: props.selectedThread.projectId }
      : { kind: "existing" as const, threadId: props.selectedThread.id };
    const choices = props.magicComposerChoices;
    const draftWandOverride = props.isDraft ? choices?.wandOverride : wandOverride;
    const explicitProject = props.isDraft && choices?.project === true;
    const explicitModel = props.isDraft ? choices?.model === true : existingModelChanged;
    const explicitEffort = props.isDraft ? choices?.effort === true : existingModelChanged;
    const explicitEnvironment = props.isDraft ? choices?.environment === true : true;
    const explicitWorkspace = props.isDraft && choices?.workspace === true;
    const draftInput: Omit<MagicComposerSessionInput, "revision"> = {
      draftKey: composerDraftKey,
      text: draft.text,
      environmentId: props.environmentId,
      target,
      settingsKey,
      enabled: isMagicComposerOn(magicComposerSettings, props.isDraft ? "new" : "existing"),
      ...(draftWandOverride !== undefined ? { wandOverride: draftWandOverride } : {}),
      canAssess: canMagicAssess,
      hasAttachments: draft.attachments.length > 0,
      unsupportedTarget:
        props.interactionLocked === true || props.redirectsApproval || queuedEdit !== null,
      projectId: props.isDraft ? props.selectedThread.projectId : undefined,
      modelSelection: currentModelSelection,
      explicitProject,
      explicitModel,
      explicitEffort,
      explicitEnvironment,
      explicitWorkspace,
      ...(choices?.effortValue ? { effort: choices.effortValue } : {}),
      runtimeMode: props.selectedThread.runtimeMode,
      interactionMode: props.selectedThread.interactionMode,
      creationSource: "mobile",
      assess: runMagicAssess,
      detailLevel: magicComposerSettings.detailLevel,
      previewEnabled: magicDetailsOpen,
    };
    const contextKey = magicComposerFinalSendContextKey({
      ...draftInput,
      revision: 0,
      source: "user",
    });
    if (lastMagicContextKeyRef.current !== contextKey) {
      lastMagicContextKeyRef.current = contextKey;
      magicRevisionRef.current += 1;
    }
    const input: MagicComposerSessionInput = {
      ...draftInput,
      revision: magicRevisionRef.current,
    };
    magicLatestRef.current = { ...magicLatestRef.current, currentInputRevision: input.revision };
    return input;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the shared session aligned with committed native editor text and Details preview.
  useEffect(() => {
    const draft = getComposerDraftSnapshot(composerDraftKey);
    const input = makeMagicInput(draft);
    magicSession.sync(input);
  });
  const consumeAcceptedMagicText = (outcome: MagicComposerDeliveryOutcome) => {
    const remaining = magicComposerRemainingDraft(outcome);
    if (remaining === undefined) return;
    const identity = {
      draftKey: outcome.review.draftKey,
      revision: outcome.review.revision,
      text: outcome.review.text,
      environmentId: outcome.review.environmentId,
    };
    if (
      magicLatestRef.current.currentInputRevision !== identity.revision ||
      props.environmentId !== identity.environmentId
    )
      return;
    const draft = getComposerDraftSnapshot(identity.draftKey);
    if (draft.text !== identity.text || draft.attachments.length > 0) return;
    if (remaining === "" && outcome.receipts.some((r) => r.status === "accepted"))
      phoneSteps.accepted(identity.draftKey, identity.text);
    setComposerDraftText(identity.draftKey, remaining);
    changeDraftMessage(remaining);
    if (
      remaining !== "" ||
      outcome.review.assessment?.openDestination !== true ||
      (inbox && outcome.review.tasks.some((task) => task.destination._tag === "sideChat"))
    )
      return;
    const destinations = new Map<string, { environmentId: string; threadId: string }>();
    for (const receipt of outcome.receipts) {
      if (receipt.status !== "accepted") continue;
      const threadId = receipt.delivery?.threadId;
      if (threadId === undefined) continue;
      const environmentId = String(receipt.delivery?.environmentId ?? outcome.review.environmentId);
      if (
        environmentId === String(props.environmentId) &&
        String(threadId) === String(props.selectedThread.id)
      )
        continue;
      destinations.set(`${environmentId}:${threadId}`, {
        environmentId,
        threadId: String(threadId),
      });
    }
    if (destinations.size !== 1) return;
    const target = [...destinations.values()][0];
    if (target === undefined) return;
    if (props.onOpenThread) props.onOpenThread(target);
    else openLinkedThread(target);
  };
  const consumeAcceptedMagicTextEvent = useEffectEvent(consumeAcceptedMagicText);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The shared session reports accepted receipts asynchronously; consume only a matching, fully accepted draft.
  useEffect(() => {
    if (magicSnapshot.delivery) consumeAcceptedMagicTextEvent(magicSnapshot.delivery);
  }, [magicSnapshot.delivery]);
  const retryMagicAssessment = () => {
    const snapshot = magicSession.getSnapshot();
    if (
      !magicComposerSessionDisplay(snapshot).actions.retryAssessment ||
      snapshot.finalState._tag !== "retry" ||
      snapshot.finalState.draftKey !== composerDraftKey ||
      snapshot.outcome?._tag !== "retry" ||
      snapshot.owner?.environmentId !== props.environmentId
    )
      return;
    const draft = getComposerDraftSnapshot(composerDraftKey);
    const input = makeMagicInput(draft);
    if (
      input.revision !== snapshot.finalState.revision ||
      input.text !== snapshot.outcome.text ||
      input.environmentId !== props.environmentId
    )
      return;
    void magicSession.submit(input);
  };
  const sendPendingAssessmentHere = () => {
    const snapshot = magicSession.getSnapshot();
    const identity = magicSendRef.current?.identity;
    if (
      !magicComposerSessionDisplay(snapshot).actions.sendHere ||
      snapshot.finalState._tag !== "assessing" ||
      snapshot.finalState.draftKey !== composerDraftKey ||
      snapshot.owner?.environmentId !== props.environmentId ||
      !identity ||
      identity.draftKey !== snapshot.finalState.draftKey ||
      identity.revision !== snapshot.finalState.revision ||
      identity.environmentId !== props.environmentId ||
      getComposerDraftSnapshot(composerDraftKey).text !== identity.text
    )
      return;
    void magicSession.sendHere(identity);
  };
  // Updating a queued message saves `/usage-limits` as its text.
  const usageLimitsOffered =
    queuedEdit === null &&
    selectedProviderStatus !== null &&
    hasProviderUsageLimits(
      selectedProviderStatus.driver,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
    );
  const handlesFork = queuedEdit === null && !props.redirectsApproval;
  const draftRunsLocally = composerRunsDraftLocally({
    text: draftMessage,
    holdsOnlyText: draftAttachments.length === 0,
    // A redirect's text answers its approval, so `/side` there is that text.
    sideChat: !props.redirectsApproval,
    usageLimits: usageLimitsOffered,
    codexFeedback: selectedProviderStatus?.driver === "codex",
    fork: handlesFork && draftContext === undefined,
    freshSession: props.onFreshSession !== undefined && draftContext === undefined,
  });
  const independent =
    liteAssistant &&
    defaultToSideChat({
      busy: props.activeThreadBusy,
      available: props.offersSideChat === true,
      connected: props.connectionState === "connected",
      editingQueue: queuedEdit !== null,
      redirectsApproval: props.redirectsApproval === true,
      text: draftMessage,
    });
  const sendPresentation = resolveComposerSendPresentation(
    {
      independent,
      editingQueuedMessage: queuedEdit !== null,
      running: props.activeThreadBusy && !draftRunsLocally,
      canSteer: props.canSteerActiveTurn,
      followUpBehavior: props.followUpBehavior,
      deliveryDeferred:
        !draftRunsLocally &&
        (props.connectionState !== "connected" || props.queueCount > 0 || attachmentsUploading),
    },
    messages,
  );
  const sendLabel = sendPresentation.label;
  const openUsageLimits = useCallback(() => {
    const report = collectProviderUsageLimits(
      currentModelSelection.instanceId,
      props.serverConfig?.providers ?? [],
      props.serverConfig?.usageLimitSources ?? [],
      Date.now(),
      currentModelSelection.model,
    );
    onShowUsageLimits(report);
    if (!report) {
      Dialog.alert(
        gt`Usage limits unavailable`,
        gt`This provider does not currently report limits.`,
      );
    }
    return report !== null;
  }, [currentModelSelection, props.serverConfig, onShowUsageLimits, gt]);

  const mentionableEnvironments = useMentionableEnvironments();
  // Mentions name any model for the agent, so they aren't limited to models this thread can switch to.
  const mentionModelOptions = withoutCloudModelOptions(
    buildModelOptions(
      props.serverConfig,
      currentModelSelection,
      undefined,
      props.selectedThread.projectId,
    ),
  );
  const supportsPastedSecretFiles = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.pastedSecretFiles === true,
  );
  const mayStorePastedSecret = useAtomValue(
    serverEnvironment.storePastedSecret.permissionAtom(props.environmentId),
  );
  const canAddSecret = props.canOperateThread && mayStorePastedSecret && supportsPastedSecretFiles;
  const offerToSecurePastedKeys = useSecurePastedKeys({
    environmentId: props.environmentId,
    threadId: props.selectedThread.id,
    draftKey: composerDraftKey,
    canStore: canAddSecret,
    canFill: props.canOperateThread,
  });
  const [addingSecret, setAddingSecret] = useState<{
    readonly target: ComposerDraftInsertion;
    readonly takenNames: readonly string[];
  } | null>(null);
  // A caret, never a selection: edits made while the sheet is open must not be replaced.
  const openAddSecret = (target: ComposerDraftInsertion) =>
    setAddingSecret({
      target: { ...target, end: target.start },
      takenNames: pastedSecretReferenceFiles(target.text).map((ref) => ref.name),
    });
  const insertSecretReference = (reference: string) => {
    const target = addingSecret?.target;
    if (!target) return;
    const prefix = leadingBoundary(target.text, target.start);
    insertComposerDraftText(composerDraftKey, `${prefix}${reference} `, target);
  };
  const [pickingPrompt, setPickingPrompt] = useState<{
    readonly draftKey: string;
    readonly target: ComposerDraftInsertion;
  } | null>(null);
  if (pickingPrompt !== null && pickingPrompt.draftKey !== composerDraftKey) {
    setPickingPrompt(null);
  }
  const openPrompts = () => {
    const target = captureComposerDraftInsertion(composerDraftKey);
    // A caret, never a selection: a prompt must not replace text.
    setPickingPrompt({ draftKey: composerDraftKey, target: { ...target, end: target.start } });
  };
  const insertPrompt = (body: string) => {
    if (pickingPrompt === null) return;
    const { target } = pickingPrompt;
    const prefix = leadingBoundary(target.text, target.start);
    const text = savedPromptInsertion(body, target.text.slice(target.start));
    insertComposerDraftText(composerDraftKey, `${prefix}${text}`, target);
  };
  const composerMenu = useComposerCommandMenu({
    projects,
    draftMessage: draftMessage,
    ownerKey: composerDraftKey,
    environmentId: props.environmentId,
    threadShells: useVisibleThreadShells(draftMessage.includes("@")),
    environments: offersLinkedEnvironments(props.serverConfig)
      ? mentionableEnvironments
      : NO_MACHINES,
    linkedEnvironments: useLinkedEnvironments(props.environmentId),
    currentThreadId: props.selectedThread.id,
    projectCwd: props.projectCwd,
    pullRequestProjectId: props.serverConfig ? (project?.id ?? null) : null,
    pullRequestRepository: project?.repositoryIdentity?.displayName ?? null,
    threadPullRequests: props.selectedThread.pullRequests,
    selectedProviderStatus,
    hasThread: !props.isDraft,
    hasCompactableConversation: props.hasCompactableConversation,
    onChangeDraftMessage: changeDraftMessage,
    offersUsageLimits: usageLimitsOffered,
    onUsageLimits:
      usageLimitsOffered && draftAttachments.length === 0 ? openUsageLimits : undefined,
    onOpenModelPicker: openThreadSettings,
    onOpenWrapped: () => (navigation as { navigate: (name: string) => void }).navigate("Wrapped"),
    modelOptions: mentionModelOptions,
    modelProviders: props.serverConfig?.providers,
    ...(props.onFreshSession === undefined ? {} : { onFreshSession: props.onFreshSession }),
    onForkLatest: props.onForkLatest,
    offersSideChat: !inbox && props.offersSideChat === true,
    ...(canAddSecret ? { onAddSecret: openAddSecret } : {}),
  });
  const lockedProviderInstanceId = props.canSwitchProvider
    ? undefined
    : currentModelSelection.instanceId;
  const modelOptions = buildModelOptions(
    workspaceConfig,
    currentModelSelection,
    lockedProviderInstanceId,
    props.selectedThread.projectId,
  );
  const rawAudioEnabled = useAtomValue(rawAudioChoiceAtom);
  const showingAudioHint = useRef(false);
  const closeInspectorSheet = use(InspectorSheetContext);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const maxAudioBytes =
    props.serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes;
  const acceptsAudio =
    hasEnvironmentVoiceCapture &&
    maxAudioBytes !== undefined &&
    findSelectedModel(selectedProviderStatus ?? undefined, currentModelSelection.model)
      ?.supportsAudioInput === true;
  const composerLocked = props.interactionLocked === true || queuedEdit?.saving === true;
  const readKeptAttachmentCount = () => {
    if (!queuedEdit) return 0;
    const edit = getQueuedRunEdit(composerOwnerKey);
    if (edit?.runId !== queuedEdit.edit.runId) return null;
    return keptQueuedEditAttachments(edit, getComposerDraftSnapshot(composerDraftKey).context)
      .length;
  };
  const voiceInput = useVoiceInputController({
    disabled: composerLocked,
    ownerKey: composerDraftKey,
    recordingHandler:
      acceptsAudio && rawAudioEnabled
        ? (uri, { signal, durationMillis }, caption, previewPcm) =>
            attachVoiceRecording({
              previewPcm,
              caption,
              environmentId: props.environmentId,
              driver: selectedProviderStatus?.driver,
              selectableModels: modelOptions
                .filter((option) => !option.isHidden)
                .map((option) => ({
                  driver: option.providerDriver,
                  supportsAudioInput: option.supportsAudioInput,
                })),
              capabilities: props.serverConfig?.environment.capabilities,
              durationMillis,
              draftKey: composerDraftKey,
              uri,
              signal,
              maxBytes: maxAudioBytes,
              readExistingCount: readKeptAttachmentCount,
            })
        : null,
    label: props.selectedThread.title || gt`Untitled thread`,
    readDraftMessage: () => getComposerDraftSnapshot(composerDraftKey).text,
    waitForDraft: (signal) => waitForComposerContextImport(composerDraftKey, signal),
    readResetGeneration,
    supportsLive: true,
    pictures: draftPictures(composerDraftKey, readKeptAttachmentCount),
    selection: composerMenu.selection,
    readSelection: () => captureComposerDraftInsertion(composerDraftKey),
    hidden: props.hidden,
    onChangeDraftMessage: (text, selection, pictures = []) => {
      if (getComposerDraftSnapshot(composerDraftKey).text !== text) {
        magicRevisionRef.current += 1;
      }
      setComposerDraftTextWithPictures(
        composerDraftKey,
        text,
        pictures.map(({ attachment }) => attachment),
      );
      rememberComposerDraftSelection(composerDraftKey, text, selection);
    },
    onChangeSelection: composerMenu.onSelectionChange,
  });
  const caption = useSyncExternalStore(mobileTranscripts.subscribe, () =>
    mobileTranscripts.draft(props.environmentId, draftAttachments, voiceInput.caption),
  );
  const editorText = recordingEditorText(draftMessage, caption);
  const openSettingsPage = (page: "SettingsVoice" | "SettingsGeminiLive") => {
    const open = () => navigation.navigate(page);
    if (closeInspectorSheet) closeInspectorSheet(open);
    else open();
  };
  const startVoiceInput = () => {
    if (showingAudioHint.current) return;
    if (!acceptsAudio || rawAudioEnabled !== undefined) return voiceInput.start();
    showingAudioHint.current = true;
    const dismiss = () => {
      showingAudioHint.current = false;
    };
    void savePreferences({ rawAudioEnabled: false });
    Dialog.alert(
      gt`Raw audio`,
      gt`This model accepts audio. You can turn on raw audio in Voice settings.`,
      [
        { text: gt`Cancel`, style: "cancel", onPress: dismiss },
        {
          text: gt`Voice settings`,
          onPress: () => {
            dismiss();
            openSettingsPage("SettingsVoice");
          },
        },
        {
          text: gt`Start dictation`,
          onPress: () => {
            dismiss();
            voiceInput.start();
          },
        },
      ],
      { onDismiss: dismiss },
    );
  };
  const isEditorLocked = composerLocked || voiceInput.freezesEditor;
  useLiveItemControls(() => {
    if (isEditorLocked || !ownsActiveDraft()) return [];
    return [
      ...stripAttachments.map((file) => ({
        action: "remove_draft_attachment",
        target: "draft:" + file.id,
        label: file.name,
        press: () => props.onRemoveDraftImage(file.id),
      })),
      ...(queuedEdit
        ? queuedEditAttachments.map((file) => ({
            action: "remove_attachment_from_queue_edit",
            target: "edit:" + queuedEdit.edit.runId + ":" + file.id,
            label: file.name,
            press: () => queuedEdit.onRemoveExistingAttachment(file.id),
          }))
        : []),
    ];
  });
  const isSubmissionLocked = composerLocked || voiceInput.blocksSubmission;
  const voicePresentation = resolveVoiceComposerPresentation(
    voiceInput.state,
    messages,
    voiceInput.rawAudio,
  );
  const isRecordingDictation = voiceInput.state.phase === "recording";
  const showDictationLevel =
    isRecordingDictation ||
    voiceInput.state.phase === "transcribing" ||
    voiceInput.state.phase === "post-processing";
  // The spoken message is the content, so Send takes the slot an empty draft gives to Stop or Resume.
  // Hex Live owns its own recording, so the built-in send queue has nothing to release; Send goes
  // through handleSend, which drains Hex first.
  const dictationQueuesSend = isRecordingDictation && !voiceInput.isLiveMode;
  // Hex Live keeps Stop, since its Send is only reachable once the draft has text.
  const dictationOwnsSend = dictationQueuesSend || voiceInput.sendPending;
  const liveCallKey = props.isDraft ? composerDraftKey : composerOwnerKey;
  const geminiLive = useGeminiLiveCall(liveCallKey, props.hidden);
  /** Back to this thread, or to its draft while it is not sent, from wherever the app is. */
  const openLiveCall = () => {
    if (props.isDraft) return voiceInput.openOwner?.();
    const thread = { environmentId: props.environmentId, threadId: props.selectedThread.id };
    rootNavigationRef.dispatch(openThreadAction(rootNavigationRef.getRootState(), thread));
  };
  // The call holds the microphone, so dictation stays out of the composer that shows it.
  const isGeminiLiveIdle = geminiLive.snapshot.phase === "idle";
  const isDictationActive = voiceInput.state.phase !== "idle" && voiceInput.state.phase !== "error";
  const isExpanded = isFocused || settingsSheetPresentation.keepsComposerExpanded;
  const showAssistantCall =
    inbox &&
    !!props.assistantCall &&
    !hasContent &&
    !showResumeAction &&
    !isDictationActive &&
    isGeminiLiveIdle &&
    !queuedEdit &&
    !isExpanded &&
    (!showStopAction || !!props.assistantWork);
  const showAttachmentStrip =
    isExpanded ||
    stripAttachments.some((attachment) => voiceMessageDuration(attachment) !== null) ||
    queuedEditAttachments.some((attachment) => voiceMessageDuration(attachment) !== null);
  const offeredPromptSuggestion =
    !independent && editorText.length === 0 ? (props.promptSuggestion ?? null) : null;
  const editorPlaceholder =
    inbox && !offeredPromptSuggestion
      ? gt`Ask anything`
      : independent
        ? gt`Ask another question`
        : (offeredPromptSuggestion ?? props.placeholder);
  const editorPlaceholderHint = offeredPromptSuggestion === null ? undefined : gt`Space to use`;
  const { usesLargeControls, paddingVertical: surfacePaddingVertical } = useComposerChrome();
  const showsCommandMenu =
    !isEditorLocked &&
    composerMenu.trigger !== null &&
    composerMenu.trigger !== undefined &&
    (composerMenu.items.length > 0 || composerMenu.trigger.kind === "pull-request");
  const dictationError =
    voiceInput.state.phase === "error" &&
    (!showsCommandMenu || voiceInput.state.errorCode !== "no-speech") ? (
      <ComposerDictationError
        floating={!showsCommandMenu}
        error={voiceInput.state.error}
        code={voiceInput.state.errorCode}
        onDismiss={voiceInput.cancel}
      />
    ) : null;
  const [compactRowWidth, setCompactRowWidth] = useState(0);
  const compactAttachmentLimit = compactRowWidth >= 500 ? 3 : 1;
  // Animate only while typing; a thread switch or restored draft lands in place.
  const compactEditor = useCompactComposerEditor(
    bodyText,
    editorText.length > 0 || offeredPromptSuggestion !== null,
    Platform.OS === "ios" && isFocused,
  );
  useAnimatedReaction(
    () => compactEditor.rowHeight.get(),
    (height) => rowHeight?.set(height),
  );
  const dictationSendPendingRef = useRef(false);
  const nativePasteSubmit = useSubmitAfterNativeImages({
    draftKey: composerDraftKey,
    readResetGeneration,
    blocked: voiceInput.blocksSubmission,
    onPasteImages: props.onNativePasteImages,
    onSubmit: (followUp) => {
      dictationSendPendingRef.current = false;
      if (canSend) void handleSend(followUp);
    },
  });

  const { pendingImages: pendingNativeImageCount, pendingText: pendingPastedTextAttachmentCount } =
    nativePasteSubmit;
  const hasEditingAttachments =
    queuedEditAttachments.length > 0 || stripAttachments.length > 0 || pendingNativeImageCount > 0;
  const attachmentBlockReason = composerAttachmentUploadBlockReason(
    {
      environmentId: props.environmentId,
      attachments: draftAttachments,
      connected: props.connectionState === "connected",
      serverConfig: props.serverConfig,
      states: uploadStates,
    },
    messages,
  );
  const contextImports = useAtomValue(composerContextImportsAtom);
  const sendBlockedReason =
    (queuedEdit?.saving === true ? gt`Saving…` : null) ??
    props.sendBlockedReason ??
    (pendingPastedTextAttachmentCount > 0 ? gt`Attaching pasted text` : null) ??
    attachmentBlockReason;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps callbacks held by the session on the current composer owner and send guard.
  useEffect(() => {
    magicLatestRef.current = {
      props,
      currentModelSelection,
      refreshProviders,
      sendBlockedReason,
      currentInputRevision: magicLatestRef.current.currentInputRevision,
      isPastePending: () => nativePasteSubmit.isPending(),
    };
  }, [props, currentModelSelection, refreshProviders, sendBlockedReason, nativePasteSubmit]);
  const readingHistory = useReadingHistory();
  // One line while the reader is in the history and nothing in the composer is in use.
  const isCompact =
    readingHistory &&
    !props.staysFull &&
    !props.hidden &&
    !isExpanded &&
    !showsCommandMenu &&
    voiceInput.state.phase === "idle" &&
    isGeminiLiveIdle &&
    queuedEdit === null &&
    !props.redirectsApproval &&
    !MAGIC_IN_PROGRESS.has(magicSnapshot.status) &&
    !attachmentsUploading &&
    pendingNativeImageCount === 0 &&
    pendingPastedTextAttachmentCount === 0 &&
    !contextImports[composerDraftKey];
  // Dictation adds the content and lifts its own lock before the queued send runs.
  const canSendAfterDictation =
    (props.canOperateThread || props.connectionState !== "connected") &&
    !contextImports[composerDraftKey] &&
    props.interactionLocked !== true &&
    queuedEdit?.saving !== true &&
    sendBlockedReason === null &&
    !modelUnavailable;
  const canSend = canSendAfterDictation && hasContent && !isSubmissionLocked;
  const canTapSend = dictationQueuesSend
    ? canSendAfterDictation && pendingNativeImageCount === 0 && !voiceInput.sendPending
    : canSend;

  // A pending sheet presentation or focus restore has no composer left to act on.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes the pending settings sheet presentation and focus restore on unmount
  useEffect(() => () => disposeSettingsSheetPresentation(), []);

  const onPressPreview = (source: FilePreviewSource) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewVideo(null);
    setPreviewFile(
      (current) =>
        current ?? {
          ...source,
          gallery: filePreviewGallery(source, composerImageGallery(draftAttachments)),
        },
    );
  };

  const closePreview = () => {
    setPreviewFile(null);
    setPreviewVideo(null);
    if (wasExpandedBeforePreviewRef.current) {
      setTimeout(() => {
        if (navigation.isFocused()) inputRef.current?.focus();
      }, 100);
    }
  };

  const onPressVideo = (attachment: DraftComposerFileAttachment, sourceIdentifier: string) => {
    wasExpandedBeforePreviewRef.current = isFocused;
    setPreviewFile(null);
    setPreviewVideo((current) => current ?? { type: "local", attachment, sourceIdentifier });
  };

  const onEditorFocusChange = props.onEditorFocusChange;
  const handleFocus = () => {
    setIsFocused(true);
    settingsSheetPresentation.onEditorFocusChange(true);
    onEditorFocusChange?.(true);
  };

  const handleBlur = () => {
    setIsFocused(false);
    settingsSheetPresentation.onEditorFocusChange(false);
    onEditorFocusChange?.(false);
  };
  const handleSend = (followUp?: ActiveTurnComposerAction, verifiedText?: string) => {
    if (isSubmissionLocked || sendBlockedReason !== null) return;
    if (verifiedText && nativePasteSubmit.isPending()) return;
    // Atomic Send during Hex Live: drain mic + final Hex phrase before submitting.
    if (
      voiceInput.isLiveMode &&
      voiceInput.isBusy &&
      voiceInput.queueSubmission(() => void handleSend(followUp))
    ) {
      return;
    }
    // Native can accept a paste before the render that disables Send.
    if (nativePasteSubmit.deferSend(followUp)) return;
    if (usageLimitsOffered && isUsageLimitsCommand(draftMessage) && draftAttachments.length === 0) {
      if (openUsageLimits()) changeDraftMessage("");
      return;
    }
    const threadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
    if (inFlightThreadIdsRef.current.has(threadKey)) return;
    inFlightThreadIdsRef.current.add(threadKey);
    const stillOnSourcePage = watchShownPage();
    const submit = async () => {
      const flushed = await inputRef.current?.flushPendingInput();
      if (
        !flushed ||
        !ownsActiveDraft() ||
        (verifiedText ? nativePasteSubmit.isPending() : nativePasteSubmit.deferSend(followUp)) ||
        appAtomRegistry.get(composerContextImportsAtom)[composerDraftKey]
      ) {
        return;
      }
      const draftAtSend = getComposerDraftSnapshot(composerDraftKey);
      if (
        verifiedText &&
        (draftAtSend.text !== verifiedText ||
          verifiedText.trimStart().startsWith("/") ||
          !stillOnSourcePage() ||
          !magicLatestRef.current.props.canOperateThread ||
          magicLatestRef.current.props.connectionState !== "connected" ||
          magicLatestRef.current.props.interactionLocked ||
          !navigation.isFocused() ||
          !isAppActive() ||
          draftAtSend.attachments.length ||
          draftAtSend.context !== undefined ||
          magicLatestRef.current.sendBlockedReason !== null)
      )
        return;
      if (
        handlesFork &&
        draftAtSend.attachments.length === 0 &&
        draftAtSend.context === undefined &&
        isForkComposerCommand(draftAtSend.text)
      ) {
        if (!stillOnSourcePage()) return;
        if (!props.onForkLatest) {
          Dialog.alert(messages(FORK_UNAVAILABLE));
          return;
        }
        await props.onForkLatest(() => {
          const draft = getComposerDraftSnapshot(composerDraftKey);
          if (
            !ownsActiveDraft() ||
            nativePasteSubmit.isPending() ||
            appAtomRegistry.get(composerContextImportsAtom)[composerDraftKey] ||
            draft.text !== draftAtSend.text ||
            draft.attachments.length > 0 ||
            draft.context !== undefined
          )
            return false;
          changeDraftMessage("");
          return true;
        });
        return;
      }
      const input = makeMagicInput(draftAtSend);
      const currentMagicSnapshot = magicSession.getSnapshot();
      const activeReview =
        currentMagicSnapshot.delivery?.review ??
        (currentMagicSnapshot.outcome?._tag === "review"
          ? currentMagicSnapshot.outcome
          : undefined);
      const matchesInput = (owner: { readonly draftKey: string; readonly revision: number }) =>
        owner.draftKey === input.draftKey && owner.revision === input.revision;
      const currentOutcomeOwnsInput =
        (currentMagicSnapshot.finalState._tag !== "idle" &&
          matchesInput(currentMagicSnapshot.finalState)) ||
        (activeReview !== undefined &&
          matchesInput(activeReview) &&
          activeReview.text === input.text &&
          activeReview.environmentId === input.environmentId) ||
        (currentMagicSnapshot.sendReceipt !== undefined &&
          matchesInput(currentMagicSnapshot.sendReceipt));
      if (
        currentOutcomeOwnsInput &&
        [
          "review",
          "holding",
          "sending",
          "retry",
          "unknown",
          "not-sent",
          "accepted",
          "handed-off",
        ].includes(currentMagicSnapshot.status)
      ) {
        if (
          currentMagicSnapshot.status === "retry" ||
          currentMagicSnapshot.status === "unknown" ||
          currentMagicSnapshot.status === "not-sent"
        ) {
          setMagicDetailsOverride(true);
        }
        return;
      }
      // Explicit routes, approvals and the user's normal Magic Composer flow take precedence.
      let intent: ComposerSendIntent | undefined =
        followUp ?? (independent ? "side-chat" : undefined);
      if (
        inbox &&
        intent === undefined &&
        !props.activeThreadBusy &&
        !draftRunsLocally &&
        props.offersSideChat &&
        props.connectionState === "connected" &&
        !props.queueCount &&
        !input.unsupportedTarget &&
        input.canAssess &&
        input.wandOverride === undefined &&
        !input.enabled &&
        !draftAtSend.attachments.length &&
        !draftAtSend.context
      ) {
        const assessment = assistantTopicAssessment(
          props.selectedThread.id,
          draftAtSend.text,
          magicComposerSettings,
        );
        if (assessment) {
          const result = await assessTopic({
            environmentId: props.environmentId,
            input: assessment,
          });
          const currentDraft = getComposerDraftSnapshot(composerDraftKey);
          if (
            !stillOnSourcePage() ||
            !ownsActiveDraft() ||
            magicLatestRef.current.currentInputRevision !== input.revision ||
            currentDraft.text !== draftAtSend.text ||
            currentDraft.attachments.length > 0 ||
            currentDraft.context !== undefined ||
            appAtomRegistry.get(composerContextImportsAtom)[composerDraftKey] ||
            !magicLatestRef.current.props.canOperateThread ||
            magicLatestRef.current.props.connectionState !== "connected" ||
            magicLatestRef.current.sendBlockedReason !== null ||
            nativePasteSubmit.isPending() ||
            magicLatestRef.current.props.redirectsApproval ||
            magicLatestRef.current.props.interactionLocked
          )
            return;
          if (
            result._tag === "Success" &&
            assistantTopicSuggested(result.value, props.environmentId)
          )
            intent = "side-chat";
        }
      }
      magicSendRef.current = {
        identity: {
          draftKey: input.draftKey,
          revision: input.revision,
          text: input.text,
          environmentId: input.environmentId,
        },
        attachmentIds: draftAtSend.attachments.map((attachment) => attachment.id),
        followUp: intent,
      };
      await magicSession.submit(input);
    };
    void submit()
      .catch(() => {
        Dialog.alert(
          gt`Send could not be completed`,
          gt`Your draft is still available. Review it and try again.`,
        );
      })
      .finally(() => inFlightThreadIdsRef.current.delete(threadKey));
  };

  const handleDictationSend = (followUp?: ActiveTurnComposerAction) => {
    // Native paste events can precede the render that disables Send.
    if (!canTapSend || nativePasteSubmit.isPending()) return;
    const releaseAfterDictation = nativePasteSubmit.afterDictation(followUp);
    voiceInput.queueSend(() => {
      dictationSendPendingRef.current = true;
      releaseAfterDictation();
    });
  };
  const submitDraft = dictationQueuesSend ? handleDictationSend : handleSend;

  const effectiveMagicEnabled =
    (props.isDraft ? props.magicComposerChoices?.wandOverride : wandOverride) ??
    isMagicComposerOn(magicComposerSettings, props.isDraft ? "new" : "existing");
  const suppressMagicPressRef = useRef(false);
  const wandRef = useRef<import("react-native").ViewInstance>(null);
  const [magicAnchor, setMagicAnchor] = useState<VoicePopupAnchor | null>(null);
  const openMagicDetails = () => {
    wandRef.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      setMagicDetailsOverride(false);
      setMagicAnchor({ x, y, width, height, keyboardWasVisible: Keyboard.isVisible() });
    });
  };
  const showMagicDetails = () => {
    suppressMagicPressRef.current = true;
    openMagicDetails();
  };
  const toggleMagicWand = () => {
    if (suppressMagicPressRef.current) {
      suppressMagicPressRef.current = false;
      return;
    }
    const next = !effectiveMagicEnabled;
    if (props.isDraft) props.onMagicWandOverrideChange?.(next);
    else setWandOverrideState({ draftKey: composerDraftKey, value: next });
  };

  const currentModelOption =
    modelOptions.find(
      (option) =>
        option.selection.instanceId === currentModelSelection.instanceId &&
        option.selection.model === currentModelSelection.model,
    ) ?? null;
  const openSettings = () => {
    openThreadSettings();
  };

  useFocusEffect(() => {
    if (!settingsRoutePresentedRef.current) {
      return;
    }

    settingsRoutePresentedRef.current = false;
    settingsSheetPresentation.onDismissed();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native stack's finishTransitioning event to restore the keyboard after a sheet dismisses
  useEffect(
    () =>
      // The native-stack patch exposes UIKit dismissal completion; restore the keyboard then.
      (navigation as unknown as NavigationWithFinishTransitioning).addListener(
        "finishTransitioning",
        settingsSheetPresentation.onStackTransitionsFinished,
      ),
    [navigation, settingsSheetPresentation.onStackTransitionsFinished],
  );

  // Removable attachments: inside the card, or above the focused one-row composer.
  const editingAttachments = hasEditingAttachments ? (
    <>
      {queuedEdit !== null && queuedEditAttachments.length > 0 ? (
        <Animated.View
          className="px-[14px] pb-2.5 pt-2"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerQueuedEditAttachments
            environmentId={props.environmentId}
            attachments={queuedEditAttachments}
            disabled={isEditorLocked}
            onRemove={queuedEdit.onRemoveExistingAttachment}
          />
        </Animated.View>
      ) : null}
      {stripAttachments.length > 0 || pendingNativeImageCount > 0 ? (
        <Animated.View
          className="px-[14px] pb-2.5 pt-2"
          entering={COMPOSER_ATTACHMENT_ENTERING}
          exiting={FadeOut.duration(120)}
        >
          <ComposerAttachmentStrip
            environmentId={props.environmentId}
            attachments={stripAttachments}
            pendingImageCount={pendingNativeImageCount}
            onRemove={isEditorLocked ? () => undefined : props.onRemoveDraftImage}
            onPressPreview={isEditorLocked ? undefined : onPressPreview}
            onPressVideo={isEditorLocked ? undefined : onPressVideo}
            onPressDocument={
              isEditorLocked
                ? undefined
                : (attachment) =>
                    openDraftDocument({
                      attachmentId: attachment.id,
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                      sizeBytes: attachment.sizeBytes,
                    })
            }
          />
        </Animated.View>
      ) : null}
    </>
  ) : null;

  const modelControl = (
    // Only the expanded label can truncate; shrinking the icon-only control clips the icon.
    <View className={compactEditor.isExpanded && !liteAssistant ? "min-w-0 shrink" : "shrink-0"}>
      <ComposerModelControl
        size={usesLargeControls ? "large" : "regular"}
        modelOption={currentModelOption}
        selection={currentModelSelection}
        provider={selectedProviderStatus}
        reportedSelection={props.reportedModelSelection}
        prompt={draftMessage}
        surfaceColor={composerPanel}
        iconOnly={liteAssistant || !compactEditor.isExpanded}
        showChevron={!liteAssistant}
        onPress={openSettings}
      />
    </View>
  );

  const compactBeforeSend =
    props.compactBeforeSend && !showResumeAction && queuedEdit === null
      ? props.compactBeforeSend
      : null;
  const compactTokens = compactBeforeSend ? formatTokens(compactBeforeSend.tokens) : null;
  const compactControl =
    compactBeforeSend && compactTokens !== null ? (
      <ComposerInlineControl
        size={usesLargeControls ? "large" : "regular"}
        icon="arrow.down.right.and.arrow.up.left"
        label={compactTokens}
        selected={!compactBeforeSend.keepFullHistory}
        showChevron={false}
        disabled={!props.canOperateThread}
        accessibilityLabel={
          compactBeforeSend.keepFullHistory
            ? gt`Next send keeps all ${{ tokens: compactTokens }} tokens of history`
            : gt`Next send compacts ${{ tokens: compactTokens }} tokens of history first`
        }
        accessibilityHint={
          compactBeforeSend.keepFullHistory ? gt`Compacts first` : gt`Keeps the full history`
        }
        onPress={compactBeforeSend.toggleKeepFullHistory}
      />
    ) : null;

  const paddingBottom = (props.bottomInset ?? 0) + THREAD_COMPOSER_BOTTOM_GUTTER;
  const panel = themeColorWithAlpha(composerPanel, 1);
  return (
    <View
      onLayout={(event) => props.onHeightChange?.(event.nativeEvent.layout.height)}
      className="justify-end px-[12px]"
      style={{ paddingTop: COMPOSER_PADDING_TOP, paddingBottom }}
    >
      {Platform.OS === "android" ? (
        <View pointerEvents="none" className="absolute inset-0">
          {/* The conversation fades out beside the pill's rounded top instead of being cut. */}
          <View
            style={{
              height: COMPOSER_FADE_HEIGHT,
              experimental_backgroundImage: `linear-gradient(to bottom, ${themeColorWithAlpha(composerPanel, 0)}, ${panel})`,
            }}
          />
          <View className="flex-1" style={{ backgroundColor: panel }} />
        </View>
      ) : (
        <View
          pointerEvents="none"
          className="absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        />
      )}
      <CompactComposerBar
        isCompact={isCompact}
        drop={props.drop}
        draft={editorText}
        attachmentCount={draftAttachments.length}
        placeholder={editorPlaceholder}
        maxWidth={props.contentMaxWidth}
        onExpand={() => inputRef.current?.focus()}
        stop={
          props.canStopThread
            ? {
                label: independent ? gt`Stop background work` : gt`Stop agent`,
                disabled: !props.canOperateThread,
                onPress: props.onStopThread,
              }
            : null
        }
      >
        {props.draftControls}
        {props.assistantWork ? (
          <AssistantActivity
            environmentId={props.environmentId}
            work={props.assistantWork}
            onStop={props.onStopThread}
            disabled={!props.canOperateThread}
          />
        ) : independent && props.canStopThread && !dictationOwnsSend ? (
          <View className="min-h-11 flex-row items-center gap-2 px-3">
            <View className="size-2 rounded-full bg-primary" />
            <Text className="flex-1 text-sm text-foreground-muted">
              {gt`Working in the background`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Stop background work`}
              className="min-h-11 min-w-11 items-center justify-center active:opacity-70"
              disabled={!props.canOperateThread}
              onPress={props.onStopThread}
            >
              <Text className="font-t3-medium text-sm text-danger-foreground">{gt`Stop`}</Text>
            </Pressable>
          </View>
        ) : null}
        {showsCommandMenu || showDictationLevel ? (
          <ComposerPopoverAnchor passthrough={!showsCommandMenu}>
            <Animated.View
              className="gap-2"
              style={showsCommandMenu ? props.commandMenuStyle : undefined}
            >
              {showsCommandMenu && composerMenu.trigger ? (
                <ComposerCommandPopover
                  items={composerMenu.items}
                  triggerKind={composerMenu.trigger.kind}
                  isLoading={composerMenu.isLoading}
                  error={composerMenu.error}
                  onSelect={async (item) => {
                    if (
                      !showDictationLevel &&
                      voiceInput.dictationEdit.idFor(draftMessage) === undefined
                    ) {
                      composerMenu.onSelect(item);
                      return;
                    }
                    const generation = readResetGeneration();
                    const stillOnSourcePage = watchShownPage();
                    const flushed = await inputRef.current?.flushPendingInput();
                    if (
                      !flushed ||
                      !stillOnSourcePage() ||
                      !inputRef.current ||
                      !ownsActiveDraft() ||
                      !voiceInput.canApplySuggestion() ||
                      inFlightThreadIdsRef.current.has(composerOwnerKey) ||
                      generation !== readResetGeneration()
                    )
                      return;
                    composerMenu.onSelect(item, captureComposerDraftInsertion(composerDraftKey));
                  }}
                />
              ) : null}
              {showDictationLevel ? (
                <ComposerDictationLevelPill audioLevels={voiceInput.audioLevels} />
              ) : null}
            </Animated.View>
          </ComposerPopoverAnchor>
        ) : null}

        {selectedProviderStatus?.compatibilityAdvisory?.message &&
        (selectedProviderStatus.compatibilityAdvisory.status === "unsupported" ||
          selectedProviderStatus.compatibilityAdvisory.status === "broken") ? (
          <Text
            accessibilityRole={
              selectedProviderStatus.compatibilityAdvisory.status === "broken" ? "alert" : undefined
            }
            accessibilityLiveRegion={
              selectedProviderStatus.compatibilityAdvisory.status === "broken"
                ? "assertive"
                : "polite"
            }
            className={
              selectedProviderStatus.compatibilityAdvisory.status === "broken"
                ? "bg-danger px-3 py-2 text-xs text-danger-foreground"
                : "px-3 py-2 text-xs text-foreground"
            }
          >
            {selectedProviderStatus.compatibilityAdvisory.message}
          </Text>
        ) : null}
        {/* The menu owns the popover. Let silence wait, but keep other errors dismissible. */}
        {dictationError && !showsCommandMenu ? (
          <ComposerPopoverAnchor passthrough={voiceInput.state.errorCode === "no-speech"}>
            {dictationError}
          </ComposerPopoverAnchor>
        ) : null}
        {modelUnavailable ? (
          <Button
            label={gt`Model unavailable. Open model settings.`}
            tone="text"
            onPress={openSettings}
          />
        ) : null}

        {voiceInput.keptRecording && voiceInput.state.phase !== "error" ? (
          <KeptRecordingNotice
            recording={voiceInput.keptRecording}
            rawAudio={acceptsAudio && rawAudioEnabled === true}
            disabled={composerLocked || voiceInput.isBusy || !voiceInput.isAvailable}
            onUse={() => {
              if (voiceInput.keptRecording) voiceInput.takeKeptRecording(voiceInput.keptRecording);
            }}
          />
        ) : null}
        {voiceInput.paused && isRecordingDictation ? (
          <Text
            accessibilityLiveRegion="polite"
            className="mb-1 px-3 text-xs text-foreground-muted"
          >
            {gt`Paused while a call uses the microphone. Dictation goes on after the call.`}
          </Text>
        ) : null}
        {(voiceInput.captionUnavailable || voiceInput.reconnecting) && isRecordingDictation ? (
          <Text
            accessibilityLiveRegion="polite"
            className="mb-1 px-3 text-xs text-foreground-muted"
          >
            {gt`Live transcription is unavailable. Audio is still recording.`}
          </Text>
        ) : null}
        {voiceInput.heldPreview ? (
          <View className="mx-2 mb-2 rounded-xl bg-subtle px-3 py-2">
            <Text className="text-xs text-foreground-muted">{gt`Live preview · Inserted when you stop`}</Text>
            <Text
              className="text-sm text-foreground"
              style={{ writingDirection: "auto" }}
              numberOfLines={3}
              ellipsizeMode="head"
            >
              {voiceInput.heldPreview.slice(-300)}
            </Text>
          </View>
        ) : null}
        {voiceInput.correctionState ? (
          <ComposerCorrectionBar
            key={voiceInput.correctionPreview?.id ?? voiceInput.correctionState}
            state={voiceInput.correctionState}
            preview={voiceInput.correctionPreview}
            onUndo={voiceInput.undoCorrection}
            onDismiss={voiceInput.dismissCorrection}
          />
        ) : null}

        <ComposerSurface
          animateLayout={false}
          style={{
            borderRadius: usesLargeControls ? 31 : 27,
            borderCurve: "circular",
            overflow: "hidden",
            paddingVertical: surfacePaddingVertical,
          }}
        >
          {showsCommandMenu ? dictationError : null}
          <GeminiLiveCallPanel
            call={geminiLive}
            onOpenLiveSettings={() => openSettingsPage("SettingsGeminiLive")}
          />
          {showAttachmentStrip ? editingAttachments : null}
          {attachmentBlockReason !== null ? (
            <View className="flex-row items-center gap-1.5 px-4 py-1.5">
              <SymbolView
                name="exclamationmark.triangle"
                size={13}
                tintColorClassName="accent-warning-foreground"
                type="monochrome"
              />
              <Text
                accessibilityRole="alert"
                className="min-w-0 flex-1 text-xs text-warning-foreground"
              >
                {attachmentBlockReason}
              </Text>
            </View>
          ) : null}
          {(() => {
            const review =
              magicSnapshot.delivery?.review ??
              (magicSnapshot.outcome?._tag === "review" ? magicSnapshot.outcome : undefined);
            const actions = magicDisplay.actions;
            const currentText = draftMessage;
            const sendOutcome =
              magicSnapshot.outcome?._tag === "send-here" ? magicSnapshot.outcome : undefined;
            const receipt = magicSnapshot.sendReceipt;
            const pendingAssessment =
              magicSnapshot.finalState._tag === "assessing" &&
              magicSnapshot.finalState.draftKey === composerDraftKey &&
              magicSnapshot.owner?.environmentId === props.environmentId;
            const retryOutcome =
              magicSnapshot.outcome?._tag === "retry" ? magicSnapshot.outcome : undefined;
            let identity: MagicComposerSessionIdentity | undefined;
            if (review) {
              identity = {
                draftKey: review.draftKey,
                revision: review.revision,
                text: review.text,
                environmentId: review.environmentId,
              };
            } else if (
              receipt &&
              receipt.draftKey === composerDraftKey &&
              receipt.environmentId === props.environmentId &&
              receipt.status === "retry" &&
              sendOutcome?.text === currentText
            ) {
              identity = {
                draftKey: receipt.draftKey,
                revision: receipt.revision,
                text: sendOutcome.text,
                environmentId: receipt.environmentId,
              };
            } else if (
              retryOutcome &&
              magicSnapshot.finalState._tag === "retry" &&
              magicSnapshot.finalState.draftKey === composerDraftKey &&
              magicSnapshot.owner?.environmentId === props.environmentId &&
              retryOutcome.text === currentText
            ) {
              identity = {
                draftKey: magicSnapshot.finalState.draftKey,
                revision: magicSnapshot.finalState.revision,
                text: retryOutcome.text,
                environmentId: props.environmentId,
              };
            }
            if (
              !review &&
              !pendingAssessment &&
              !actions.retryAssessment &&
              !actions.retrySendHere &&
              !actions.retryNotSent &&
              !actions.refreshStatus &&
              !actions.sendHere &&
              !actions.undo &&
              !actions.cancel
            )
              return null;
            const mixed =
              review !== undefined &&
              review.tasks.some((task) => task.relation === "independent") &&
              review.tasks.some((task) => task.relation !== "independent");
            const autoHolding =
              magicSnapshot.status === "holding" && magicSnapshot.undoUntil !== undefined;
            return (
              <MagicRouteCard
                tasks={review?.tasks ?? []}
                auto={autoHolding}
                needsConfirmation={review?.needsConfirmation ?? true}
                canRoute={
                  review !== undefined &&
                  magicSnapshot.status === "review" &&
                  review.assessment?.prepared !== undefined &&
                  review.tasks.length > 0
                }
                status={magicSnapshot.status}
                reason={magicDisplay.reason}
                rewrite={magicRewriteNote(review?.assessment, messages)}
                busy={magicSnapshot.status === "sending" || magicSnapshot.status === "assessing"}
                hasRemainder={
                  magicSnapshot.remainingText.length > 0 ||
                  (magicSnapshot.delivery?.unsentText.length ?? 0) > 0 ||
                  (magicSnapshot.delivery?.unresolvedText.length ?? 0) > 0
                }
                onRoute={() => {
                  if (review) {
                    void magicSession.confirm().then((outcome) => {
                      if (outcome) consumeAcceptedMagicText(outcome);
                    });
                  }
                }}
                onIndependent={
                  mixed
                    ? () => {
                        void magicSession.confirmIndependent().then((outcome) => {
                          if (outcome) consumeAcceptedMagicText(outcome);
                        });
                      }
                    : undefined
                }
                onUndo={
                  actions.undo && identity
                    ? () => {
                        void magicSession.undo(identity);
                      }
                    : undefined
                }
                undoAction={magicDisplay.undoAction}
                onSendHere={
                  actions.sendHere && (identity || pendingAssessment)
                    ? () => {
                        if (identity) {
                          void magicSession.sendHere(identity);
                        } else {
                          sendPendingAssessmentHere();
                        }
                      }
                    : undefined
                }
                onCancel={actions.cancel ? () => magicSession.cancel() : undefined}
                onRetryAssessment={actions.retryAssessment ? retryMagicAssessment : undefined}
                onRetrySendHere={
                  actions.retrySendHere && identity
                    ? () => void magicSession.retrySendHere(identity)
                    : undefined
                }
                onRetry={
                  actions.retryNotSent
                    ? () => {
                        void magicSession.retry().then((outcome) => {
                          if (outcome) consumeAcceptedMagicText(outcome);
                        });
                      }
                    : undefined
                }
                onRefresh={
                  actions.refreshStatus ? () => void magicSession.refreshStatus() : undefined
                }
              />
            );
          })()}
          {magicDetailsOpen ? (
            <View className="mx-4 mb-2 rounded-xl bg-grouped-card px-4 py-3">
              <View className="mb-2 flex-row items-center justify-between">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Magic Composer details</T>
                </Text>
                <Button
                  label={gt`Close details`}
                  size="compact"
                  tone="text"
                  onPress={() => setMagicDetailsOverride(false)}
                />
              </View>
              <ScrollView className="max-h-80" nestedScrollEnabled>
                <Text className="mb-2 text-xs text-foreground-muted">
                  {gt`Current status: ${{ status: messages(magicDisplay.label) }}`}
                  {magicSnapshot.status === "holding" && magicSnapshot.undoUntil !== undefined
                    ? ` · ${gt`Undo available for ${{ seconds: undoSeconds }} seconds`}`
                    : ""}
                </Text>
                {idleMagicPreview?.status === "checking" ? (
                  <Text className="mb-2 text-xs text-foreground-muted">
                    {gt`Checking draft preview…`}
                  </Text>
                ) : null}
                {idleMagicPreview?.status === "error" ? (
                  <>
                    <Text className="mb-1 text-xs text-foreground-muted">
                      {gt`Preview unavailable`}
                    </Text>
                    {idleMagicPreview.error ? (
                      <Text className="mb-2 text-xs text-foreground-muted">
                        {idleMagicPreview.error}
                      </Text>
                    ) : null}
                  </>
                ) : null}
                {idleMagicPreviewResult ? (
                  <View className="mb-2 gap-1">
                    <Text className="text-xs font-t3-medium text-foreground">
                      {gt`Live preview: nothing has been sent yet`}
                    </Text>
                    {idleMagicPreviewResult.disposition ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt`Disposition: ${{ disposition: idleMagicPreviewResult.disposition }}`}
                      </Text>
                    ) : null}
                    {idleMagicPreviewResult.reason ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt`Reason: ${{ reason: magicComposerReason(idleMagicPreviewResult.reason, messages) }}`}
                      </Text>
                    ) : null}
                    {idleMagicPreviewResult.confidence !== undefined ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt`Confidence: ${{ confidence: idleMagicPreviewResult.confidence }}`}
                      </Text>
                    ) : null}
                    <Text className="text-xs text-foreground-muted">
                      {gt`${{ latency: idleMagicPreviewResult.latencyMs }} ms`}
                    </Text>
                    {idleMagicPreviewResult.rulesRevision ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt`Rules: ${{ revision: idleMagicPreviewResult.rulesRevision.length <= 8 ? idleMagicPreviewResult.rulesRevision : idleMagicPreviewResult.rulesRevision.slice(0, 8) }}`}
                      </Text>
                    ) : null}
                    {(idleMagicPreviewResult.decisions ?? []).map((decision) => (
                      <View
                        key={`${decision.stage}:${decision.participant ?? "engine"}:${decision.model ?? decision.engine ?? "engine"}:${decision.latencyMs}`}
                        className="gap-0.5"
                      >
                        <Text className="text-xs text-foreground-muted">
                          {gt`${{ stage: decision.stage }}: ${{ participant: decision.participant ?? "engine" }} · ${{ model: decision.model ?? decision.engine ?? "engine" }}`}
                        </Text>
                        {(decision.choices ?? []).map((choice) => (
                          <Text
                            key={`${decision.stage}:${choice.question}:${choice.selected}:${choice.options.join("|")}`}
                            className="text-2xs text-foreground-muted"
                          >
                            {gt`${{ question: choice.question }}: ${{ selected: choice.selected }} (${{ options: choice.options.join(", ") }})`}
                          </Text>
                        ))}
                      </View>
                    ))}
                    {(idleMagicPreviewResult.tasks ?? []).map((task) => {
                      const destination = task.destination;
                      const where =
                        destination._tag === "here"
                          ? gt`Stays here`
                          : destination._tag === "thread"
                            ? destination.title
                              ? gt`To "${{ title: destination.title }}"`
                              : gt`To existing thread`
                            : destination._tag === "fork"
                              ? gt`Fork of this thread`
                              : destination._tag === "sideChat"
                                ? gt`Side chat of this thread`
                                : gt`New thread`;
                      return (
                        <View key={task.id} className="gap-0.5">
                          <Text className="text-xs text-foreground-muted">
                            {where}
                            {` · ${task.title}`}
                            {task.modelSelection ? ` · ${task.modelSelection.model}` : ""}
                          </Text>
                          {task.workspaceStrategy !== undefined ||
                          (task.dependsOn !== undefined && task.dependsOn.length > 0) ? (
                            <Text className="text-2xs text-foreground-muted">
                              {task.workspaceStrategy !== undefined
                                ? task.workspaceStrategy.type
                                : ""}
                              {task.workspaceStrategy !== undefined &&
                              task.dependsOn !== undefined &&
                              task.dependsOn.length > 0
                                ? " · "
                                : ""}
                              {task.dependsOn !== undefined && task.dependsOn.length > 0
                                ? gt`Depends on ${{ ids: task.dependsOn.join(", ") }}`
                                : ""}
                            </Text>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {magicSnapshot.status === "idle" &&
                idleMagicPreview === undefined &&
                draftMessage.trim().length === 0 ? (
                  <Text className="mb-2 text-xs text-foreground-muted">
                    {gt`Type a prompt to see where Magic Composer would send it.`}
                  </Text>
                ) : null}
                {idleMagicPreviewResult
                  ? null
                  : (() => {
                      const holdAssessment =
                        magicSnapshot.outcome?._tag === "retry"
                          ? magicSnapshot.outcome.assessment
                          : undefined;
                      const disposition = magicDisplay.disposition ?? holdAssessment?.disposition;
                      const rulesRevision =
                        magicDisplay.rulesRevision ?? holdAssessment?.rulesRevision;
                      const decisions =
                        magicDisplay.decisions.length > 0
                          ? magicDisplay.decisions
                          : (holdAssessment?.decisions ?? []);
                      return (
                        <>
                          {disposition ? (
                            <Text className="mb-1 text-xs text-foreground-muted">
                              {gt`Disposition: ${{ disposition }}`}
                            </Text>
                          ) : null}
                          {rulesRevision ? (
                            <Text className="mb-1 text-xs text-foreground-muted">
                              {gt`Rules: ${{ revision: rulesRevision.length <= 8 ? rulesRevision : rulesRevision.slice(0, 8) }}`}
                            </Text>
                          ) : null}
                          {(() => {
                            const stageCounts = new Map<string, number>();
                            return decisions.map((decision) => {
                              const occurrence = (stageCounts.get(decision.stage) ?? 0) + 1;
                              stageCounts.set(decision.stage, occurrence);
                              return (
                                <View
                                  key={`${decision.stage}:${occurrence}`}
                                  className="mb-1 gap-0.5"
                                >
                                  <Text className="text-xs text-foreground-muted">
                                    {gt`${{ stage: decision.stage }}: ${{ participant: decision.participant ?? "engine" }} · ${{ model: decision.model ?? decision.engine ?? "engine" }}`}
                                    {decision.latencyMs !== undefined
                                      ? ` · ${gt`${{ latency: decision.latencyMs }} ms`}`
                                      : ""}
                                    {` · ${gt`${{ questions: decision.questionCount }} questions, ${{ options: decision.optionCount }} options`}`}
                                  </Text>
                                  {(decision.choices ?? []).map((choice) => (
                                    <Text
                                      key={`${decision.stage}:${choice.question}:${choice.selected}:${choice.options.join("|")}`}
                                      className="text-2xs text-foreground-muted"
                                    >
                                      {gt`${{ question: choice.question }}: ${{ selected: choice.selected }} (${{ options: choice.options.join(", ") }})`}
                                    </Text>
                                  ))}
                                </View>
                              );
                            });
                          })()}
                        </>
                      );
                    })()}
                {magicKeptHere ? (
                  <Text className="mb-2 text-xs text-foreground-muted">
                    {gt`The decision kept this request here as one message`}
                  </Text>
                ) : null}
                {currentMagicSendReceipt
                  ? (() => {
                      const receipt = currentMagicSendReceipt;
                      return (
                        <Text className="mb-2 text-xs text-foreground-muted">
                          {receipt.status === "handed-off"
                            ? gt`Handed off; the provider may still be working`
                            : gt`Send status: ${{ status: receipt.status }}`}
                        </Text>
                      );
                    })()
                  : null}
                {detailsDisplay.alternatives.map((alternative, index) => (
                  <Text
                    key={`${alternative.modelSelection.instanceId}:${alternative.modelSelection.model}`}
                    className="mb-1 text-xs text-foreground-muted"
                  >
                    {gt`Alternative ${{ number: index + 1 }}: ${{ model: alternative.modelSelection.model }} (${{ percent: Math.round(alternative.probability * 100) }}%)`}
                  </Text>
                ))}
                {magicSnapshot.events.map((event) => (
                  <Text
                    key={`${event.stage}:${event.receivedAt}`}
                    className="mb-1 text-xs text-foreground-muted"
                  >
                    {gt`${{ stage: event.stage }}: ${{ state: event.state }}`}
                    {event.elapsedMs !== undefined
                      ? gt`${{ latency: Math.round(event.elapsedMs) }} ms`
                      : ""}
                  </Text>
                ))}
                {magicSnapshot.delivery?.receipts.map((receipt) => (
                  <Text
                    key={`receipt:${receipt.taskId}`}
                    className="mb-1 text-xs text-foreground-muted"
                  >
                    {gt`Task ${{ id: receipt.taskId }}: ${{ status: receipt.status }}`}
                    {receipt.reason ? ` · ${gt`The server returned a reason`}` : ""}
                  </Text>
                ))}
                {sameDraftDetachedDelivery?.receipts.map((receipt) => (
                  <Text
                    key={`detached:${receipt.taskId}`}
                    className="mb-1 text-xs text-foreground-muted"
                  >
                    {gt`Previous task ${{ id: receipt.taskId }}: ${{ status: receipt.status }}`}
                  </Text>
                ))}
                {sameDraftDetachedDelivery?.unsentText.length ? (
                  <Text className="mb-1 text-xs text-foreground-muted">
                    {gt`${{ count: sameDraftDetachedDelivery.unsentText.length }} previous parts were not sent`}
                  </Text>
                ) : null}
                {magicSnapshot.detachedRemainingText.length > 0 ? (
                  <Text className="mb-1 text-xs text-foreground-muted">
                    {gt`${{ count: magicSnapshot.detachedRemainingText.length }} previous parts are still held`}
                  </Text>
                ) : null}
                {sameDraftDetachedDelivery?.receipts.some(
                  (receipt) => receipt.status === "unresolved",
                ) ? (
                  <View className="mt-2">
                    <Text className="mb-1 text-xs text-foreground-muted">
                      <T>A previous send still has an unknown status.</T>
                    </Text>
                    <Button
                      label={gt`Check previous send status`}
                      size="compact"
                      tone="text"
                      onPress={() => void magicSession.refreshDetachedStatus()}
                    />
                  </View>
                ) : null}
              </ScrollView>
            </View>
          ) : null}
          <View
            onLayout={(event) => {
              compactEditor.onRowLayout(event);
              setCompactRowWidth(event.nativeEvent.layout.width);
            }}
          >
            <View className="flex-row items-end">
              <ComposerAttachmentButton
                key={composerDraftKey}
                existingCount={draftAttachments.length + queuedEditAttachments.length}
                liveComposer
                size={usesLargeControls ? "large" : "regular"}
                disabled={isEditorLocked}
                supportsFiles={
                  props.serverConfig?.environment.capabilities.fileAttachments !== undefined
                }
                onPickMedia={props.onPickDraftMedia}
                onPickFiles={props.onPickDraftFiles}
                {...(canAddSecret
                  ? {
                      onAddSecret: () =>
                        openAddSecret(captureComposerDraftInsertion(composerDraftKey)),
                    }
                  : {})}
                {...(supportsSavedPrompts(props.serverConfig)
                  ? { onOpenPrompts: openPrompts }
                  : {})}
              />
              {pickingPrompt ? (
                <ComposerPromptsSheet
                  environmentId={props.environmentId}
                  onInsert={insertPrompt}
                  onClose={() => setPickingPrompt(null)}
                />
              ) : null}
              {addingSecret ? (
                <ComposerAddSecretSheet
                  environmentId={props.environmentId}
                  threadId={props.selectedThread.id}
                  takenNames={addingSecret.takenNames}
                  onAdded={insertSecretReference}
                  onClose={() => setAddingSecret(null)}
                />
              ) : null}
              <Animated.View
                ref={rowRef}
                className="min-w-0 flex-1"
                onLayout={compactEditor.onEditorLayout}
                style={[
                  {
                    minWidth:
                      compactEditor.isExpanded ||
                      stripAttachments.length > 0 ||
                      compactControl !== null
                        ? 0
                        : INLINE_EDITOR_MIN_WIDTH,
                  },
                  compactEditor.containerStyle,
                  compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                ]}
              ></Animated.View>
              {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
              <Animated.View style={compactEditor.editorStyle}>
                <ComposerEditor
                  hidden={props.hidden}
                  draftKey={composerDraftKey}
                  environmentId={props.environmentId}
                  onOpenMention={(path) => {
                    Keyboard.dismiss();
                    if (props.isDraft) {
                      navigation.navigate("NewTaskFile", {
                        environmentId: String(props.environmentId),
                        cwd: props.projectCwd ?? undefined,
                        path: fileRoutePathSegments(path),
                      });
                    } else {
                      navigation.navigate("ThreadFile", {
                        environmentId: String(props.environmentId),
                        threadId: String(props.selectedThread.id),
                        path: fileRoutePathSegments(path),
                      });
                    }
                  }}
                  onOpenAttachment={openDraftDocument}
                  chipsInert={!isExpanded}
                  onInertChipPress={() => inputRef.current?.focus()}
                  ref={inputRef}
                  multiline
                  value={editorText}
                  // The save uses a draft snapshot; further typing would be discarded on success.
                  readOnly={isEditorLocked}
                  onContextPasteStart={nativePasteSubmit.beginContextPaste}
                  acceptPendingContextPaste={voiceInput.sendPending && !composerLocked}
                  skills={composerMenu.skills}
                  selection={composerMenu.selection}
                  dictationEdit={voiceInput.dictationEdit}
                  onChangeText={(text) => {
                    perfProbe?.key();
                    // Native readOnly blocks new input. Events already accepted before a queued send still belong to this draft.
                    if (composerLocked || !ownsActiveDraft()) return;
                    if (caption) {
                      if (text === editorText) return;
                      voiceInput.editCaption();
                      mobileTranscripts.edited(props.environmentId, draftAttachments);
                    }
                    // Mobile has no Tab key; a leading space has no other use in an empty draft.
                    if (offeredPromptSuggestion !== null && (text === " " || text === "\u3000")) {
                      const end = offeredPromptSuggestion.length;
                      changeDraftMessage(offeredPromptSuggestion);
                      // The typed space's caret is reported next and would be paired with the suggestion.
                      acceptedSuggestionRef.current = offeredPromptSuggestion;
                      // UIKit places its caret after the typed space once this edit returns.
                      requestAnimationFrame(() =>
                        inputRef.current?.setSelection({ start: end, end }),
                      );
                      return;
                    }
                    const previous = getComposerDraftSnapshot(composerDraftKey).text;
                    changeDraftMessage(text);
                    offerToSecurePastedKeys(previous, text);
                  }}
                  onSelectionChange={(selection) => {
                    const accepted = acceptedSuggestionRef.current;
                    acceptedSuggestionRef.current = null;
                    if (accepted === null) {
                      composerMenu.onSelectionChange(selection);
                      return;
                    }
                    const caret = { start: accepted.length, end: accepted.length };
                    rememberComposerDraftSelection(composerDraftKey, accepted, caret);
                    composerMenu.onSelectionChange(caret);
                  }}
                  onPasteImages={(uris) => {
                    if (isEditorLocked) return;
                    void nativePasteSubmit.pasteImages(uris);
                  }}
                  onPasteImagesPending={nativePasteSubmit.imagesPending}
                  onPasteText={(paste) => {
                    if (composerLocked || !ownsActiveDraft()) return;
                    const insertPaste = () => {
                      const insertion = replaceTextSelection({
                        value: paste.value,
                        selection: paste.selection,
                        text: paste.text,
                      });
                      const selection = { start: insertion.cursor, end: insertion.cursor };
                      changeDraftMessage(insertion.value);
                      composerMenu.onSelectionChange(selection);
                    };
                    const capabilities = props.serverConfig?.environment.capabilities;
                    const advertisedMax = capabilities?.fileAttachments?.maxUploadBytes;
                    const maxBytes =
                      advertisedMax === undefined
                        ? null
                        : clampFileAttachmentUploadBytes(advertisedMax);
                    const wouldExceedInputLimit =
                      paste.value.length -
                        Math.max(0, paste.selection.end - paste.selection.start) +
                        paste.text.length >
                      PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
                    const retained = getComposerDraftAfterSelection(composerDraftKey, {
                      text: paste.value,
                      ...paste.selection,
                    });
                    const keptCount =
                      queuedEdit === null
                        ? 0
                        : keptQueuedEditAttachments(queuedEdit.edit, retained.context).length;
                    const canAttach =
                      maxBytes !== null &&
                      retained.attachments.length + keptCount <
                        PROVIDER_SEND_TURN_MAX_ATTACHMENTS &&
                      new TextEncoder().encode(paste.text).byteLength <= maxBytes;
                    if (
                      pastedTextDisposition({
                        text: paste.text,
                        wouldExceedInputLimit,
                        canAttach: true,
                      }) === "attachment"
                    ) {
                      if (!canAttach && !wouldExceedInputLimit) {
                        insertPaste();
                        return;
                      }
                      const finish = nativePasteSubmit.beginTextPaste();
                      if (canAttach) {
                        void props.onNativePasteText(paste).then(finish, () => finish(false));
                      } else {
                        finish(false);
                        Dialog.alert(
                          gt`Pasted text is too large for this message`,
                          gt`Remove some text or an attachment, then paste again.`,
                        );
                      }
                      return;
                    }
                    insertPaste();
                  }}
                  placeholder={editorPlaceholder}
                  placeholderHint={editorPlaceholderHint}
                  onFocus={handleFocus}
                  onBlur={handleBlur}
                  onSubmit={(alternate) =>
                    void submitDraft(
                      alternate && sendPresentation.alternate !== null
                        ? sendPresentation.alternate
                        : undefined,
                    )
                  }
                  submitTitle={sendPresentation.label}
                  alternateSubmitTitle={
                    sendPresentation.alternate === null
                      ? sendPresentation.label
                      : messages(FOLLOW_UP_ACTION_LABEL[sendPresentation.alternate])
                  }
                  {...compactEditor.editorProps}
                  textStyle={{
                    ...bodyText,
                    color: foregroundColor,
                  }}
                />
              </Animated.View>
              {!showAttachmentStrip && stripAttachments.length > 0 ? (
                <View className="h-[44px] shrink-0 flex-row items-center gap-1 pl-1">
                  {stripAttachments.slice(0, compactAttachmentLimit).map((attachment) => (
                    <ComposerAttachmentThumbnail
                      environmentId={props.environmentId}
                      key={attachment.id}
                      attachment={attachment}
                      size={30}
                      borderRadius={8}
                      compact
                      onPressPreview={isEditorLocked ? undefined : onPressPreview}
                      onPressVideo={isEditorLocked ? undefined : onPressVideo}
                    />
                  ))}
                  {stripAttachments.length > compactAttachmentLimit ? (
                    <View className="size-[30px] items-center justify-center rounded-lg bg-subtle-strong">
                      <Text className="text-foreground-muted text-2xs font-t3-bold">
                        +{stripAttachments.length - compactAttachmentLimit}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
              <View
                className="min-w-0 shrink flex-row items-center"
                style={
                  compactEditor.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                }
              >
                <Animated.View
                  key={compactEditor.isExpanded ? "expanded" : "compact"}
                  className="min-w-0 shrink flex-row items-center"
                  entering={compactEditor.toolbarControlsEntering}
                >
                  {compactControl}
                  {!inbox || isExpanded || hasContent ? modelControl : null}
                </Animated.View>
                {!isGeminiLiveIdle ||
                (!liteAssistant && props.canOperateThread && !isDictationActive) ? (
                  <GeminiLiveComposerControl
                    call={geminiLive}
                    owner={{
                      key: liveCallKey,
                      title: props.selectedThread.title || gt`Untitled thread`,
                      environmentId: props.environmentId,
                      open: openLiveCall,
                    }}
                    options={() => ({
                      thread: props.selectedThread.title,
                      threadId: props.selectedThread.id,
                      visibleThread: props.readLiveThread && (props.readLiveThread() ?? []),
                      readVisibleThread: props.readLiveThread,
                      threadFeed: props.liveThreadFeed,
                      onSendMessage: props.onLiveMessage,
                      onStopThread: props.onLiveStop,
                      queue: props.onLiveQueue,
                      uiActions: props.onLiveUi,
                    })}
                    size={usesLargeControls ? "large" : "regular"}
                    disabled={isSubmissionLocked || voiceInput.busyElsewhere}
                  />
                ) : null}
                {isGeminiLiveIdle ? (
                  <ComposerDictationButton
                    size={usesLargeControls ? "large" : "regular"}
                    state={voiceInput.state}
                    statusLabel={voicePresentation.statusLabel}
                    {...(acceptsAudio ? { rawAudio: rawAudioEnabled === true } : {})}
                    isAvailable={voiceInput.isAvailable}
                    disabled={isSubmissionLocked || geminiLive.running}
                    onStart={startVoiceInput}
                    onQuietStart={
                      !draftMessage &&
                      !hasEditingAttachments &&
                      !queuedEdit &&
                      canSendAfterDictation &&
                      !voiceInput.isBusy &&
                      props.connectionState === "connected"
                        ? () => voiceInput.startAndSend((text) => handleSend(undefined, text))
                        : undefined
                    }
                    onStop={voiceInput.stop}
                    onCancel={voiceInput.cancel}
                  />
                ) : null}
                {inbox && props.assistantCall ? (
                  <View className={showAssistantCall ? "shrink-0" : "hidden"}>
                    {props.assistantCall}
                  </View>
                ) : null}
                {showAssistantCall ||
                (showStopAction &&
                  props.assistantWork &&
                  !dictationOwnsSend) ? null : showStopAction &&
                  independent &&
                  !dictationOwnsSend ? (
                  <ComposerActionButton
                    size={usesLargeControls ? "large" : "regular"}
                    accessibilityLabel={gt`Ask another question`}
                    icon="square.and.pencil"
                    variant="primary"
                    disabled={isEditorLocked}
                    onPress={() => inputRef.current?.focus()}
                  />
                ) : showStopAction && !dictationOwnsSend ? (
                  <ComposerActionButton
                    size={usesLargeControls ? "large" : "regular"}
                    accessibilityLabel={gt`Stop agent`}
                    icon="stop.fill"
                    variant="danger"
                    disabled={!props.canOperateThread}
                    onPress={props.onStopThread}
                  />
                ) : showResumeAction && !dictationOwnsSend ? (
                  <ComposerActionButton
                    size={usesLargeControls ? "large" : "regular"}
                    accessibilityLabel={gt`Resume thread`}
                    icon="play"
                    disabled={!props.canOperateThread || resumingQueue}
                    onPress={() => void handleResumeQueue()}
                  />
                ) : (
                  <>
                    {magicAnchor ? (
                      <MagicComposerQuickConfig
                        environmentId={props.environmentId}
                        mc={magicComposerSettings}
                        hasOwnRules={magicSettings !== props.serverConfig?.settings}
                        scope={
                          props.serverConfig?.environment.capabilities.magicComposerScopes !== true
                            ? undefined
                            : props.isDraft
                              ? `project:${props.selectedThread.projectId}`
                              : `thread:${props.selectedThread.id}`
                        }
                        anchor={magicAnchor}
                        onClose={() => setMagicAnchor(null)}
                        onDetails={() => setMagicDetailsOverride(true)}
                        onOpenCanvas={() => {
                          (navigation as { navigate: (name: string) => void }).navigate(
                            "SettingsMagicComposer",
                          );
                        }}
                      />
                    ) : null}
                    <Pressable
                      ref={wandRef}
                      collapsable={false}
                      accessibilityRole="button"
                      accessibilityLabel={
                        effectiveMagicEnabled ? gt`Magic Composer on` : gt`Magic Composer off`
                      }
                      accessibilityHint={gt`Tap to switch for this draft. Hold or use accessibility actions for details.`}
                      accessibilityState={{ selected: effectiveMagicEnabled }}
                      accessibilityActions={[
                        { name: "magicDetails", label: gt`Show Magic Composer details` },
                      ]}
                      className="size-11 items-center justify-center rounded-full active:opacity-70"
                      onAccessibilityAction={(event) => {
                        if (event.nativeEvent.actionName === "magicDetails") openMagicDetails();
                      }}
                      onLongPress={showMagicDetails}
                      onPress={toggleMagicWand}
                      onPressOut={() => {
                        suppressMagicPressRef.current = false;
                      }}
                    >
                      <SymbolView
                        name="wand.and.stars"
                        size={20}
                        tintColor={
                          effectiveMagicEnabled ? colors["--color-primary"] : foregroundColor
                        }
                      />
                    </Pressable>
                    <SendActionButton
                      size={usesLargeControls ? "large" : "regular"}
                      accessibilityLabel={sendBlockedReason ?? sendLabel}
                      presentation={sendPresentation}
                      disabled={!canTapSend}
                      onSend={submitDraft}
                    />
                  </>
                )}
              </View>
            </View>
          </View>
        </ComposerSurface>

        {props.connectionState === "connected" && operateDenied ? (
          <Text className="pt-2 text-xs text-foreground-muted">
            <T>This connection cannot control this task. You can still edit your draft.</T>
          </Text>
        ) : null}
      </CompactComposerBar>
      <VideoPreviewModal source={previewVideo} onRequestClose={closePreview} />
      <FilePreviewModal source={previewFile} onRequestClose={closePreview} />
    </View>
  );
};
