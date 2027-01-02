import type { AssistantExplainTarget } from "@t3tools/client-runtime/assistant-explain";
import { splitAssistantChoices } from "@t3tools/shared/assistantChoices";
import {
  buildExplainPrompt,
  linkifyAssistantConceptsMarkdown,
  parseConceptHref,
} from "@t3tools/shared/assistantConcepts";
import { AssistantChoicesCard } from "./AssistantChoicesCard";
import { AssistantExplainBubble } from "./AssistantExplainBubble";
import { useStartSideChat } from "./useStartSideChat";
import { uuidv4 } from "../../lib/uuid";
import { useChatImages } from "./useChatImages";
import {
  liveThreadItemActions,
  setThreadFolds,
  shownThreadItems,
} from "@t3tools/client-runtime/voice-input";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useLiveScreenActions, useLiveConfirmation } from "../voice-input/useLiveScreenActions";
import {
  LiveMessage,
  useLiveItemControls,
  useLiveMessageControl,
} from "../voice-input/useLiveItemControls";
import { usePanGesture, GestureDetector } from "react-native-gesture-handler";
import {
  assistantDisclosure,
  useAssistantHistory,
  type AssistantFoldControl,
} from "./assistantFolds";
import { useOpenAssistantTopic } from "./useOpenAssistantTopic";
import { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import { isLiteInbox } from "../connection/lite";
import { LiteAssistantContext } from "../connection/LiteAssistantContext";
import {
  liveMessageAuthor,
  visibleLiveMessage,
  type LiveThreadReader,
} from "@t3tools/client-runtime/voice-input";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { useAtomValue } from "@effect/atom-react";
import {
  linkPastedSecretReferences,
  secretRequestPrivacyNote,
} from "@t3tools/client-runtime/secret-request";
import * as Atom from "effect/reactivity/Atom";
import { assistantActivity, RECORDING_TRANSCRIPT_LABEL } from "@t3tools/client-runtime/voice-input";
import { mobileTranscripts } from "../voice-input/recordingTranscripts";
import { CollapsibleUserMessageBody } from "./CollapsibleUserMessageBody";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react-native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { readAloudController } from "../read-aloud/playback";
import { ReadAloudButton } from "../read-aloud/ReadAloudButton";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { createFinishedReplies } from "@t3tools/client-runtime/read-aloud";
import { ReadAloudMarkdownText } from "../read-aloud/ReadAloudMarkdownText";
import {
  markReadAloudUserScroll,
  readAloudFeedScrolled,
  registerReadAloudFeed,
} from "../read-aloud/readAloudFollow";
import { resolveWorktreeSetupAnchorIndex } from "./worktree-setup-state";
import { blankCodexQuestionFences } from "@t3tools/shared/codexQuestionBlocks";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { Sheet } from "../../components/ui/Sheet";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { collectMobileAssistantTextSelectors } from "../../lib/assistantCitationSelection";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  type ThreadId,
  type EnvironmentId,
  type RunId,
  type ScheduledTaskId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import type {
  ChatAttachment,
  ChatFileAttachment,
  ChatImageAttachment,
} from "@t3tools/contracts/chatAttachment";
import type {
  OrchestrationMessageContext,
  ReviewCommentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  idleCompactionOf,
  isOrchestrationV2WorkActive,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useWorkspaceSettledContentWidth } from "../layout/workspace-content-width";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import {
  ThreadMarkdownVideo,
  ThreadMediaRetainContext,
  ThreadMediaVisibleContext,
} from "./ThreadMarkdownVideo";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import {
  enrichedContextLinkCustomization,
  enrichedThreadLinkCustomization,
  withChipIcon,
} from "../../native/useEnrichedLinkVariants";
import {
  enrichedSkillInstructionsPath,
  enrichedSkillReference,
} from "../../lib/enrichedLinkPresentation";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import {
  ThreadContextDivider,
  ThreadStatusLine,
  type ThreadStatusLineModel,
} from "./thread-context-divider";
import {
  ThreadHandoffDivider,
  ThreadMovedDivider,
  ThreadHandoffRow,
  ThreadModelSwitchNote,
} from "./thread-handoff-row";
import { GuestBubbleTint, GuestMessageName } from "./guestMessageStyle";
import { ThreadGuestPendingMessage, useThreadGuestShare } from "./ThreadGuestShareBar";
import { LinkRequestCard } from "./LinkRequestCard";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import {
  WorktreePreparingHeader,
  WorktreeSetupCard,
  WorktreeSetupDetails,
  WorktreeSetupFoldChip,
  worktreeSetupHandedOff,
  type WorktreeSetupCardProps,
} from "./worktree-setup-card";
import * as Haptics from "expo-haptics";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import { KeyboardController } from "react-native-keyboard-controller";
import { useViewabilityAmount, type LegendListRef } from "@legendapp/list/react-native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { HandoffEndpoints } from "@t3tools/client-runtime/handoff";
import {
  IDLE_COMPACTING_LABELS,
  THREAD_PAGE_MESSAGE_LABEL,
  fileQuotePreview,
  resolveUserMessageDelivery,
  resolveUserMessageFileCards,
  resolveUserMessagePresentation,
  splitUserMessageFileQuotes,
  withoutVoiceReferences,
} from "@t3tools/client-runtime/user-message";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { encodeComposerContextFragment } from "@t3tools/shared/composerContextClipboard";
import {
  hasThreadLinks,
  hostedThreadLink,
  parseThreadLinkHref,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";
import { PROMPT_LINK_MAX_PROMPT_LENGTH, sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import { parseWorkflowRunHref } from "@t3tools/shared/workflowRunLinks";
import {
  parseComposerContextHref,
  collectComposerContextReferences,
  replaceComposerContextReferences,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { ComposerContextSheet } from "../../components/ComposerContextSheet";
import { writeComposerContextClipboard } from "../../lib/composerContextClipboard";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { codexArtifactTemplatePresentationLabel } from "@t3tools/shared/codexArtifactTemplatesCopy";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  executeAtomQuery,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import { markdownImageSizeKey, viewedImageMarkdownSource } from "@t3tools/shared/markdownLinks";
import {
  contextCompactionTokenCounts,
  resolveViewedImageAsset,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  renderCodexInlineDirectivesAsMarkdown,
  splitCodexArtifactTemplateMarkdown,
} from "@t3tools/shared/codexMarkdownDirectives";
import { CHAT_LIST_ANCHOR_OFFSET, resolveChatListAnchoredEndSpace } from "@t3tools/shared/chatList";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import {
  markdownProseDirection,
  textDirection,
  withTextDirectionMark,
} from "@t3tools/shared/textDirection";
import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType } from "../../native/native-layout-metrics";
import { useStableCallback } from "../../lib/useStableCallback";
import { isDuoDevice } from "../../lib/device-type";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useId,
  type ComponentPropsWithRef,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  Image,
  ScrollView,
  Platform,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Share,
  StyleSheet,
  Text as RNText,
  type ColorValue,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { Image as ExpoImage } from "expo-image";
import { useResolveClassNames } from "uniwind";
import { useReduceMotionEnabled } from "../../lib/appState";
import { useFilePreviewGallery, FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import { assetImageSource } from "../../lib/assetImageSource";
import {
  filePreviewSourceIdentifier,
  remoteAttachmentImageSource,
} from "../../lib/filePreviewGallery";
import { composerImageGallery } from "../../lib/composerImageGallery";
import {
  isFileBackedComposerAttachment,
  type FileBackedComposerAttachment,
} from "../../lib/composerImages";
import { useLocalAttachmentPreview } from "../../lib/localAttachmentPreview";
import {
  rememberSentImage,
  sentImageHandoff,
  type SentImageHandoff,
} from "../../lib/sentImageHandoff";
import { messageImageGallery } from "./messageImageGallery";
import { MARKDOWN_IMAGE_MAX_WIDTH, resolveMarkdownImageDisplaySize } from "./markdownImageSize";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { inlineFilePreviewKind, isPdfFile } from "../../lib/filePreview";
import { ThreadInlineFilePreview } from "./ThreadInlineFilePreview";
import { flattenThemeColor, themeColorWithContrast } from "../../lib/mobileTheme";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { PresentationSource } from "../../components/ui/NativePresentation";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  notifyClipboardWriteStart,
  subscribeClipboardWriteStart,
} from "../../lib/clipboardWriteObserver";
import { useDeadlinePassed } from "../../lib/clock";
import { copyTextWithHaptic, tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { downloadAndShareAttachment } from "../../lib/attachmentDownload";
import type { AttachPreviewFile } from "../../lib/mediaActionsSource";
import { splitMarkdownDetails, visibleMarkdownDetails } from "../../lib/markdownDetails";
import { markdownReferenceDefinitions, withReferenceDefinitions } from "../../lib/markdownDocument";
import { hasWideMarkdownBlock } from "../../lib/wideMarkdownBlocks";
import {
  SelectableMarkdownText,
  type MarkdownFileContextMenu,
  type MarkdownImageRenderer,
  type MarkdownImageRequest,
  type MarkdownImageSourceResolver,
  type MarkdownLinkCustomization,
  type NativeMarkdownTextStyle,
  type SelectableMarkdownSkill,
} from "../../native/SelectableMarkdownText";

import { AppText as Text } from "../../components/ui/AppText";
import { Toast } from "../../components/ui/Toast";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import {
  markdownFileEmbedLabel,
  resolveMarkdownMediaPreview,
  retargetMarkdownMediaPreview,
} from "../../lib/markdownMedia";
import {
  attachmentVideoPreviewSource,
  mediaVideoThumbnailKey,
  type MediaVideoPreviewSource,
} from "../../lib/videoPreviewSource";
import { CopyTextButton } from "./CopyTextButton";
import { Menu } from "../../components/ui/Menu";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useBarInset, useContentTopInset } from "../../components/ui/useBarInset";
import { useScrollChrome } from "../layout/ScrollChrome";
import { useLinkedScrollRef, useLinkedTopInset } from "../layout/ScrollLinkedChrome";
import { copyPromptLink } from "../prompt-links/prompt-link-actions";
import {
  parseReviewCommentMessageSegments,
  reviewCommentChipLabel,
} from "../review/reviewCommentSelection";
import {
  ReviewCommentCard,
  useReviewCommentColors,
  type ReviewCommentColors,
} from "../review/ReviewCommentCard";
import { cn } from "../../lib/cn";
import {
  deriveCenteredContentHorizontalPadding,
  deriveThreadWorkLogSizing,
  type LayoutVariant,
} from "../../lib/layout";
import { resolveNativeMarkdownTypography } from "../../lib/appearancePreferences";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { resolveHighlightLanguage } from "../../lib/highlightLanguage";
import { highlightCode, withTokenStarts } from "../../lib/highlights";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import {
  normalizeNativeMarkdownUrl,
  resolveMarkdownLinkPresentation,
} from "../../lib/markdownLinks";
import {
  assistantExchange,
  buildThreadFeed,
  type ThreadFeedMessage,
  withAssistantTopics,
  createThreadFeedCache,
  createWorkRowCopyCoordinator,
  feedEntryHistoryEndOrdinal,
  threadFeedCompactionLabels,
  failedFeedRunIds,
  deriveThreadFeedPresentation,
  feedReplyIsInProgress,
  foldAssistantHistory,
  threadFeedRunIsUnsettled,
  isContextCompactionActivityGroup,
  isContextHandoffActivityGroup,
  isLinkRequestActivityGroup,
  isFeedbackRequestActivityGroup,
  isHandoffRequestActivityGroup,
  isSecretRequestActivityGroup,
  type ThreadFeedDisplay,
  type ThreadFeedEntry,
  type ThreadFeedLatestRun,
  type WorkRowCopyCoordinator,
  type WorkRowCopyRequest,
  messageFoldRunId,
  threadFeedEntryMatchesSource,
  workEntryRowLabel,
} from "@t3tools/client-runtime/work-log/thread-feed";
import {
  expandRunFold,
  INITIAL_RUN_FOLDS,
  runFoldsAfterLatestRunChange,
  type RunFolds,
} from "@t3tools/client-runtime/work-log/run-folds";
import {
  historyGapSeamsByRow,
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadGap,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
  type ThreadHistoryGapSeam,
} from "@t3tools/client-runtime/state/threads";
import type { ThreadContentPresentation } from "./threadContentPresentation";
import {
  resolveThreadFeedReflowAnchor,
  type ThreadFeedReflowAnchor,
  type ThreadWorkGroupScrollPosition,
} from "./thread-feed-scroll-position";
import {
  collapsedWorkLogHeight,
  joinedWorkGroupHeight,
  ThreadDisclosureChevron,
  THREAD_DISCLOSURE_TRANSITION_MS,
  ThreadWorkGroupToggle,
  ThreadThinkingRow,
  ThreadWorkLog,
  type RenderReasoning,
  type ViewedImageRenderer,
  WORK_GROUP_TOGGLE_HEIGHT,
} from "./thread-work-log";
import { ThreadSubagentGroup } from "./thread-subagent-group";
import {
  appendGuestPendingMessages,
  appendPendingThreadMessages,
  createPendingTurnAppender,
  createThreadFeedGrouping,
  isCompactionCommandFeedEntry,
  type GroupedThreadFeedRow,
  type ThreadFeedRow,
} from "./pending-thread-feed";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { resolveThreadFeedFixedItemSize } from "./thread-feed-item-size";
import { htmlRenderFrameHeight } from "@t3tools/shared/htmlRender";
import { htmlRenderRowHeight, ThreadHtmlRender } from "./HtmlRenderWebView";
import { ThreadMcpApp } from "./McpAppWebView";
import {
  assetEnvironment,
  refreshAssetUrl as refreshChatImageUrl,
  useAssetUrl,
  useRefreshAssetUrl,
} from "../../state/assets";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  environmentSession,
  readEnvironmentScope,
  readEnvironmentScopeDenied,
  useEnvironmentScopeDenied,
  usePreparedConnection,
} from "../../state/session";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
  findAgentReplyFile,
  needsWorkspaceBasenameLookup,
  pickCaseInsensitiveLinkMatch,
  pickProjectLinkMatch,
  pickWorkspaceLinkMatch,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
  workspaceLinkLookupQuery,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import {
  resolveThreadLink,
  useEnvironmentPreviewTunnelOff,
  useLiveThreadLinkLabels,
  useQuietThreadShell,
  useQuietThreadShellSelector,
  useSideChats,
} from "../../state/entities";
import { useThreadChipIcons } from "./useThreadChipIcons";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useEnvironmentQuery } from "../../state/query";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { serverEnvironment } from "../../state/server";
import { useModelMentions } from "../../state/model-mentions";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { composerDocumentAttachmentRecord } from "../../lib/composerContext";
import * as Option from "effect/Option";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
  threadFamilies,
} from "../../state/threads";
import { ThreadWorkflowOpening, useWorkflowOpening } from "./thread-workflow-opening";
import { useAtomCommand } from "../../state/use-atom-command";
import { useV2ItemSupport } from "../../state/v2-item-support";
import {
  fileRoutePathSegments,
  isAbsolutePath,
  resolveFileLinkPath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { useForkFromRun } from "./useForkFromRun";
import { resolveUserMessageIntentBadge } from "./userMessageIntentBadge";
import {
  fileChipClipboardPath,
  fileChipMenu,
  resolveFileChipTarget,
  type FileChipTarget,
} from "./fileChipMenu";
import {
  findLatestTurnChangingFile,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import { getReviewSectionIdForCheckpoint } from "../review/reviewModel";
import { setReviewSelectedSectionIdForThread } from "../review/reviewState";
import { mediaLibraryKind } from "../../lib/saveToMediaLibrary";
import { useFileChipShare } from "./useFileChipShare";
import { useOpenLinkedThread } from "./useOpenLinkedThread";
import { useOpenThreadLink } from "./useOpenThreadLink";
import {
  MarkdownImageAvailableWidthContext,
  ThreadMarkdownImage,
  ThreadMarkdownImageUnavailable,
  ThreadMarkdownImageView,
} from "./ThreadMarkdownImage";
import { INLINE_SVG_DATA_URL } from "../../lib/svgDataUrl";
import { ZoomableImagePressable } from "./ZoomableImagePressable";
import { openSettings } from "../settings/settings-navigation";
import { loopbackUrlForDevice } from "../browser/browserTabs";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import {
  THREAD_FEED_MAINTAIN_SCROLL_AT_END,
  THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD,
} from "./threadFeedEndFollow";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";
import { perfProbe, type PerfProbe } from "../development/perf-probe-hooks";

// iOS interactive dismissal starts only once the finger reaches the keyboard, below the floating
// composer, so a drag toward older messages dismisses it explicitly.
const KEYBOARD_DISMISS_DRAG_DISTANCE = 16;

const linkedThreadEnvironmentIds = (markdown: string, environmentId: EnvironmentId) =>
  hasThreadLinks(markdown)
    ? threadLinkRefs(markdown, environmentId).map((ref) => ref.environmentId)
    : [];

const WIDE_MARKDOWN_BLOCK_OPTIONS = {
  // iOS blockquotes and selectable text measure separately; definite bubble width matches UIKit's drawing width.
  includeBlockquotes: Platform.OS === "ios",
  includeOrderedLists: Platform.OS === "android",
} as const;

const TURN_FOLD_HEIGHT = 42;
// Rows re-measure within a few frames of a width change.
const REFLOW_ANCHOR_TTL_MS = 1_000;
const FEED_PADDING_TOP = 12;
const VIEWED_IMAGE_GAP = 8;
const USER_BUBBLE_HORIZONTAL_PADDING = 3.5 * 3.5;
const ASSISTANT_ROW_HORIZONTAL_PADDING = 3.5;
// Virtualization remounts old rows; only newly created content should replay an entrance.
const FRESH_ENTRY_WINDOW_MS = 3_000;
function isFreshTimestamp(input: string): boolean {
  const timestamp = Date.parse(input);
  return Number.isFinite(timestamp) && Date.now() - timestamp < FRESH_ENTRY_WINDOW_MS;
}

function nowTimestampMs(): number {
  return performance.now();
}

export interface ThreadFeedHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: () => void;
  /** Loads the entry: the history down to it, or the page around it when it is far back. */
  readonly onLoadThrough: (entryId: string) => void;
  readonly gaps: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly onLoadGap: (seamItemId: string) => Promise<unknown>;
  /** A visible turn item holds a deferred turn fold, which can hide a jump target. */
  readonly hasDeferredTurnWork: boolean;
}

export interface ThreadFeedProps {
  readonly onAssistantWork?: ((control: AssistantFoldControl | null) => void) | undefined;
  readonly liveThreadRef?: React.Ref<LiveThreadReader> | undefined;
  readonly childThreadInputs?: ThreadFeedDisplay["childThreadInputs"];
  readonly onOpenAgents?: (() => void) | undefined;
  readonly toolCallVisibility?: ToolCallVisibility;
  readonly foldBackgroundUpdates?: boolean;
  readonly windowsHost?: boolean;
  readonly cutOffRun?: ThreadFeedDisplay["cutOffRun"];
  readonly worktreeSetup?: WorktreeSetupCardProps | null;
  readonly preparingWorktree?: boolean;
  readonly queuedMessages: ReadonlyArray<QueuedThreadMessage>;
  readonly dispatchingMessageId: MessageId | null;
  readonly onEditPendingMessage: ((message: QueuedThreadMessage) => void) | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Null while the thread's creation is queued: reading detail then caches a not-found as deleted. */
  readonly detailRef: ScopedThreadRef | null;
  readonly threadTitle: string;
  readonly workspaceRoot?: string | null;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly pendingHandoff?: HandoffEndpoints | null;
  readonly mergeBackPending?: boolean;
  /** Thread states that close the feed: background work, then snooze or settle. */
  readonly statusLines?: ReadonlyArray<ThreadStatusLineModel>;
  readonly footer?: ReactNode;
  readonly contentPresentation: ThreadContentPresentation;
  readonly latestRun: ThreadFeedLatestRun | null;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive?: boolean;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly freeze: SharedValue<boolean>;
  readonly anchorMessageId: MessageId | null;
  /** A message to scroll to once it is in the feed; see `onJumpedToMessage`. */
  readonly jumpToMessageId?: MessageId | null;
  readonly onJumpedToMessage?: () => void;
  /** Open at the last user message instead of the end. */
  readonly openAtLastUserMessage?: boolean;
  readonly contentInsetEndAdjustment: SharedValue<number>;
  readonly keyboardOffset: number;
  readonly sendingWithKeyboard?: boolean;
  readonly fitShortFeedToViewport?: boolean;
  readonly contentBottomInset?: number;
  readonly historyControls?: ThreadFeedHistoryControls;
  readonly contentMaxWidth?: number;
  readonly contentSideInsets?: { readonly left: number; readonly right: number };
  readonly layoutVariant?: LayoutVariant;
  readonly usesAutomaticContentInsets?: boolean;
  readonly onHeaderMaterialVisibilityChange?: (visible: boolean) => void;
  readonly onIsAtEndChange?: (isAtEnd: boolean) => void;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  readonly canCiteInThread?: boolean;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => boolean;
  readonly onAttachPreviewFile?: AttachPreviewFile | undefined;
}

const USER_MESSAGE_COPY_MENU_ACTIONS = [
  { id: "copy-prompt-link", title: msg("Copy prompt link"), image: "link" },
];

function AssistantMessageHighlight({ messageId }: { messageId: string }) {
  const gt = useGT();
  const active = useSyncExternalStore(
    assistantActivity.subscribe,
    () => assistantActivity.get()?.messageId === messageId,
  );
  if (!active) return null;
  return (
    <View pointerEvents="none" className="absolute inset-0 rounded-[20px] border-2 border-primary">
      <Text className="absolute -top-3 right-3 rounded-full bg-primary px-2 text-xs text-primary-foreground">{gt`T3 Assistant`}</Text>
    </View>
  );
}

function UserMessageCopyButton(props: {
  readonly topic?: string | undefined;
  readonly text: string;
  readonly onBeforeCopy: () => void;
  readonly onCopy: (() => Promise<void>) | undefined;
  readonly tintColor: ColorValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const button = (
    <CopyTextButton
      accessibilityLabel={
        props.topic ? gt`Copy question, ${{ question: props.topic }}` : gt`Copy message`
      }
      text={props.text}
      onBeforeCopy={props.onBeforeCopy}
      onCopy={props.onCopy}
      tintColor={props.tintColor}
      buttonSize={props.topic ? 50 : 28}
      iconSize={13}
    />
  );
  const linkText = replaceComposerContextReferences(props.text, (reference) => reference.label);
  const copyLink =
    linkText.length <= PROMPT_LINK_MAX_PROMPT_LENGTH &&
    sanitizeLinkedPrompt(linkText).text.length > 0
      ? () => {
          props.onBeforeCopy();
          return copyPromptLink(linkText);
        }
      : undefined;
  useLiveMessageControl("copy_prompt_link", copyLink);
  if (!copyLink) return button;
  return (
    <Menu
      actions={USER_MESSAGE_COPY_MENU_ACTIONS.map((action) => ({
        ...action,
        title: m(action.title),
      }))}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "copy-prompt-link") void copyLink();
      }}
      shouldOpenOnLongPress
    >
      {button}
    </Menu>
  );
}

function AssistantForkButton(props: {
  readonly environmentId: EnvironmentId;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly sourceTitle: string;
}) {
  const support = useV2ItemSupport({
    environmentId: props.environmentId,
    sourceThreadId: props.projectedItem.sourceThreadId,
    sourceItemId: props.projectedItem.sourceItemId,
  });
  const gt = useGT();
  const { fork, busy } = useForkFromRun(props.environmentId, props.sourceTitle);
  const canFork = canForkProjectedAssistantItem({
    projectedItem: props.projectedItem,
    capabilities: support.providerSession?.capabilities,
  });
  const runId = props.projectedItem.item.runId;

  const forkResponse =
    canFork && runId !== null
      ? () => fork({ sourceThreadId: props.projectedItem.sourceThreadId, runId })
      : undefined;
  useLiveMessageControl("fork_from_response", busy ? undefined : forkResponse);
  if (!forkResponse) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Fork from this response`}
      disabled={busy}
      onPress={forkResponse}
      className="h-7 w-7 items-center justify-center disabled:opacity-40"
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      {busy ? (
        <AppActivityIndicator size="small" />
      ) : (
        <SymbolView
          name="arrow.triangle.branch"
          size={props.iconSize}
          tintColor={props.iconColor}
          type="monochrome"
        />
      )}
    </Pressable>
  );
}

function AssistantShareButton(props: {
  readonly text: string;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  const share = props.text.trim().length
    ? () => {
        void Haptics.selectionAsync();
        Share.share({ message: props.text }).catch((cause: unknown) =>
          console.error("Failed to share response.", cause),
        );
      }
    : undefined;
  useLiveMessageControl("open_response_share_sheet", share);
  if (!share) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Share response`}
      onPress={share}
      className="h-7 w-7 items-center justify-center"
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      <SymbolView
        name="square.and.arrow.up"
        size={props.iconSize}
        tintColor={props.iconColor}
        type="monochrome"
      />
    </Pressable>
  );
}

function MessageImage(props: {
  readonly source: ComponentPropsWithRef<typeof ExpoImage>["source"];
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly accessibilityLabel: string;
  readonly handoff?: SentImageHandoff;
  readonly onPress: () => void;
  readonly onLoad?: (size: { readonly width: number; readonly height: number }) => void;
  readonly onError?: () => void;
}) {
  const imageStyle = useResolveClassNames(props.className);
  const [loadedSize, setSize] = useState<{ width: number; height: number } | null>(null);
  // Until it loads, assume a handed-off image is a photo larger than the bubble's caps.
  const size =
    loadedSize ??
    (props.handoff ? { width: props.handoff.aspectRatio * 4096, height: 4096 } : null);
  const contentFit = props.maxWidth === undefined ? "cover" : "contain";
  const displaySize =
    props.maxWidth !== undefined && size !== null
      ? resolveMarkdownImageDisplaySize({
          sourceWidth: size.width,
          sourceHeight: size.height,
          availableWidth: props.maxWidth,
        })
      : null;
  return (
    <ZoomableImagePressable
      accessibilityRole="imagebutton"
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={[
        imageStyle,
        { overflow: "hidden" },
        props.maxWidth !== undefined
          ? (displaySize ?? {
              width: Math.min(props.maxWidth, MARKDOWN_IMAGE_MAX_WIDTH),
              aspectRatio: 1.3,
            })
          : props.height !== undefined
            ? { height: props.height }
            : undefined,
      ]}
    >
      <ExpoImage
        source={props.source}
        cachePolicy="memory-disk"
        style={{ width: "100%", height: "100%" }}
        contentFit={contentFit}
        placeholder={props.handoff ? { uri: props.handoff.uri } : undefined}
        placeholderContentFit={contentFit}
        onLoad={(event) => {
          if (props.maxWidth !== undefined) setSize(event.source);
          props.onLoad?.(event.source);
        }}
        onError={props.onError}
      />
    </ZoomableImagePressable>
  );
}

function MessageAttachmentImage(props: {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const withGallery = useFilePreviewGallery();
  const previewSource = remoteAttachmentImageSource(props.environmentId, props.attachmentId, props);
  const { resource } = previewSource;
  const sourceIdentifier = filePreviewSourceIdentifier(previewSource);
  const uri = useAssetUrl(props.environmentId, resource);
  const refreshAssetUrl = useRefreshAssetUrl(props.environmentId, resource);
  const retriedImage = useRef(false);
  const { handoff } = props;
  const source =
    uri !== null
      ? assetImageSource(props.environmentId, resource, uri)
      : handoff !== undefined
        ? { uri: handoff.uri }
        : null;

  const openImage = () => props.onPressPreview(withGallery({ ...previewSource, sourceIdentifier }));
  useLiveItemControls(() =>
    source === null
      ? []
      : [
          {
            target: "attachment:" + props.attachmentId,
            label: props.name,
            action: "open_attachment",
            press: openImage,
          },
        ],
  );
  if (source === null) {
    return (
      <View
        className={`${props.className} items-center justify-center`}
        style={
          props.maxWidth !== undefined
            ? { width: Math.min(props.maxWidth, MARKDOWN_IMAGE_MAX_WIDTH), aspectRatio: 1.3 }
            : props.height !== undefined
              ? { height: props.height }
              : undefined
        }
      >
        <AppActivityIndicator />
      </View>
    );
  }

  return (
    <PresentationSource identifier={sourceIdentifier}>
      <MessageImage
        key={props.attachmentId}
        source={source}
        className={props.className}
        maxWidth={props.maxWidth}
        height={props.height}
        accessibilityLabel={gt`Open ${{ name: props.name }}`}
        {...handoffProps(handoff)}
        onPress={openImage}
        onLoad={(size) => {
          retriedImage.current = false;
          if (handoff)
            props.onImageLoad?.({ uri: handoff.uri, aspectRatio: size.width / size.height });
        }}
        onError={() => {
          if (retriedImage.current) return;
          retriedImage.current = true;
          void refreshAssetUrl();
        }}
      />
    </PresentationSource>
  );
}

function isImageAttachment(attachment: ChatAttachment): attachment is ChatImageAttachment {
  return attachment.type === "image" || imageMimeType(attachment) !== null;
}

function isFileAttachment(attachment: ChatAttachment): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

function isMediaAttachment(attachment: ChatAttachment): boolean {
  return (
    isImageAttachment(attachment) ||
    (isFileAttachment(attachment) && videoMimeType(attachment) !== null)
  );
}

function MessageAttachmentFile(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatFileAttachment;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
  readonly standaloneFile?: boolean;
  readonly available?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const sourceIdentifier = useId();
  const navigation = useNavigation();
  const { selectedThread } = useThreadSelection();
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });
  const preparedConnection = usePreparedConnection(props.environmentId);
  const { attachment } = props;
  const videoType = videoMimeType(attachment);
  const isPdf = isPdfFile(attachment);
  const fileTypeLabel = isPdf
    ? "PDF"
    : (attachment.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toUpperCase() ??
      gt({ context: "generic file type label" })`File`);
  const sizeLabel = formatAttachmentSize(attachment.sizeBytes, messages, locale);
  const httpBaseUrl = Option.isSome(preparedConnection)
    ? preparedConnection.value.httpBaseUrl
    : null;
  const openingRef = useRef<AbortController | null>(null);
  const [opening, setOpening] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setOpening(false);
      return () => {
        openingRef.current?.abort();
        openingRef.current = null;
      };
      // oxlint-disable-next-line react/memo-dependencies -- Changing the attachment or connection cancels the previous file open even while this screen stays focused.
    }, [props.environmentId, attachment.id, httpBaseUrl]),
  );

  const shareFile = (sourceIdentifier?: string) => {
    if (props.available === false || httpBaseUrl === null || openingRef.current) return;
    const controller = new AbortController();
    openingRef.current = controller;
    setOpening(true);
    const finish = (message: string | null) => {
      if (message !== null && !controller.signal.aborted) {
        Dialog.alert(gt`Could not open attachment`, message);
      }
      if (openingRef.current === controller) {
        openingRef.current = null;
        setOpening(false);
      }
    };
    void (async () => {
      const result = await createAssetUrl({
        environmentId: props.environmentId,
        input: {
          resource: {
            _tag: "attachment",
            attachmentId: attachment.id,
            fileName: attachment.name,
            mimeType: attachment.mimeType,
          },
        },
      });
      if (controller.signal.aborted) return finish(null);
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        return finish(errorDisplayMessage(error, messages) ?? gt`The attachment is unavailable.`);
      }
      const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
      if (url === null) return finish(gt`The attachment could not be opened.`);
      const shared = await settlePromise(() =>
        downloadAndShareAttachment({
          url,
          attachment,
          signal: controller.signal,
          sourceIdentifier,
        }),
      );
      if (shared._tag === "Failure") {
        const error = squashAtomCommandFailure(shared);
        return finish(errorDisplayMessage(error, messages) ?? gt`The attachment is unavailable.`);
      }
      finish(null);
    })();
  };

  const openAttachment = () =>
    isPdf
      ? props.onPressPreview({
          kind: "pdf",
          name: attachment.name,
          environmentId: props.environmentId,
          resource: {
            _tag: "attachment",
            attachmentId: attachment.id,
            fileName: attachment.name,
            mimeType: "application/pdf",
          },
          sourceIdentifier,
        })
      : navigation.navigate("ThreadAttachment", {
          environmentId: String(props.environmentId),
          ...(selectedThread ? { threadId: String(selectedThread.id) } : {}),
          attachmentId: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: String(attachment.sizeBytes),
        });
  const inlineKind = inlineFilePreviewKind(attachment);
  const disabled = props.available === false || opening || httpBaseUrl === null;
  useLiveItemControls(() => {
    if (disabled || videoType !== null) return [];
    const item = { target: "attachment:" + attachment.id, label: attachment.name };
    return [
      { ...item, action: "open_attachment", press: openAttachment },
      { ...item, action: "open_attachment_share_sheet", press: () => shareFile(sourceIdentifier) },
    ];
  });
  const transcript = useSyncExternalStore(mobileTranscripts.subscribe, () =>
    voiceMessageDuration(attachment) !== null
      ? mobileTranscripts.read(props.environmentId, attachment)
      : undefined,
  );
  if (transcript) {
    return (
      <View className="max-w-full gap-2 rounded-[20px] bg-user-bubble px-3.5 py-2.5">
        <Text selectable className="text-base text-user-bubble-foreground">
          {transcript}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Play audio`}
          onPress={openAttachment}
          onLongPress={() => shareFile(sourceIdentifier)}
          hitSlop={6}
        >
          <Text className="text-xs text-user-bubble-foreground opacity-70">
            {messages(RECORDING_TRANSCRIPT_LABEL)}
          </Text>
        </Pressable>
      </View>
    );
  }
  if (inlineKind) {
    return (
      <PresentationSource identifier={sourceIdentifier}>
        <ThreadInlineFilePreview
          key={attachment.id}
          source={{
            kind: "document",
            name: attachment.name,
            mimeType: attachment.mimeType,
            environmentId: props.environmentId,
            resource: {
              _tag: "attachment",
              attachmentId: attachment.id,
              fileName: attachment.name,
              mimeType: attachment.mimeType,
              disposition: "inline",
            },
          }}
          sizeBytes={attachment.sizeBytes}
          voiceDuration={voiceMessageDuration(attachment)}
          onOpen={openAttachment}
          onPlaybackStart={props.onPlaybackStart}
          onLongPress={() => shareFile(sourceIdentifier)}
        />
      </PresentationSource>
    );
  }

  if (videoType !== null) {
    return (
      <View className="my-1" style={{ width: 224, maxWidth: "100%" }}>
        <ThreadMarkdownVideo
          source={attachmentVideoPreviewSource(props.environmentId, attachment, sourceIdentifier)}
          onPlaybackStart={props.onPlaybackStart}
        />
      </View>
    );
  }

  return (
    <PresentationSource
      identifier={sourceIdentifier}
      className="my-1"
      style={{ width: 280, maxWidth: "100%" }}
    >
      <View className="min-w-0 flex-row items-center overflow-hidden rounded-xl border border-border bg-card">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
          accessibilityValue={{ text: `${fileTypeLabel}, ${sizeLabel}` }}
          accessibilityState={{ disabled, busy: opening }}
          disabled={disabled}
          className="min-w-0 flex-1 flex-row items-center gap-3 p-3 active:bg-subtle"
          onLongPress={() => shareFile(sourceIdentifier)}
          onPress={openAttachment}
        >
          <View className="h-12 w-10 shrink-0 items-center justify-center rounded-lg bg-subtle">
            {opening ? (
              <AppActivityIndicator size="small" />
            ) : (
              <PierreEntryIcon path={attachment.name} kind="file" size={26} />
            )}
          </View>
          <View className="min-w-0 flex-1 gap-1">
            <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
              {attachment.name}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {fileTypeLabel} · {sizeLabel}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </Pressable>
        {props.standaloneFile ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Download ${{ name: attachment.name }}`}
            accessibilityState={{ disabled, busy: opening }}
            disabled={disabled}
            className="mr-1 min-h-11 w-11 items-center justify-center rounded-lg active:bg-subtle disabled:opacity-40"
            onPress={() => shareFile(sourceIdentifier)}
          >
            <SymbolView name="arrow.down" size={16} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        ) : null}
      </View>
    </PresentationSource>
  );
}

const handoffProps = (handoff: SentImageHandoff | undefined) => (handoff ? { handoff } : {});

function UserMessageMedia(props: {
  readonly messageId: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly pendingAttachments: QueuedThreadMessage["attachments"];
  readonly environmentId: EnvironmentId;
  readonly maxWidth: number;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
}) {
  const attachments = [...props.pendingAttachments, ...props.attachments];
  const collage = attachments.length > 1 && attachments.every(isImageAttachment);
  const loneVideo = attachments.length === 1 && !isImageAttachment(attachments[0]!);
  const loneVideoProps = loneVideo ? { loneMaxWidth: Math.min(320, props.maxWidth) } : {};
  const imageProps = (index: number) => ({
    className: "w-full bg-user-bubble-foreground/15",
    maxWidth: collage ? undefined : props.maxWidth,
    height: !collage
      ? undefined
      : attachments.length === 2 || (attachments.length === 3 && index === 0)
        ? 192
        : attachments.length === 3
          ? (192 - StyleSheet.hairlineWidth) / 2
          : 96,
  });
  const media = [
    ...props.pendingAttachments.map((attachment, index) => {
      const image = isImageAttachment(attachment);
      return {
        image,
        content:
          image && attachment.uploadedAttachmentId ? (
            <MessageAttachmentImage
              environmentId={props.environmentId}
              attachmentId={attachment.uploadedAttachmentId}
              name={attachment.name}
              mimeType={attachment.mimeType}
              {...imageProps(index)}
              {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
              onImageLoad={(loaded) => rememberSentImage(props.messageId, index, loaded)}
              onPressPreview={props.onPressPreview}
            />
          ) : !image ? (
            <UserMessageVideo
              environmentId={props.environmentId}
              messageId={props.messageId}
              index={index}
              local={isFileBackedComposerAttachment(attachment) ? attachment : null}
              uploaded={
                attachment.uploadedAttachmentId === undefined
                  ? null
                  : { ...attachment, type: "file", id: attachment.uploadedAttachmentId }
              }
              onPlaybackStart={props.onPlaybackStart}
              {...loneVideoProps}
            />
          ) : (
            <PendingMessageImage
              attachment={attachment}
              {...imageProps(index)}
              {...handoffProps(sentImageHandoff(props.messageId, index, attachment.id))}
              onImageLoad={(image) => rememberSentImage(props.messageId, index, image)}
              onPressPreview={props.onPressPreview}
            />
          ),
      };
    }),
    ...props.attachments.map((attachment, index) => ({
      image: isImageAttachment(attachment),
      content: isImageAttachment(attachment) ? (
        <MessageAttachmentImage
          environmentId={props.environmentId}
          attachmentId={attachment.id}
          name={attachment.name}
          mimeType={attachment.mimeType}
          {...imageProps(props.pendingAttachments.length + index)}
          {...handoffProps(sentImageHandoff(props.messageId, index))}
          onPressPreview={props.onPressPreview}
        />
      ) : isFileAttachment(attachment) ? (
        <UserMessageVideo
          environmentId={props.environmentId}
          messageId={props.messageId}
          index={index}
          local={null}
          uploaded={attachment}
          onPlaybackStart={props.onPlaybackStart}
          {...loneVideoProps}
        />
      ) : null,
    })),
  ];
  return collage ? (
    <View
      className="overflow-hidden rounded-[20px] bg-border"
      style={{ width: 320, maxWidth: "100%", alignSelf: "flex-end", gap: StyleSheet.hairlineWidth }}
    >
      {media.length === 3 ? (
        <View className="flex-row" style={{ gap: StyleSheet.hairlineWidth }}>
          <View className="min-w-0" style={{ flex: 3 }}>
            {media[0]!.content}
          </View>
          <View className="min-w-0" style={{ flex: 2, gap: StyleSheet.hairlineWidth }}>
            {media[1]!.content}
            {media[2]!.content}
          </View>
        </View>
      ) : (
        media
          .filter((_, index) => index % 2 === 0)
          .map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- delivery re-ids attachments; position is the stable identity
            <View key={index} className="flex-row" style={{ gap: StyleSheet.hairlineWidth }}>
              <View className="min-w-0 flex-1">{item.content}</View>
              {media[index * 2 + 1] ? (
                <View className="min-w-0 flex-1">{media[index * 2 + 1]!.content}</View>
              ) : null}
            </View>
          ))
      )}
      <View pointerEvents="none" className="absolute inset-0 rounded-[20px] border border-border" />
    </View>
  ) : (
    <View className="items-end gap-2">
      {media.map((item, index) => (
        <View
          // oxlint-disable-next-line react/no-array-index-key -- delivery re-ids attachments; a new key would remount the media
          key={index}
          className={loneVideo ? undefined : "overflow-hidden rounded-[20px]"}
          style={{ width: item.image ? undefined : 320, maxWidth: "100%" }}
        >
          {item.content}
          {/* A lone video draws its own edge; its frame can be narrower than its actions. */}
          {loneVideo ? null : (
            <View
              pointerEvents="none"
              className="absolute inset-0 rounded-[20px] border border-border"
            />
          )}
        </View>
      ))}
    </View>
  );
}

function PendingMessageImage(props: {
  readonly attachment: QueuedThreadMessage["attachments"][number];
  readonly className: string;
  readonly maxWidth?: number;
  readonly height?: number;
  readonly handoff?: SentImageHandoff;
  readonly onImageLoad?: (image: SentImageHandoff) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const gt = useGT();
  const withGallery = useFilePreviewGallery();
  const { attachment, handoff } = props;
  const fileBacked = isFileBackedComposerAttachment(attachment);
  const preview = useLocalAttachmentPreview(fileBacked ? attachment : null);
  // The composer already showed this image; reuse its pixels and shape instead of a blank box.
  const uri =
    handoff?.uri ?? (fileBacked ? preview.uri : (attachment.dataUrl ?? attachment.previewUri));
  return (
    <MessageImage
      key={attachment.id}
      source={uri == null ? undefined : { uri }}
      className={props.className}
      maxWidth={props.maxWidth}
      height={props.height}
      accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
      {...handoffProps(handoff)}
      onLoad={(size) => {
        if (uri) props.onImageLoad?.({ uri, aspectRatio: size.width / size.height });
      }}
      onPress={() => {
        const source = composerImageGallery([attachment])[0];
        if (source) props.onPressPreview(withGallery(source));
      }}
    />
  );
}

/**
 * A sent video from queueing through delivery. Every stage renders this one player under a
 * thumbnail key of message and position, so swapping the local file for the server copy keeps
 * the poster on screen instead of remounting to black and extracting a frame again.
 */
function UserMessageVideo(props: {
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly index: number;
  readonly local: FileBackedComposerAttachment | null;
  readonly uploaded: ChatFileAttachment | null;
  readonly onPlaybackStart: () => void;
  readonly loneMaxWidth?: number;
}) {
  const sourceIdentifier = useId();
  const preview = useLocalAttachmentPreview(props.local);
  const localMimeType =
    props.local !== null ? (videoMimeType(props.local) ?? props.local.mimeType) : null;
  const current: MediaVideoPreviewSource | null =
    props.local !== null && localMimeType !== null && preview.uri !== null
      ? {
          type: "media",
          name: props.local.name,
          mimeType: localMimeType,
          uri: preview.uri,
          actionsSource: {
            name: props.local.name,
            mimeType: localMimeType,
            attachment: props.local,
          },
        }
      : props.uploaded !== null
        ? attachmentVideoPreviewSource(props.environmentId, props.uploaded, sourceIdentifier)
        : null;
  // Each copy of a message reopens its local file; keep the last source while the next one loads.
  const [shown, setShown] = useState(current);
  if (
    current !== null &&
    (shown === null || mediaVideoThumbnailKey(current) !== mediaVideoThumbnailKey(shown))
  ) {
    setShown(current);
  }
  const source = current ?? shown;
  if (source === null) {
    return (
      <View className="aspect-video items-center justify-center rounded-[20px] bg-black">
        {preview.error ? (
          <Text className="p-3 text-center text-xs text-white/70">{preview.error.message}</Text>
        ) : (
          <AppActivityIndicator />
        )}
      </View>
    );
  }
  return (
    <ThreadMarkdownVideo
      source={source}
      thumbnailKey={JSON.stringify(["user-message-video", props.messageId, props.index])}
      onPlaybackStart={props.onPlaybackStart}
      borderRadius={20}
      loneMaxWidth={props.loneMaxWidth}
    />
  );
}

/** A message's files as its bubble shows them; a guest's waiting message uses it too. */
function MessageAttachmentList(props: {
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly environmentId: EnvironmentId;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
}) {
  return props.attachments.map((attachment) =>
    isImageAttachment(attachment) ? (
      <MessageAttachmentImage
        key={attachment.id}
        environmentId={props.environmentId}
        attachmentId={attachment.id}
        name={attachment.name}
        mimeType={attachment.mimeType}
        className="mt-1.5 aspect-[1.3] w-full rounded-[18px] bg-subtle-strong"
        onPressPreview={props.onPressPreview}
      />
    ) : isFileAttachment(attachment) ? (
      <MessageAttachmentFile
        key={attachment.id}
        environmentId={props.environmentId}
        attachment={attachment}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
      />
    ) : (
      <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
    ),
  );
}

function MessageAttachmentUnknown(props: { readonly name: string }) {
  return (
    <View className="flex-row items-center gap-2 py-1">
      <PierreEntryIcon path={props.name} kind="file" size={16} />
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
        {props.name}
      </Text>
    </View>
  );
}

// LegendList only computes hook visibility when the list has a viewability config.
const THREAD_MEDIA_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 0 };

// The composer and overlays beside the feed keep UIKit from finding it on its own, so
// register it with the screen controller. Header minimization observes this scroll view.
function ThreadFeedScrollView(props: ComponentPropsWithRef<typeof Animated.ScrollView>) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <Animated.ScrollView {...props} className={cn(props.className, "bg-screen")} />
    </NativeScrollViewMarker>
  );
}

function ThreadMediaVisibility(props: {
  readonly rowId: string;
  readonly setRetainedRowId: Dispatch<SetStateAction<string | null>>;
  readonly children: ReactNode;
}) {
  const { rowId, setRetainedRowId } = props;
  const [visible, setVisible] = useState(false);
  useViewabilityAmount<ThreadFeedEntry>(
    useCallback((token) => setVisible(token.sizeVisible > 0), []),
  );
  const retain = useCallback(
    (retained: boolean) =>
      setRetainedRowId((current) => (retained ? rowId : current === rowId ? null : current)),
    [rowId, setRetainedRowId],
  );
  return (
    <ThreadMediaRetainContext value={retain}>
      <ThreadMediaVisibleContext value={visible}>{props.children}</ThreadMediaVisibleContext>
    </ThreadMediaRetainContext>
  );
}

/** The reply a link sits in; a file it cites may be where the agent worked before writing it. */
type MarkdownLinkReply = Pick<OrchestrationV2ProjectedTurnItem, "sourceThreadId" | "sourceItemId">;

type ReplyImageRenderer = (image: MarkdownImageRequest, reply?: MarkdownLinkReply) => ReactNode;

interface MarkdownLinkHandlers {
  readonly onLinkPress: (href: string, reply?: MarkdownLinkReply) => void;
  /**
   * `checkpoints` are the latest of the thread that owns `reply` (the feed's own without one), for
   * a menu that has to follow them (Open diff).
   */
  readonly fileContextMenu: (
    href: string,
    checkpoints?: ReadonlyArray<ThreadCheckpointSummary>,
    reply?: MarkdownLinkReply,
  ) => MarkdownFileContextMenu | undefined;
  /** The checkpoint summaries of the thread that owns `reply`, which file links subscribe to. */
  readonly checkpointSummariesAtom?: (
    reply?: MarkdownLinkReply,
  ) => Atom.Atom<ReadonlyArray<ThreadCheckpointSummary>>;
  readonly onFileContextMenuAction: (
    href: string,
    actionId: string,
    reply?: MarkdownLinkReply,
  ) => void;
  /** `withGallery` pages the image through its message's images; the feed's viewer sits outside that scope. */
  readonly onImagePress?: (
    href: string,
    withGallery?: (source: FilePreviewSource) => FilePreviewSource,
    reply?: MarkdownLinkReply,
  ) => void;
  readonly resolveImageSource?: (
    image: MarkdownImageRequest,
    reply?: MarkdownLinkReply,
  ) => ReturnType<MarkdownImageSourceResolver>;
  readonly fileEmbedLabel?: (href: string, standalone: boolean) => string | null;
  readonly linkCustomization?: (href: string) => MarkdownLinkCustomization | undefined;
  readonly windowsDrivePaths?: boolean;
}

interface MarkdownStyleSets {
  readonly user: MarkdownStyleSet;
  readonly assistant: MarkdownStyleSet;
}

interface MarkdownStyleSet {
  readonly nativeTextStyle: NativeMarkdownTextStyle;
}

const ARTIFACT_TEMPLATE_SYMBOL_BY_KIND: Record<
  CodexArtifactTemplate["artifactKind"],
  AppSymbolName
> = {
  document: "doc.text",
  presentation: "chart.bar.xaxis",
  spreadsheet: "chart.bar.xaxis",
  site: "safari",
  "google-docs": "doc.text",
  "google-slides": "chart.bar.xaxis",
  "google-sheets": "chart.bar.xaxis",
  image: "camera",
  email: "text.bubble",
  slack: "text.bubble",
};

function ArtifactTemplateCard(props: {
  readonly template: CodexArtifactTemplate;
  readonly onUse?: ((template: CodexArtifactTemplate) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const direction = textDirection(props.template.displayName);
  return (
    <View
      className="my-2 min-w-0 flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3 py-3"
      style={direction ? { direction } : undefined}
    >
      <View className="h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-subtle">
        <SymbolView
          name={ARTIFACT_TEMPLATE_SYMBOL_BY_KIND[props.template.artifactKind]}
          size={20}
          tintColorClassName="accent-foreground-muted"
          type="monochrome"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="font-t3-bold text-sm text-foreground" numberOfLines={1}>
          {props.template.displayName}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {codexArtifactTemplatePresentationLabel(props.template.artifactKind, messages)}
        </Text>
      </View>
      {props.onUse ? (
        <Button
          label={gt`Use template`}
          tone="secondary"
          accessibilityLabel={gt`Use ${{ name: props.template.displayName }} template`}
          onPress={() => props.onUse?.(props.template)}
        />
      ) : null}
    </View>
  );
}

const NO_CHECKPOINT_SUMMARIES_ATOM = Atom.make<ReadonlyArray<ThreadCheckpointSummary>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:thread-feed:checkpoint-summaries:null"),
);

/**
 * A turn's checkpoint lands after the message that names its file; iOS builds link menus on
 * render, so Open diff follows it here. Only text that can hold a file link (inline, reference
 * or code) subscribes; other text gets undefined and the menu reads the checkpoints itself.
 */
function useFileLinkCheckpoints(
  markdown: string,
  linkHandlers: MarkdownLinkHandlers,
  reply: MarkdownLinkReply | undefined,
) {
  const atom =
    /\]\(|\]:|`/.test(markdown) && linkHandlers.checkpointSummariesAtom
      ? linkHandlers.checkpointSummariesAtom(reply)
      : null;
  const checkpoints = useAtomValue(atom ?? NO_CHECKPOINT_SUMMARIES_ATOM);
  return atom === null ? undefined : checkpoints;
}

const AssistantMarkdownContent = memo(function AssistantMarkdownContent(props: {
  readonly liveFoldPath?: string | undefined;
  readonly liveFolds?: Map<string, boolean> | undefined;

  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly citationSource?: Pick<AssistantCitation, "threadId" | "messageId">;
  readonly onCopyThought?: () => void;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => void;
  readonly onExplain?:
    | ((input: {
        readonly messageId: string;
        readonly text: string;
        readonly contextSnippet?: string;
      }) => void)
    | undefined;
  readonly linkifyConcepts?: boolean | undefined;
  readonly markdownStyles: MarkdownStyleSet;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly reply?: MarkdownLinkReply | undefined;
  readonly onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly renderImage: ReplyImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  /** The read-aloud button's id for this reply; its text is `markdown`. */
  readonly readAloudId?: string | undefined;
  /** The reply is finished, so a selection in it can be read from. */
  readonly readAloudReadable?: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const locale = useFormattingLocale();
  const liveMarkdown = useLiveThreadLinkLabels(
    props.markdown,
    props.environmentId,
    useLinkedEnvironments(
      hasThreadLinks(props.markdown) ? props.environmentId : null,
      linkedThreadEnvironmentIds(props.markdown, props.environmentId),
    ),
  );
  const conceptMarkdown = props.linkifyConcepts
    ? linkifyAssistantConceptsMarkdown(liveMarkdown)
    : liveMarkdown;
  const [quoteSelection, setQuoteSelection] = useState<{
    markdown: string;
    selectors: ReturnType<typeof collectMobileAssistantTextSelectors>;
  } | null>(null);
  if (quoteSelection !== null && quoteSelection.markdown !== liveMarkdown) setQuoteSelection(null);
  const quoteChoices = quoteSelection?.selectors ?? [];
  const cite = ({ selector }: (typeof quoteChoices)[number]) => {
    if (!props.citationSource || !props.onCiteAssistantText) return;
    setQuoteSelection(null);
    props.onCiteAssistantText({
      version: 1,
      environmentId: props.environmentId,
      ...props.citationSource,
      ...selector,
    });
  };
  const models = useModelMentions(props.environmentId, props.markdown);
  const threadIcons = useThreadChipIcons(props.environmentId, liveMarkdown);
  const withGallery = useFilePreviewGallery();
  const checkpoints = useFileLinkCheckpoints(props.markdown, props.linkHandlers, props.reply);
  const { onImagePress, resolveImageSource } = props.linkHandlers;
  const linkHandlers: MarkdownLinkHandlers = {
    ...props.linkHandlers,
    fileContextMenu: (href) => props.linkHandlers.fileContextMenu(href, checkpoints, props.reply),
    ...(onImagePress
      ? { onImagePress: (href: string) => onImagePress(href, withGallery, props.reply) }
      : {}),
    ...(resolveImageSource
      ? {
          resolveImageSource: (image: MarkdownImageRequest) =>
            resolveImageSource(image, props.reply),
        }
      : {}),
    onLinkPress: (href) => {
      const concept = parseConceptHref(href);
      if (concept && props.onExplain && props.citationSource) {
        props.onExplain({
          messageId: String(props.citationSource.messageId),
          text: concept,
        });
        return;
      }
      props.linkHandlers.onLinkPress(href, props.reply);
    },
    onFileContextMenuAction: (href, actionId) =>
      props.linkHandlers.onFileContextMenuAction(href, actionId, props.reply),
    linkCustomization: (href) =>
      withChipIcon(props.linkHandlers.linkCustomization?.(href), threadIcons.get(href)),
  };

  return (
    <>
      <AssistantMarkdownBlocks
        markdown={conceptMarkdown}
        liveFoldPath={props.liveFoldPath}
        liveFolds={props.liveFolds}
        onCopyThought={props.onCopyThought}
        onExplainText={
          props.onExplain && props.citationSource
            ? (text) => {
                if (!text.trim()) return;
                props.onExplain?.({
                  messageId: String(props.citationSource!.messageId),
                  text,
                });
              }
            : undefined
        }
        onCiteText={
          props.onCiteAssistantText && props.citationSource
            ? (text, path) => {
                if (!text.trim()) return;
                if (text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
                  Dialog.alert(
                    gt`Quote is too long`,
                    gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
                  );
                  return;
                }
                const selectors = collectMobileAssistantTextSelectors(liveMarkdown, path, text, m);
                if (selectors.length === 0) {
                  Dialog.alert(
                    gt`Unable to locate quote`,
                    gt`Select more surrounding text to cite its source accurately.`,
                  );
                  return;
                }
                if (selectors.length === 1) cite(selectors[0]!);
                else setQuoteSelection({ markdown: liveMarkdown, selectors });
              }
            : undefined
        }
        markdownStyles={props.markdownStyles}
        linkHandlers={linkHandlers}
        onUseArtifactTemplate={props.onUseArtifactTemplate}
        renderImage={(image) => props.renderImage(image, props.reply)}
        skills={props.skills}
        models={models}
        readAloud={
          props.readAloudId
            ? {
                id: props.readAloudId,
                markdown: props.markdown,
                readable: props.readAloudReadable ?? false,
              }
            : undefined
        }
      />
      {quoteChoices.length > 0 && props.onCiteAssistantText ? (
        <Sheet title={gt`Choose quote source`} onClose={() => setQuoteSelection(null)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ padding: 20 }}
          >
            <ListSection
              title={gt`This text appears more than once. Choose the passage you selected.`}
            >
              {quoteChoices.map((choice) => (
                <ListActionRow
                  key={choice.selector.start}
                  label={gt`Occurrence ${{ index: choice.index + 1 }} of ${{ count: choice.count }}`}
                  description={`${choice.selector.prefix}${choice.selector.text}${choice.selector.suffix}`}
                  onPress={() => cite(choice)}
                />
              ))}
            </ListSection>
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
});

// Folds split first, so an artifact card inside a fold stays inside it.
function AssistantMarkdownBlocks(props: {
  readonly liveFoldPath?: string | undefined;
  readonly liveFolds?: Map<string, boolean> | undefined;

  readonly markdown: string;
  readonly citationPath?: string;
  readonly onCiteText?: (text: string, path: string) => void;
  readonly onExplainText?: ((text: string) => void) | undefined;
  readonly onCopyThought?: () => void;
  /** The reply's reference definitions, passed down by the enclosing fold. */
  readonly definitions?: ReadonlyArray<string> | undefined;
  readonly markdownStyles: MarkdownStyleSet;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  readonly renderImage: MarkdownImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill> | undefined;
  readonly models: ReturnType<typeof useModelMentions>;
  readonly readAloud?:
    | { readonly id: string; readonly markdown: string; readonly readable: boolean }
    | undefined;
}) {
  const m = useMessages();
  const { blocks, definitions } = useMemo(() => {
    const blocks = splitMarkdownDetails(props.markdown, m).map((block) =>
      block.kind === "details"
        ? block
        : { ...block, segments: splitCodexArtifactTemplateMarkdown(block.markdown) },
    );
    const [first] = blocks;
    // A reply rendered as one document resolves its own references; skip the extra parse.
    const whole = blocks.length === 1 && first?.kind === "markdown" && first.segments.length === 1;
    return {
      blocks,
      definitions: props.definitions ?? (whole ? [] : markdownReferenceDefinitions(props.markdown)),
    };
  }, [m, props.markdown, props.definitions]);
  return blocks.map((block, blockIndex) => {
    if (block.kind === "details") {
      return (
        <MarkdownDetailsFold
          key={`details:${block.sourceOffset}`}
          summary={block.summary}
          initiallyOpen={block.open}
          liveFolds={props.liveFolds}
          liveFoldPath={props.liveFoldPath + "/" + blockIndex}
        >
          <AssistantMarkdownBlocks
            {...props}
            markdown={block.body}
            liveFoldPath={props.liveFoldPath + "/" + blockIndex}
            definitions={definitions}
            citationPath={`${props.citationPath ?? ""}${blockIndex}/`}
          />
        </MarkdownDetailsFold>
      );
    }
    return block.segments.map((segment, segmentIndex) => {
      const offset = block.sourceOffset + segment.sourceOffset;
      if (segment.kind === "artifact-template") {
        return (
          <ArtifactTemplateCard
            key={`artifact-template:${offset}`}
            template={segment.template}
            onUse={props.onUseArtifactTemplate}
          />
        );
      }
      if (segment.markdown.trim().length === 0) return null;
      const markdownProps = {
        markdown: renderCodexInlineDirectivesAsMarkdown(
          withReferenceDefinitions(segment.markdown, definitions),
        ),
        skills: props.skills,
        models: props.models,
        textStyle: props.markdownStyles.nativeTextStyle,
        onCopyThought: props.onCopyThought,
        onExplainText: props.onExplainText,
        onCiteText: props.onCiteText
          ? (text: string) =>
              props.onCiteText?.(text, `${props.citationPath ?? ""}${blockIndex}:${segmentIndex}`)
          : undefined,
        ...props.linkHandlers,
        renderImage: props.renderImage,
      };
      return props.readAloud ? (
        <ReadAloudMarkdownText
          key={`markdown:${offset}`}
          {...markdownProps}
          readAloud={props.readAloud}
        />
      ) : (
        <SelectableMarkdownText key={`markdown:${offset}`} {...markdownProps} />
      );
    });
  });
}

function MarkdownDetailsFold(props: {
  readonly liveFolds?: Map<string, boolean> | undefined;
  readonly liveFoldPath: string;
  readonly summary: string;
  readonly initiallyOpen: boolean;
  readonly children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(
    () => props.liveFolds?.get(props.liveFoldPath) ?? props.initiallyOpen,
  );
  const iconSubtleColor = useUniwindTheme()["--color-icon-subtle"];
  return (
    <View className="my-2 border-y border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.summary}
        accessibilityState={{ expanded }}
        hitSlop={4}
        className="min-h-10 flex-row items-center gap-2 py-2"
        onPress={() => {
          void Haptics.selectionAsync();
          props.liveFolds?.set(props.liveFoldPath, !expanded);
          setExpanded(!expanded);
        }}
      >
        <ThreadDisclosureChevron
          expanded={expanded}
          collapsedDirection="right"
          size={12}
          tintColor={iconSubtleColor}
        />
        <Text className="min-w-0 shrink font-t3-medium text-sm text-foreground">
          {props.summary}
        </Text>
      </Pressable>
      {expanded ? <View className="pb-3 pl-5">{props.children}</View> : null}
    </View>
  );
}

function useMarkdownStyles(): MarkdownStyleSets {
  const { appearance, fontFamilies, monoFontFamily } = useAppearancePreferences();
  const nativeMarkdownTypography = resolveNativeMarkdownTypography(appearance.baseFontSize);
  const theme = useUniwindTheme();
  const markdownBodyColor = theme["--color-md-body"];
  const markdownStrongColor = theme["--color-md-strong"];
  const markdownLinkColor = theme["--color-md-link"];
  const markdownBlockquoteBorder = theme["--color-md-blockquote-border"];
  const markdownCodeBg = theme["--color-md-code-bg"];
  const markdownCodeText = theme["--color-md-code-text"];
  const markdownInlineCodeText = theme["--color-foreground-secondary"];
  const markdownHrColor = theme["--color-md-hr"];
  // Native chip drawing parses opaque hex only, and this role is translucent.
  const contextChipBorderColor = flattenThemeColor(
    theme["--color-border"],
    theme["--color-user-bubble"],
  );
  const markdownUserBodyColor = theme["--color-user-bubble-foreground"];
  const markdownUserCodeBg = theme["--color-md-user-code-bg"];
  const markdownUserCodeText = theme["--color-md-user-code-text"];
  const markdownUserInlineCodeText = theme["--color-user-bubble-foreground-muted"];
  const markdownUserFenceBg = theme["--color-md-user-fence-bg"];
  const regularFontFamily = fontFamilies.regular;
  const boldFontFamily = fontFamilies.bold;

  return {
    user: {
      nativeTextStyle: {
        color: markdownUserBodyColor,
        strongColor: markdownUserBodyColor,
        mutedColor: markdownUserBodyColor,
        linkColor: themeColorWithContrast(markdownLinkColor, theme["--color-user-bubble"]),
        inlineCodeColor: markdownUserInlineCodeText,
        codeColor: markdownUserCodeText,
        codeBackgroundColor: markdownUserCodeBg,
        codeBlockBackgroundColor: markdownUserFenceBg,
        fileTextColor: markdownUserBodyColor,
        quoteMarkerColor: markdownUserBodyColor,
        dividerColor: markdownUserBodyColor,
        contextChipBorderColor,
        fontSize: nativeMarkdownTypography.fontSize,
        lineHeight: nativeMarkdownTypography.lineHeight,
        headingFontSizes: nativeMarkdownTypography.headingFontSizes,
        fontFamily: regularFontFamily,
        headingFontFamily: boldFontFamily,
        boldFontFamily,
        monoFontFamily,
      },
    },
    assistant: {
      nativeTextStyle: {
        color: markdownBodyColor,
        strongColor: markdownStrongColor,
        mutedColor: markdownBodyColor,
        linkColor: markdownLinkColor,
        inlineCodeColor: markdownInlineCodeText,
        codeColor: markdownCodeText,
        codeBackgroundColor: markdownCodeBg,
        codeBlockBackgroundColor: markdownCodeBg,
        fileTextColor: markdownCodeText,
        quoteMarkerColor: markdownBlockquoteBorder,
        dividerColor: markdownHrColor,
        contextChipBorderColor,
        fontSize: nativeMarkdownTypography.fontSize,
        lineHeight: nativeMarkdownTypography.lineHeight,
        headingFontSizes: nativeMarkdownTypography.headingFontSizes,
        fontFamily: regularFontFamily,
        headingFontFamily: boldFontFamily,
        boldFontFamily,
        monoFontFamily,
      },
    },
  };
}

const selectShellTitle = (shell: { readonly title: string } | null) =>
  shell === null ? null : shell.title.trim();

/** Messages from other agents fold to one line so the user's own messages stay easy to find. */
function AgentMessageFoldHeader(props: {
  readonly environmentId: EnvironmentId;
  readonly senderThreadId?: ThreadId;
  /** A linked environment's sender title, for when this client cannot reach it. */
  readonly senderTitle?: string;
  readonly summary: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly iconSubtleColor: ColorValue;
}) {
  const senderShellTitle = useQuietThreadShellSelector(
    props.senderThreadId ? scopeThreadRef(props.environmentId, props.senderThreadId) : null,
    selectShellTitle,
  );
  const gt = useGT();
  const label = senderShellTitle || props.senderTitle?.trim() || gt`Agent`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }}: ${{ summary: props.summary }}`}
      accessibilityHint={
        props.expanded ? gt`Double tap to hide the message.` : gt`Double tap to show the message.`
      }
      accessibilityState={{ expanded: props.expanded }}
      hitSlop={4}
      className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-2"
      onPress={() => {
        void Haptics.selectionAsync();
        props.onToggle();
      }}
    >
      <SymbolView
        name="bubble.left.and.bubble.right"
        size={14}
        weight="medium"
        tintColorClassName="accent-user-bubble-foreground-muted"
        type="monochrome"
      />
      <Text
        numberOfLines={1}
        className="max-w-[50%] shrink-0 font-t3-medium text-sm text-user-bubble-foreground-muted"
      >
        {label}
      </Text>
      <Text numberOfLines={1} className="min-w-0 shrink text-sm text-user-bubble-foreground">
        {props.summary}
      </Text>
      <ThreadDisclosureChevron
        expanded={props.expanded}
        collapsedDirection="down"
        size={11}
        tintColor={props.iconSubtleColor}
      />
    </Pressable>
  );
}

function OpenSenderThreadButton(props: {
  readonly environmentId: EnvironmentId;
  readonly senderThreadId: ThreadId;
  /** In a linked environment, shown only when this client is connected to it. */
  readonly linked?: boolean;
}) {
  const openLinkedThread = useOpenLinkedThread();
  const linkedEnvironment = useEnvironmentPresentation(props.linked ? props.environmentId : null);
  if (props.linked && linkedEnvironment.presentation === null) return null;
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={6}
      onPress={() =>
        openLinkedThread({
          environmentId: String(props.environmentId),
          threadId: String(props.senderThreadId),
        })
      }
    >
      <Text className="font-t3-medium text-xs text-foreground-secondary">
        <T>Open thread</T>
      </Text>
    </Pressable>
  );
}

function ThreadHomeWidgetUnsupported() {
  return (
    <View className="mb-3 gap-1 rounded-[20px] border border-border bg-card-alt p-4">
      <Text className="font-t3-medium text-sm text-foreground">
        <T>Home Screen widget</T>
      </Text>
      <Text className="text-xs text-foreground-secondary">
        <T>Home Screen widgets aren't supported in this app.</T>
      </Text>
    </View>
  );
}

/** Automation prompts are long, repeated runbooks; a folded bubble keeps them out of the way. */
function ThreadAutomationMessageRow(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly context?: OrchestrationMessageContext;
  readonly scheduledTaskId: ScheduledTaskId | undefined;
  readonly timestampLabel: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly bubbleColor: ColorValue;
  readonly bubbleMaxWidth: number | "85%";
  readonly contentMaxWidth: number;
  readonly iconSubtleColor: ColorValue;
  readonly markdownStyles: MarkdownStyleSet;
  readonly reviewCommentColors: ReviewCommentColors;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly renderImage: MarkdownImageRenderer;
  readonly onCancelPendingWorkRowCopy: () => void;
  readonly note: ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const tasks = useEnvironmentQuery(
    props.scheduledTaskId
      ? serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} })
      : null,
  );
  const taskTitle = tasks.data?.tasks.find((task) => task.id === props.scheduledTaskId)?.title;
  const summary = taskTitle ?? props.text.trim().split(/\r?\n/, 1)[0] ?? "";

  return (
    <View className="mb-2 items-end">
      <View
        className="min-w-0 rounded-[20px]"
        style={{
          backgroundColor: props.bubbleColor,
          maxWidth: props.bubbleMaxWidth,
          ...(props.expanded ? { width: props.bubbleMaxWidth } : null),
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Automation: ${{ summary }}`}
          accessibilityHint={
            props.expanded ? gt`Double tap to hide the prompt.` : gt`Double tap to show the prompt.`
          }
          accessibilityState={{ expanded: props.expanded }}
          hitSlop={4}
          className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-2"
          onPress={() => {
            void Haptics.selectionAsync();
            props.onToggle();
          }}
        >
          <SymbolView
            name="calendar.badge.clock"
            size={14}
            weight="medium"
            tintColorClassName="accent-user-bubble-foreground-muted"
            type="monochrome"
          />
          <Text className="font-t3-medium text-sm text-user-bubble-foreground-muted">
            <T>Automation</T>
          </Text>
          <Text numberOfLines={1} className="min-w-0 shrink text-sm text-user-bubble-foreground">
            {summary}
          </Text>
          <ThreadDisclosureChevron
            expanded={props.expanded}
            collapsedDirection="down"
            size={11}
            tintColor={props.iconSubtleColor}
          />
        </Pressable>
        {props.expanded ? (
          <View className="px-3.5 pb-2.5">
            <MarkdownImageAvailableWidthContext value={props.contentMaxWidth}>
              <UserMessageContent
                text={props.text}
                environmentId={props.environmentId}
                context={props.context}
                markdownStyles={props.markdownStyles}
                reviewCommentColors={props.reviewCommentColors}
                skills={props.skills}
                linkHandlers={props.linkHandlers}
                renderImage={props.renderImage}
                onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
              />
            </MarkdownImageAvailableWidthContext>
          </View>
        ) : null}
      </View>
      {props.note}
      {props.expanded ? (
        <View className="mt-1 flex-row items-center justify-end gap-2 pr-0.5">
          {props.scheduledTaskId ? (
            <Pressable
              accessibilityRole="link"
              hitSlop={6}
              onPress={() => openSettings(navigation, "SettingsScheduledTasks")}
            >
              <Text className="font-t3-medium text-xs text-foreground-secondary">
                <T>Open automation</T>
              </Text>
            </Pressable>
          ) : null}
          <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
            {props.timestampLabel}
          </Text>
          <UserMessageCopyButton
            text={props.text}
            onBeforeCopy={props.onCancelPendingWorkRowCopy}
            onCopy={undefined}
            tintColor={props.iconSubtleColor}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Leads with why T3 Code compacted, when it did so without being asked. */
function compactionLabel(
  label: string,
  title: string | undefined,
  item: OrchestrationV2ProjectedTurnItem["item"],
  m: ReturnType<typeof useMessages>,
  locale: string,
) {
  const compacted =
    item.type === "compaction" &&
    item.status !== "failed" &&
    item.status !== "cancelled" &&
    item.status !== "interrupted" &&
    !isOrchestrationV2WorkActive(item.status);
  const tokens = compacted ? contextCompactionTokenCounts(item, locale) : null;
  const text =
    title === undefined || !compacted
      ? label
      : tokens
        ? m(msg`${{ title }} ${{ before: tokens.before }} → ${{ after: tokens.after }} tokens`)
        : title;
  // Non-breaking spaces keep "549K → 16.8K tokens" on one line when the label wraps.
  return text.replace(/ (→|tokens)/g, "\u00A0$1").replace(/→ /g, "→\u00A0");
}

function RunFoldWorking(props: {
  environmentId: EnvironmentId;
  startedAt: string;
  rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
}) {
  const nowMs = toServerClock(props.environmentId, useVisibleSecondClock(true));
  const gt = useGT();
  const messages = useMessages();
  return (
    <Text
      key={props.rowSizing.textSizeKey}
      numberOfLines={1}
      className="shrink font-t3-medium text-sm tabular-nums text-foreground-muted"
    >
      {gt`Working for ${{
        duration: formatWholeSecondsDuration(nowMs - Date.parse(props.startedAt), messages),
      }}`}
    </Text>
  );
}

const QUESTION_TOGGLE_WIDTH = 48;
const USER_BUBBLE_SHAPE = "min-w-0 rounded-[20px]";

function VisibleAnswer(props: {
  readonly id: MessageId;
  readonly record: ReturnType<typeof useAssistantHistory>["record"];
}) {
  const visible = useContext(ThreadMediaVisibleContext);
  const { id, record } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A fast scroll through an answer does not count as reading it.
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => record([id], "seen"), 600);
    return () => clearTimeout(timer);
  }, [id, record, visible]);
  return null;
}

// Let the virtual list own the lifetime of side chat subscriptions, even in a large inbox.
function AssistantTopicPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly expanded: boolean;
  readonly render: (rows: ReturnType<typeof assistantExchange>) => ReactNode;
}) {
  const ref = scopeThreadRef(props.environmentId, props.threadId);
  const items = useTimelineVisibleTurnItems(ref);
  const [cache] = useState(createThreadFeedCache);
  const exchange = assistantExchange(buildThreadFeed(items, { cache }));
  useChatImages(props.environmentId, exchange);
  return props.render(props.expanded ? exchange : exchange.slice(0, 1));
}

function TopicSwipe(props: {
  readonly open: (() => void) | undefined;
  readonly expanded: boolean;
  readonly children: ReactNode;
}) {
  const open = props.open;
  const swipe = usePanGesture({
    enabled: open !== undefined,
    activeOffsetX: [-22, 22],
    failOffsetY: [-12, 12],
    runOnJS: true,
    onDeactivate: (event) => {
      if (!event.canceled && Math.abs(event.translationX) >= 55) open?.();
    },
  });
  if (!open) return props.children;
  return (
    <GestureDetector gesture={swipe}>
      <View
        collapsable={false}
        style={{ direction: "ltr" }}
        className={props.expanded ? "max-w-full items-end" : "w-full"}
      >
        {props.children}
      </View>
    </GestureDetector>
  );
}

function QuestionChevron(props: {
  readonly turn: SharedValue<number>;
  readonly color: ColorValue;
}) {
  const { turn } = props;
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 180}deg` }] }));
  return (
    <Animated.View style={style}>
      <SymbolView name="chevron.down" size={14} tintColor={props.color} />
    </Animated.View>
  );
}

function LiteQuestionBubble(props: {
  readonly topic: string | undefined;
  readonly unread: boolean;
  readonly openTopic: (() => void) | undefined;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly bubbleColor: ColorValue;
  readonly iconColor: ColorValue;
  readonly maxWidth: number | "85%";
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly text: string;
  readonly attachment: ChatAttachment | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { expanded, attachment, openTopic } = props;
  // Lives here because unfolding swaps the bubble's view, and the chevron in the new one turns on.
  const turn = useDerivedValue<number>(() =>
    withTiming(expanded ? 1 : 0, {
      duration: MOBILE_MOTION.enter,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    }),
  );
  const actions = openTopic
    ? {
        accessibilityActions: [{ name: "openTopic", label: gt`Open conversation` }],
        onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => {
          if (event.nativeEvent.actionName === "openTopic") openTopic();
        },
        onLongPress: openTopic,
      }
    : {};
  const style = { backgroundColor: props.bubbleColor, maxWidth: props.maxWidth };
  const arrow = <QuestionChevron turn={turn} color={props.iconColor} />;
  if (expanded)
    return (
      <View
        style={style}
        className={cn(
          USER_BUBBLE_SHAPE,
          "min-h-[48px] shrink flex-row items-start",
          openTopic && "border border-primary/15",
        )}
      >
        <Pressable
          accessibilityRole="button"
          {...actions}
          accessibilityLabel={
            props.topic
              ? gt`Collapse question, ${{ question: props.topic }}`
              : gt`Collapse question and answer`
          }
          accessibilityState={{ expanded }}
          style={{ width: QUESTION_TOGGLE_WIDTH }}
          className="h-[48px] items-center justify-center active:opacity-60"
          onPress={props.onToggle}
        >
          {arrow}
        </Pressable>
        <View className="min-w-0 shrink items-end self-center">{props.children}</View>
      </View>
    );
  const text = composerFileLinksToPlainText(
    replaceComposerContextReferences(props.text, (ref) => ref.label),
  ).trim();
  const voice = attachment?.mimeType.startsWith("audio/");
  const duration = attachment && voice ? voiceMessageDuration(attachment) : null;
  const seconds = duration === null ? null : Math.round(duration);
  const time =
    seconds === null
      ? ""
      : " · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const label = text || (voice ? gt`Voice message` + time : attachment?.name || gt`Message`);
  const direction = markdownProseDirection(label) ?? textDirection(label);
  if (openTopic) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.unread ? gt`Unread reply, ${{ question: label }}` : label}
        accessibilityHint={gt`Tap to expand. Hold or swipe to open the conversation.`}
        accessibilityState={{ expanded }}
        {...actions}
        onPress={props.onToggle}
        className="min-h-[48px] w-full flex-row items-center gap-2.5 border-b border-border-subtle px-1 py-1 active:opacity-60"
      >
        {arrow}
        {attachment ? (
          <SymbolView
            name={voice ? "mic" : attachment.type === "image" ? "photo" : "doc.text"}
            size={15}
            tintColor={props.iconColor}
          />
        ) : null}
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className={cn(
            "min-w-0 flex-1 text-sm",
            props.unread ? "font-t3-medium text-foreground" : "text-foreground-muted",
          )}
          style={{ textAlign: "right", writingDirection: direction ?? "auto" }}
        >
          {withTextDirectionMark(label.replace(/\s+/g, " "), direction)}
        </Text>
        {props.unread ? <View className="size-2 rounded-full bg-primary" /> : null}
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...actions}
      accessibilityHint={gt`Show question and answer`}
      accessibilityState={{ expanded }}
      style={style}
      className={cn(
        USER_BUBBLE_SHAPE,
        "min-h-[48px] shrink flex-row items-center py-2.5 pr-3.5 active:opacity-70",
      )}
      onPress={props.onToggle}
    >
      <View style={{ width: QUESTION_TOGGLE_WIDTH }} className="items-center">
        {arrow}
      </View>
      {attachment ? (
        <View className="mr-2">
          <SymbolView
            name={voice ? "mic" : attachment.type === "image" ? "photo" : "doc.text"}
            size={17}
            tintColor={props.iconColor}
          />
        </View>
      ) : null}
      <Text
        className="min-w-0 shrink text-user-bubble-foreground"
        style={{
          fontSize: props.fontSize,
          lineHeight: props.lineHeight,
          direction,
          writingDirection: direction ?? "auto",
        }}
        numberOfLines={2}
        ellipsizeMode="tail"
      >
        {withTextDirectionMark(label, direction)}
      </Text>
    </Pressable>
  );
}

function RunFoldButton({
  entry,
  environmentId,
  threadId,
  onToggle,
  rowSizing,
  iconColor,
}: {
  entry: Extract<ThreadFeedEntry, { type: "run-fold" }>;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onToggle: (runId: RunId) => void;
  rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  iconColor: ColorValue;
}) {
  const gt = useGT();
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const anchorsKey = entry.deferredWorkItemIds?.join("\n") ?? "";
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (!anchorsKey) return;
    void Promise.all(
      anchorsKey
        .split("\n")
        .map((workAnchorId) => loadWork({ environmentId, input: { threadId, workAnchorId } })),
    ).then((results) =>
      setFailed(
        results.some((result) => result._tag === "Failure" || result.value._tag === "error"),
      ),
    );
  };
  const loadOnExpand = useEffectEvent(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restored expanded folds load their deferred server history on mount.
  useEffect(() => {
    if (entry.expanded && anchorsKey && environmentId && threadId) loadOnExpand();
  }, [entry.expanded, anchorsKey, environmentId, threadId]);
  const error = anchorsKey && failed ? gt`Couldn't load work. Tap to retry.` : null;
  const loading = entry.expanded && anchorsKey !== "" && !failed;
  const toggle = () => {
    setFailed(false);
    if (error && entry.expanded) load();
    else onToggle(entry.runId);
  };

  return (
    <View className="min-w-0 flex-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: entry.expanded, busy: loading }}
        onPress={toggle}
        hitSlop={4}
        className="min-w-0 flex-1 flex-row items-center gap-2"
        style={{
          minHeight: Math.max(
            entry.collapsibleWhileWorking
              ? 48
              : entry.workingSince || entry.agents
                ? 44
                : TURN_FOLD_HEIGHT - 3.5,
            rowSizing.estimatedRowHeight,
          ),
        }}
      >
        {entry.workingSince ? (
          <RunFoldWorking
            environmentId={environmentId}
            startedAt={entry.workingSince}
            rowSizing={rowSizing}
          />
        ) : (
          <Text
            key={rowSizing.textSizeKey}
            numberOfLines={1}
            className="shrink font-t3-medium text-sm tabular-nums text-foreground-muted"
          >
            {entry.label}
            {error ? ` · ${error}` : ""}
          </Text>
        )}
        <ThreadDisclosureChevron
          expanded={entry.expanded}
          collapsedDirection="right"
          size={15}
          tintColor={iconColor}
        />
      </Pressable>
      {loading ? (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          className="gap-2 px-1 pb-2"
        >
          {(["40%", "60%", "33%"] as const).map((width) => (
            <View key={width} className="flex-row items-center gap-2">
              <View className="size-3 rounded bg-subtle-strong" />
              <View className="h-2.5 rounded-full bg-subtle-strong" style={{ width }} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile-assistant-message-text:empty"),
);

type AssistantMessageRowProps = {
  readonly message: Extract<ThreadFeedRow, { type: "message" }>["message"];
  readonly detailRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly threadTitle: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly showAssistantMeta: boolean;
  readonly failedRun: boolean;
  readonly markdownContentWidth: number;
  readonly markdownStyles: MarkdownStyleSet;
  readonly markdownLinkHandlers: MarkdownLinkHandlers;
  readonly renderMarkdownImage: ReplyImageRenderer;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly onCiteAssistantText?: (citation: AssistantCitation) => void;
  readonly onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  readonly canOperateThread?: boolean | undefined;
  readonly isLatestAssistantMessage?: boolean | undefined;
  readonly onSubmitAssistantChoice?:
    | ((replyText: string, choiceId: string) => Promise<boolean>)
    | undefined;
  readonly activeExplain?: AssistantExplainTarget | null | undefined;
  readonly onExplain?:
    | ((input: {
        readonly messageId: string;
        readonly text: string;
        readonly contextSnippet?: string;
      }) => void)
    | undefined;
  readonly onCloseExplain?: (() => void) | undefined;
  readonly onRetryExplain?: (() => void) | undefined;
  readonly onOpenExplainSideChat?: ((sideChatRef: ScopedThreadRef) => void) | undefined;
  readonly explainRuntimeMode?: import("@t3tools/contracts/providerPolicy").RuntimeMode | undefined;
  readonly explainModelSelection?:
    | import("@t3tools/contracts/modelSelection").ModelSelection
    | undefined;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
  readonly onCancelPendingWorkRowCopy: () => void;
  readonly formatMessageTime: (input: string) => string;
  readonly replyActionColor: string | ColorValue;
  readonly replyActionSize: { readonly button: number; readonly icon: number };
  readonly markdownFolds: Map<string, boolean>;
  readonly liveFoldPath: string;
};

/**
 * Isolated leaf that subscribes to `assistantMessageTextAtom` while streaming, so
 * assistant text deltas only re-render this row instead of `ThreadFeed` or its parent screen.
 */
const AssistantMessageRow = memo(function AssistantMessageRow(props: AssistantMessageRowProps) {
  const m = useMessages();
  const parentGallery = useContext(FilePreviewGallery);
  const { message, detailRef, attachments, showAssistantMeta, failedRun, replyActionColor } = props;
  const itemId = message.projectedItem?.item.id;
  const liveText = useAtomValue(
    message.streaming && detailRef !== null && itemId !== undefined
      ? environmentThreadDetails.assistantMessageTextAtom(detailRef, itemId)
      : EMPTY_ASSISTANT_MESSAGE_TEXT_ATOM,
  );
  const renderedText = liveText ?? message.text;
  // Only an agent's reply holds a Codex question block; plans and reasoning stay as written.
  const shownMarkdown = useMemo(() => blankCodexQuestionFences(renderedText), [renderedText]);
  if (renderedText.trim().length === 0 && attachments.length === 0) {
    return null;
  }

  // Android does not reposition children after maxWidth clamps bubbles; definite width prevents wide-block overlap.
  const hasWideBlock = hasWideMarkdownBlock(renderedText, WIDE_MARKDOWN_BLOCK_OPTIONS);
  const readAloudId = `${props.environmentId}:${props.threadId}:${message.id}`;
  const enterAnimated = isFreshTimestamp(message.createdAt);
  const content = (
    <Animated.View
      className={cn(
        showAssistantMeta && !failedRun ? "mb-5 px-1" : "mb-1 px-1",
        hasWideBlock && "w-full",
      )}
      {...(enterAnimated ? { entering: FadeIn.duration(220) } : {})}
    >
      {renderedText.trim().length > 0 ? (
        <MarkdownImageAvailableWidthContext value={props.markdownContentWidth}>
          <AssistantMarkdownContent
            markdown={shownMarkdown}
            environmentId={props.environmentId}
            citationSource={{ threadId: props.threadId, messageId: message.id }}
            onCiteAssistantText={props.onCiteAssistantText}
            onExplain={props.onExplain}
            linkifyConcepts={showAssistantMeta && !message.streaming}
            liveFolds={props.markdownFolds}
            liveFoldPath={props.liveFoldPath}
            markdownStyles={props.markdownStyles}
            linkHandlers={props.markdownLinkHandlers}
            reply={message.projectedItem}
            onUseArtifactTemplate={props.onUseArtifactTemplate}
            renderImage={props.renderMarkdownImage}
            skills={props.skills}
            readAloudId={readAloudId}
            readAloudReadable={showAssistantMeta}
          />
        </MarkdownImageAvailableWidthContext>
      ) : null}
      {(() => {
        const submitChoice = props.onSubmitAssistantChoice;
        if (!submitChoice) return null;
        return splitAssistantChoices(renderedText)
          .filter((part) => part.kind === "choices")
          .map((part) => (
            <AssistantChoicesCard
              key={`choice:${part.sourceOffset}`}
              block={part.block}
              isLatestAssistantMessage={props.isLatestAssistantMessage === true}
              canOperate={props.canOperateThread === true}
              onSubmitChoice={submitChoice}
            />
          ));
      })()}
      {props.activeExplain &&
      props.activeExplain.messageId === String(message.id) &&
      props.onCloseExplain &&
      props.onRetryExplain &&
      props.onOpenExplainSideChat &&
      props.explainRuntimeMode &&
      props.explainModelSelection ? (
        <AssistantExplainBubble
          target={props.activeExplain}
          onClose={props.onCloseExplain}
          onRetry={props.onRetryExplain}
          onOpenSideChat={props.onOpenExplainSideChat}
          runtimeMode={props.explainRuntimeMode}
          modelSelection={props.explainModelSelection}
        />
      ) : null}
      <MessageAttachmentList
        attachments={attachments}
        environmentId={props.environmentId}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
      />
      {showAssistantMeta ? (
        // Shared actions keep web's order; Share stands where web has Reply.
        <View className="mt-1 flex-row flex-wrap items-center gap-1">
          <CopyTextButton
            accessibilityLabel={m(msg("Copy message"))}
            text={renderedText}
            onBeforeCopy={props.onCancelPendingWorkRowCopy}
            tintColor={replyActionColor}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
          />
          {message.projectedItem ? (
            <AssistantForkButton
              environmentId={props.environmentId}
              iconColor={replyActionColor}
              buttonSize={props.replyActionSize.button}
              iconSize={props.replyActionSize.icon}
              projectedItem={message.projectedItem}
              sourceTitle={props.threadTitle}
            />
          ) : null}
          <AssistantShareButton
            text={renderedText}
            iconColor={replyActionColor}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
          />
          <ReadAloudButton
            id={readAloudId}
            text={renderedText}
            buttonSize={props.replyActionSize.button}
            iconSize={props.replyActionSize.icon}
            windowsDrivePaths={props.markdownLinkHandlers.windowsDrivePaths}
          />
          <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
            {props.formatMessageTime(message.updatedAt)}
          </Text>
        </View>
      ) : null}
    </Animated.View>
  );

  const gallery =
    message.streaming && liveText !== null && liveText !== message.text
      ? messageImageGallery(
          { ...message, text: renderedText },
          {
            environmentId: props.environmentId,
            threadId: props.threadId,
            workspaceRoot: props.workspaceRoot,
          },
        )
      : parentGallery;

  return <FilePreviewGallery value={gallery}>{content}</FilePreviewGallery>;
});

function renderFeedEntry(
  info: { item: GroupedThreadFeedRow; index: number },
  props: Pick<
    ThreadFeedProps,
    | "detailRef"
    | "environmentId"
    | "onOpenAgents"
    | "onUseArtifactTemplate"
    | "canCiteInThread"
    | "onCiteAssistantText"
    | "skills"
    | "dispatchingMessageId"
    | "onEditPendingMessage"
    | "threadId"
    | "workspaceRoot"
    | "worktreeSetup"
  > & {
    /** The fold row of the turn the worktree setup handed off to. */
    readonly setupFoldRowId: string | null;
    readonly setupDetailsOpen: boolean;
    readonly onOpenSetupDetails: () => void;
    readonly pendingFoldMessageId: string | null;
    readonly formatMessageTime: (input: string) => string;
    readonly measuredFolds: Map<string, boolean | null>;
    readonly markdownFolds: Map<string, boolean>;
    readonly liveWorkReaders: Map<string, () => string>;
    readonly copiedRowId: string | null;
    readonly expandedWorkRows: Record<string, boolean>;
    readonly workRowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
    readonly workGroupScrollPositions: Map<string, ThreadWorkGroupScrollPosition>;
    readonly expandedWorkRowHeights: Map<string, number>;
    readonly onWorkGroupResize: (key: string, height: number) => void;
    readonly unsettledTurnId: RunId | null;
    readonly runlessWorkActive: boolean;
    readonly compactionLabelsByEntryId: ReadonlyMap<string, { title: string; compacting: string }>;
    readonly locale: string;
    readonly onCancelPendingWorkRowCopy: () => void;
    readonly onCopyWorkRow: (request: WorkRowCopyRequest) => void;
    readonly onToggleWorkGroup: (groupId: string, anchorKey: string) => void;
    readonly onToggleWorkRow: (rowId: string, anchorKey: string) => void;
    readonly onToggleToolRow: (rowId: string, anchorKey: string, groupId?: string) => void;
    readonly onToggleUserMessage: (rowId: string, anchorKey: string) => void;
    readonly onOpenTopic: ((message: ThreadFeedMessage) => void) | undefined;
    readonly onToggleQuestion: (id: MessageId, open: boolean) => void;
    readonly unreadQuestion: boolean;
    readonly recordAnswer: ReturnType<typeof useAssistantHistory>["record"] | undefined;
    readonly onToggleTurnFold: (runId: RunId) => void;
    readonly onPressPreview: (source: FilePreviewSource) => void;
    readonly onPlaybackStart: () => void;
    readonly markdownLinkHandlers: MarkdownLinkHandlers;
    readonly renderMarkdownImage: ReplyImageRenderer;
    readonly renderViewedImage: ViewedImageRenderer;
    readonly renderReasoning: RenderReasoning;
    readonly iconSubtleColor: string | import("react-native").ColorValue;
    readonly replyActionColor: string | import("react-native").ColorValue;
    readonly replyActionSize: { readonly button: number; readonly icon: number };
    readonly screenColor: string;
    readonly userBubbleColor: string | import("react-native").ColorValue;
    readonly markdownStyles: MarkdownStyleSets;
    readonly reviewCommentColors: ReviewCommentColors;
    readonly reviewCommentBubbleWidth: number;
    readonly themeAppearance: "light" | "dark";
    readonly duoColumns: boolean;
    readonly userBubbleMaxWidth: number;
    readonly markdownContentWidth: number;
    readonly contentWidth: number;
    readonly threadTitle: string;
    readonly workflowOpening: WorkflowOpening | null;
    readonly canOperateThread: boolean;
    readonly latestOpenChoiceMessageId: string | null;
    readonly onSubmitAssistantChoice:
      | ((replyText: string, choiceId: string) => Promise<boolean>)
      | undefined;
    readonly activeExplain: AssistantExplainTarget | null;
    readonly onExplain:
      | ((input: {
          readonly messageId: string;
          readonly text: string;
          readonly contextSnippet?: string;
        }) => void)
      | undefined;
    readonly onCloseExplain: () => void;
    readonly onRetryExplain: () => void;
    readonly onOpenExplainSideChat: (sideChatRef: ScopedThreadRef) => void;
    readonly explainRuntimeMode:
      | import("@t3tools/contracts/providerPolicy").RuntimeMode
      | undefined;
    readonly explainModelSelection:
      | import("@t3tools/contracts/modelSelection").ModelSelection
      | undefined;
    readonly m: ReturnType<typeof useMessages>;
  },
) {
  const entry = info.item;
  if (entry.type === "message" && entry.topicThreadId) {
    const threadId = entry.topicThreadId;
    const expanded = entry.questionExpanded === true;
    const ref = scopeThreadRef(props.environmentId, threadId);
    return (
      <AssistantTopicPreview
        environmentId={props.environmentId}
        threadId={threadId}
        expanded={expanded}
        render={([question, answer]) => {
          const { topicThreadId: _topic, ...slot } = entry;
          const topicProps = {
            ...props,
            threadId,
            detailRef: ref,
            onExplain: undefined,
            onToggleQuestion: () => props.onToggleQuestion(entry.message.id, expanded),
          };
          return (
            <>
              {renderFeedEntry(
                { ...info, item: { ...slot, message: question?.message ?? entry.message } },
                topicProps,
              )}
              {answer && !answer.message.streaming && props.recordAnswer ? (
                <VisibleAnswer id={entry.message.id} record={props.recordAnswer} />
              ) : null}
              {answer
                ? renderFeedEntry(
                    { ...info, item: { ...slot, ...answer, terminalAssistant: true } },
                    topicProps,
                  )
                : null}
            </>
          );
        }}
      />
    );
  }
  const { markdownStyles, iconSubtleColor, userBubbleColor, m } = props;

  if (entry.type === "guest-pending") {
    return (
      <ThreadGuestPendingMessage
        threadRef={scopeThreadRef(props.environmentId, props.threadId)}
        guestName={entry.guestName}
        message={entry.message}
        bubbleMaxWidth={props.duoColumns ? "85%" : props.userBubbleMaxWidth}
        renderAttachments={(attachments) => (
          <MessageAttachmentList
            attachments={attachments}
            environmentId={props.environmentId}
            onPressPreview={props.onPressPreview}
            onPlaybackStart={props.onPlaybackStart}
          />
        )}
      />
    );
  }

  if (entry.type === "pending-fold") {
    return (
      <View className="mb-1 flex-row items-center border-b border-border-subtle px-2">
        <View
          className="min-h-11 min-w-0 flex-1 flex-row items-center"
          style={{
            minHeight: Math.max(TURN_FOLD_HEIGHT - 3.5, props.workRowSizing.estimatedRowHeight),
          }}
        >
          <Text
            key={props.workRowSizing.textSizeKey}
            numberOfLines={1}
            className="shrink font-t3-medium text-sm text-foreground-muted"
          >
            {m(msg({ context: "message not yet sent" })`Pending`)}
          </Text>
        </View>
      </View>
    );
  }

  if (entry.type === "run-fold") {
    const active = !entry.expanded && entry.agents?.active;
    const count = !entry.expanded && (active || entry.agents?.total);
    const agentsLabel = entry.agentsOnly
      ? entry.label
      : !count
        ? null
        : active
          ? m(
              msg`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`,
            )
          : m(
              msg`${plural({ count }, { one: part`${{ count }} agent`, other: part`${{ count }} agents` })}`,
            );
    return (
      <View className="mb-1 flex-row items-center border-b border-border-subtle px-2">
        {entry.agentsOnly ? null : entry.workingSince &&
          !entry.agents &&
          !entry.collapsibleWhileWorking ? (
          <View className="min-h-11 min-w-0 flex-1 flex-row items-center">
            <RunFoldWorking
              environmentId={props.environmentId}
              startedAt={entry.workingSince}
              rowSizing={props.workRowSizing}
            />
          </View>
        ) : (
          <RunFoldButton
            key={entry.id}
            entry={entry}
            environmentId={props.environmentId}
            threadId={props.threadId}
            onToggle={props.onToggleTurnFold}
            rowSizing={props.workRowSizing}
            iconColor={iconSubtleColor}
          />
        )}
        {agentsLabel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(msg`Open agents, ${{ agents: agentsLabel }}`)}
            accessibilityHint={m(msg("Opens this turn's subagents"))}
            onPress={props.onOpenAgents}
            className="min-h-[44px] max-w-[52%] flex-row items-center gap-1 pl-2 active:opacity-70"
          >
            <Text numberOfLines={1} className="shrink font-t3-medium text-sm text-foreground-muted">
              {agentsLabel}
            </Text>
            <SymbolView name="chevron.right" size={12} tintColor={iconSubtleColor} />
          </Pressable>
        ) : null}
        {props.worktreeSetup && entry.id === props.setupFoldRowId ? (
          <WorktreeSetupFoldChip
            {...props.worktreeSetup}
            detailsOpen={props.setupDetailsOpen}
            onOpenDetails={props.onOpenSetupDetails}
          />
        ) : null}
      </View>
    );
  }

  if (entry.type === "thinking") {
    return (
      <ThreadThinkingRow
        detailRef={props.detailRef}
        rowSizing={props.workRowSizing}
        iconSubtleColor={iconSubtleColor}
        label={entry.label}
        waitingOnSubagents={entry.waitingOnSubagents}
        providerStartingLabel={entry.providerStartingLabel}
        providerStartingDriver={entry.providerStartingDriver}
        streamingSource={entry.streamingSource}
      />
    );
  }

  if (entry.type === "html-render") {
    return (
      <ThreadHtmlRender
        citeItemId={props.canCiteInThread ? entry.itemId : undefined}
        onCite={
          props.onCiteAssistantText &&
          ((text) =>
            props.onCiteAssistantText?.(htmlRenderCitation(props, entry.itemId, text)) ?? false)
        }
        environmentId={props.environmentId}
        threadId={props.threadId}
        render={entry.render}
        frameWidth={props.contentWidth}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "home-widget") return <ThreadHomeWidgetUnsupported />;

  if (entry.type === "sent-message") {
    return (
      <View className="mb-1 px-1">
        <MarkdownImageAvailableWidthContext value={props.markdownContentWidth}>
          <AssistantMarkdownContent
            markdown={entry.text}
            liveFolds={props.markdownFolds}
            liveFoldPath={entry.id}
            environmentId={props.environmentId}
            citationSource={{ threadId: props.threadId, messageId: MessageId.make(entry.itemId) }}
            onCiteAssistantText={props.onCiteAssistantText}
            markdownStyles={markdownStyles.assistant}
            linkHandlers={props.markdownLinkHandlers}
            onUseArtifactTemplate={props.onUseArtifactTemplate}
            renderImage={props.renderMarkdownImage}
            skills={props.skills}
          />
        </MarkdownImageAvailableWidthContext>
        {entry.text.trim().length > 0 ? (
          <View className="mt-1 flex-row items-center gap-1">
            <CopyTextButton
              accessibilityLabel={m(msg("Copy message"))}
              text={entry.text}
              onBeforeCopy={props.onCancelPendingWorkRowCopy}
              tintColor={props.replyActionColor}
              buttonSize={props.replyActionSize.button}
              iconSize={props.replyActionSize.icon}
            />
          </View>
        ) : null}
      </View>
    );
  }

  if (entry.type === "viewed-images") {
    const thumbnailWidth = Math.floor((props.contentWidth - VIEWED_IMAGE_GAP) / 2);
    return (
      <View className="flex-row flex-wrap pb-2" style={{ gap: VIEWED_IMAGE_GAP }}>
        {entry.images.map(({ path, pending, dimensions }) => (
          <View key={path} style={{ width: thumbnailWidth }}>
            {pending ? (
              // The running Read may not have written the file yet, so hold its frame unrequested.
              <ThreadMarkdownImageView
                uri={null}
                sourceKey={path}
                unavailable={false}
                alt={null}
                onPressPreview={props.onPressPreview}
              />
            ) : (
              props.renderViewedImage(path, dimensions, thumbnailWidth)
            )}
          </View>
        ))}
      </View>
    );
  }

  if (entry.type === "mcp-app") {
    return (
      <ThreadMcpApp
        key={entry.app.attachmentId}
        environmentId={props.environmentId}
        threadId={entry.sourceThreadId}
        conversationThreadId={props.threadId}
        itemId={entry.itemId}
        revision={entry.revision}
        app={entry.app}
        width={props.contentWidth}
      />
    );
  }

  if (entry.type === "work-toggle") {
    return (
      <ThreadWorkGroupToggle
        detailRef={props.detailRef}
        environmentId={props.environmentId}
        rowSizing={props.workRowSizing}
        expanded={entry.expanded}
        hiddenCount={entry.hiddenCount}
        iconSubtleColor={iconSubtleColor}
        summary={entry.summary}
        summaryKind={entry.summaryKind}
        themeAppearance={props.themeAppearance}
        toolSurface={entry.toolSurface}
        toolIcon={entry.toolIcon}
        toolSourceKey={entry.toolSourceKey}
        summaryToolIcon={entry.summaryToolIcon}
        hasFailure={entry.hasFailure}
        shimmer={entry.shimmer}
        thought={entry.thought}
        streamingThoughtItemId={entry.streamingThoughtItemId}
        onToggle={() => props.onToggleWorkGroup(entry.groupId, entry.id)}
      />
    );
  }

  if (entry.type === "activity-group" && isContextHandoffActivityGroup(entry)) {
    return (
      <ThreadHandoffRow
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
        surfaceColor={props.screenColor}
      />
    );
  }

  if (entry.type === "activity-group" && isSecretRequestActivityGroup(entry)) {
    return (
      <SecretRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isFeedbackRequestActivityGroup(entry)) {
    return (
      <FeedbackRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isHandoffRequestActivityGroup(entry)) {
    return (
      <HandoffRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isLinkRequestActivityGroup(entry)) {
    return (
      <LinkRequestCard
        environmentId={props.environmentId}
        projectedItem={entry.activities[0]!.projectedItem}
        iconColor={iconSubtleColor}
      />
    );
  }

  if (entry.type === "activity-group" && isContextCompactionActivityGroup(entry)) {
    const label = entry.activities[0]!.summary;
    const item = entry.activities[0]!.projectedItem.item;
    const active =
      props.unsettledTurnId !== null &&
      entry.runId === props.unsettledTurnId &&
      item.status === "running";
    const labels = props.compactionLabelsByEntryId.get(entry.id);
    const failure =
      item.type === "compaction" && item.status === "failed" ? item.summary?.trim() : undefined;
    return (
      <ThreadContextDivider
        label={
          failure
            ? `${label} · ${failure}`
            : active && labels
              ? labels.compacting
              : compactionLabel(label, labels?.title, item, m, props.locale)
        }
        icon={
          item.status === "failed" ? "exclamationmark.circle" : "arrow.down.right.and.arrow.up.left"
        }
        iconColor={iconSubtleColor}
        active={active}
        failed={item.status === "failed"}
      />
    );
  }

  if (entry.type === "message") {
    const { message } = entry;
    const isUser = message.role === "user";
    const presentation = resolveUserMessagePresentation(message);
    const styles = isUser ? markdownStyles.user : markdownStyles.assistant;
    const attachments = message.attachments ?? [];
    const pendingAttachments = entry.pendingMessage?.attachments ?? [];
    const renderedText = isUser
      ? withoutVoiceReferences(
          presentation.text,
          message.context,
          attachments.length > 0 ? attachments : pendingAttachments,
        )
      : presentation.text;
    const hasReviewCommentContext = presentation.text.includes("<review_comment");
    // Android does not reposition children after maxWidth clamps bubbles; definite width prevents wide-block overlap.
    const hasWideBlock = hasWideMarkdownBlock(renderedText, WIDE_MARKDOWN_BLOCK_OPTIONS);
    const showAssistantMeta =
      entry.terminalAssistant &&
      !feedReplyIsInProgress(message, {
        unsettledRunId: props.unsettledTurnId,
        runlessWorkActive: props.runlessWorkActive,
      });
    const modelSwitch =
      message.projectedItem?.item.type === "user_message"
        ? message.projectedItem.item.modelSwitch
        : undefined;
    const modelSwitchNote = modelSwitch ? (
      <ThreadModelSwitchNote environmentId={props.environmentId} modelSwitch={modelSwitch} />
    ) : null;

    if (isUser && props.workflowOpening?.messageId === message.id) {
      return (
        <>
          <ThreadWorkflowOpening
            environmentId={props.environmentId}
            threadId={props.threadId}
            opening={props.workflowOpening}
          />
          {modelSwitchNote ? <View className="items-end">{modelSwitchNote}</View> : null}
        </>
      );
    }
    if (isUser && isThreadMoveMessage(message)) {
      return (
        <>
          <ThreadMovedDivider
            fromEnvironmentId={message.linkedSender?.environmentId}
            toEnvironmentId={props.environmentId}
            iconColor={iconSubtleColor}
          />
          {modelSwitchNote ? <View className="items-end">{modelSwitchNote}</View> : null}
        </>
      );
    }
    if (isCompactionCommandFeedEntry(entry)) {
      // Stands in for the compaction item until the provider reports it.
      const active = props.unsettledTurnId !== null && message.runId === props.unsettledTurnId;
      const reason = idleCompactionOf(message);
      return (
        <ThreadContextDivider
          label={
            !active
              ? m(msg("Context compaction"))
              : reason === undefined
                ? m(msg("Compacting context"))
                : props.m(IDLE_COMPACTING_LABELS[reason])
          }
          icon="arrow.down.right.and.arrow.up.left"
          iconColor={iconSubtleColor}
          active={active}
        />
      );
    }
    const intentBadge = resolveUserMessageIntentBadge(
      message.inputIntent,
      resolveUserMessageDelivery({
        intent: message.inputIntent,
        status: message.projectedItem?.item.status,
        continuesSteer: entry.userMessageGrouping.continuesSteer,
      }),
      props.m,
    );
    const deliveryBadge = intentBadge ? (
      <View
        accessible
        accessibilityLabel={intentBadge.accessibilityLabel}
        className="flex-row items-center gap-1"
      >
        {intentBadge.label ? (
          <SymbolView name="arrow.uturn.forward" size={12} tintColor={iconSubtleColor} />
        ) : null}
        <Text className="font-t3-medium text-xs text-foreground-secondary">
          {intentBadge.label}
          {intentBadge.problemLabel ? (
            <>
              {intentBadge.label ? " · " : null}
              <Text className="font-t3-medium text-xs text-danger-foreground">
                {intentBadge.problemLabel}
              </Text>
            </>
          ) : null}
        </Text>
      </View>
    ) : null;
    const collapsedProblem = intentBadge?.problemLabel ? (
      <View className="mt-1 flex-row justify-end pr-0.5">{deliveryBadge}</View>
    ) : null;
    if (isUser && presentation.attribution === "automation") {
      const rowId = `automation:${message.id}`;
      return (
        <ThreadAutomationMessageRow
          environmentId={props.environmentId}
          text={presentation.text}
          context={message.context}
          scheduledTaskId={presentation.scheduledTaskId}
          timestampLabel={props.formatMessageTime(message.createdAt)}
          expanded={props.expandedWorkRows[rowId] ?? false}
          onToggle={() => props.onToggleWorkRow(rowId, entry.id)}
          bubbleColor={userBubbleColor}
          bubbleMaxWidth={props.duoColumns ? "85%" : props.userBubbleMaxWidth}
          contentMaxWidth={props.userBubbleMaxWidth - USER_BUBBLE_HORIZONTAL_PADDING * 2}
          iconSubtleColor={iconSubtleColor}
          markdownStyles={markdownStyles.user}
          reviewCommentColors={props.reviewCommentColors}
          skills={props.skills}
          linkHandlers={props.markdownLinkHandlers}
          renderImage={props.renderMarkdownImage}
          onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
          note={
            <>
              {collapsedProblem}
              {modelSwitchNote}
            </>
          }
        />
      );
    }
    if (isUser) {
      const enterAnimated = isFreshTimestamp(message.createdAt);
      const question = entry.questionExpanded !== undefined;
      const openTopic = props.onOpenTopic ? () => props.onOpenTopic?.(message) : undefined;
      const topic =
        question && openTopic
          ? (renderedText.trim() || attachments[0]?.name)?.slice(0, 80)
          : undefined;
      const bodyMaxWidth = question
        ? Math.max(1, props.userBubbleMaxWidth - QUESTION_TOGGLE_WIDTH)
        : props.userBubbleMaxWidth;
      const bubbleContentMaxWidth = bodyMaxWidth - USER_BUBBLE_HORIZONTAL_PADDING * 2;
      const foldRowId = presentation.attribution === "agent" ? `agent:${message.id}` : null;
      // A linked environment's agent sent it from a thread there.
      const senderRef =
        message.linkedSender ??
        (message.senderThreadId
          ? scopeThreadRef(props.environmentId, message.senderThreadId)
          : null);
      const foldExpanded = foldRowId !== null && (props.expandedWorkRows[foldRowId] ?? false);
      const bubbleBodyVisible = foldRowId === null || foldExpanded;
      const referenceIds = new Set(
        collectComposerContextReferences(renderedText).map((reference) => reference.contextId),
      );
      const inlineAttachmentIds = new Set(
        message.context?.records.flatMap((record) =>
          "attachmentId" in record && referenceIds.has(record.contextId)
            ? [record.attachmentId]
            : [],
        ),
      );
      const standaloneMedia = foldRowId === null && presentation.attribution !== "guest";
      const mediaAttachments = standaloneMedia ? attachments.filter(isMediaAttachment) : [];
      const visibleAttachments = attachments.filter(
        (attachment) =>
          !(standaloneMedia && isMediaAttachment(attachment)) &&
          (isImageAttachment(attachment) || !inlineAttachmentIds.has(attachment.id)),
      );
      const pendingMedia = standaloneMedia ? pendingAttachments.filter(isMediaAttachment) : [];
      const pendingBubbleAttachments = standaloneMedia
        ? pendingAttachments.filter(
            (attachment) =>
              !isMediaAttachment(attachment) && !inlineAttachmentIds.has(attachment.id),
          )
        : pendingAttachments;
      const fileCards = standaloneMedia
        ? resolveUserMessageFileCards({
            text: presentation.text,
            attachments: attachments.length > 0 ? attachments : pendingAttachments,
            context: message.context,
          })
        : null;
      const voiceOnly =
        standaloneMedia &&
        !renderedText.trim() &&
        visibleAttachments.every((attachment) => voiceMessageDuration(attachment) !== null) &&
        pendingBubbleAttachments.every((attachment) => voiceMessageDuration(attachment) !== null);
      const hasBubble =
        fileCards === null &&
        (foldRowId !== null ||
          renderedText.trim().length > 0 ||
          visibleAttachments.length + pendingBubbleAttachments.length > 0);
      const content = (
        <>
          {mediaAttachments.length + pendingMedia.length > 0 ? (
            <View
              className={hasBubble ? "mb-2" : undefined}
              style={{ width: props.duoColumns && !question ? "85%" : bodyMaxWidth }}
            >
              <UserMessageMedia
                messageId={message.id}
                attachments={mediaAttachments}
                pendingAttachments={pendingMedia}
                environmentId={props.environmentId}
                maxWidth={bodyMaxWidth}
                onPressPreview={props.onPressPreview}
                onPlaybackStart={props.onPlaybackStart}
              />
            </View>
          ) : null}
          {fileCards ? (
            <View
              className="items-end"
              style={{ maxWidth: props.duoColumns && !question ? "85%" : bodyMaxWidth }}
            >
              {fileCards.map((file) => {
                const pendingFile = pendingAttachments.find(
                  (attachment) => attachment.id === file.id,
                );
                return (
                  <MessageAttachmentFile
                    key={file.id}
                    environmentId={props.environmentId}
                    attachment={
                      pendingFile?.uploadedAttachmentId
                        ? { ...file, id: pendingFile.uploadedAttachmentId }
                        : file
                    }
                    available={
                      pendingFile === undefined || pendingFile.uploadedAttachmentId !== undefined
                    }
                    onPressPreview={props.onPressPreview}
                    onPlaybackStart={props.onPlaybackStart}
                    standaloneFile
                  />
                );
              })}
            </View>
          ) : null}
          {hasBubble ? (
            <View
              className={USER_BUBBLE_SHAPE}
              style={{
                backgroundColor: voiceOnly ? undefined : userBubbleColor,
                maxWidth: props.duoColumns && !question ? "85%" : bodyMaxWidth,
                ...(!bubbleBodyVisible
                  ? null
                  : hasReviewCommentContext
                    ? { width: props.reviewCommentBubbleWidth }
                    : hasWideBlock || foldExpanded
                      ? { width: props.duoColumns && !question ? "85%" : bodyMaxWidth }
                      : null),
              }}
            >
              <AssistantMessageHighlight messageId={message.id} />
              {presentation.attribution === "guest" ? <GuestBubbleTint /> : null}
              {foldRowId !== null ? (
                <AgentMessageFoldHeader
                  environmentId={senderRef?.environmentId ?? props.environmentId}
                  senderThreadId={senderRef?.threadId}
                  {...(message.linkedSender ? { senderTitle: message.linkedSender.title } : {})}
                  summary={composerFileLinksToPlainText(
                    replaceComposerContextReferences(renderedText, (ref) => ref.label)
                      .split(/\r?\n/)
                      .find((line) => line.trim().length > 0)
                      ?.trim() ?? "",
                  ).trim()}
                  expanded={foldExpanded}
                  onToggle={() => props.onToggleWorkRow(foldRowId, entry.id)}
                  iconSubtleColor={iconSubtleColor}
                />
              ) : null}
              {bubbleBodyVisible ? (
                <View
                  className={
                    voiceOnly ? "gap-2" : cn("gap-2 px-3.5 pb-2.5", foldRowId === null && "pt-2.5")
                  }
                >
                  {pendingBubbleAttachments.map((attachment) =>
                    attachment.type === "image" && attachment.uploadedAttachmentId ? (
                      <MessageAttachmentImage
                        key={attachment.id}
                        environmentId={props.environmentId}
                        attachmentId={attachment.uploadedAttachmentId}
                        name={attachment.name}
                        mimeType={attachment.mimeType}
                        className="h-[140px] w-[180px] rounded-[14px]"
                        onPressPreview={props.onPressPreview}
                      />
                    ) : attachment.type === "image" ? (
                      <Pressable
                        key={attachment.id}
                        accessibilityRole="imagebutton"
                        accessibilityLabel={m(msg`Open ${{ name: attachment.name }}`)}
                        onPress={() => {
                          const source = composerImageGallery([attachment])[0];
                          if (source)
                            props.onPressPreview({
                              ...source,
                              gallery: composerImageGallery(
                                entry.pendingMessage?.attachments ?? [],
                                props.environmentId,
                              ),
                            });
                        }}
                      >
                        <Image
                          source={{ uri: attachment.previewUri }}
                          style={{ width: 180, height: 140, borderRadius: 14 }}
                        />
                      </Pressable>
                    ) : voiceMessageDuration(attachment) !== null ? (
                      <ThreadInlineFilePreview
                        key={attachment.id}
                        source={{ kind: "document", attachment }}
                        voiceDuration={voiceMessageDuration(attachment)}
                        onPlaybackStart={props.onPlaybackStart}
                      />
                    ) : (
                      <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
                    ),
                  )}
                  {/* An empty container still takes a gap, which pads every attachment-free bubble. */}
                  {visibleAttachments.length > 0 ? (
                    <View
                      className={inlineAttachmentIds.size ? "flex-row flex-wrap gap-2" : "gap-2"}
                    >
                      {visibleAttachments.map((attachment) => {
                        return isImageAttachment(attachment) ? (
                          <MessageAttachmentImage
                            key={attachment.id}
                            environmentId={props.environmentId}
                            attachmentId={attachment.id}
                            name={attachment.name}
                            mimeType={attachment.mimeType}
                            className={
                              inlineAttachmentIds.size
                                ? "h-24 w-24 rounded-[14px] bg-user-bubble-foreground/15"
                                : "aspect-[1.3] w-full rounded-[14px] bg-user-bubble-foreground/15"
                            }
                            onPressPreview={props.onPressPreview}
                          />
                        ) : isFileAttachment(attachment) ? (
                          <MessageAttachmentFile
                            key={attachment.id}
                            environmentId={props.environmentId}
                            attachment={attachment}
                            onPressPreview={props.onPressPreview}
                            onPlaybackStart={props.onPlaybackStart}
                          />
                        ) : (
                          <MessageAttachmentUnknown key={attachment.id} name={attachment.name} />
                        );
                      })}
                    </View>
                  ) : null}
                  {renderedText.trim().length > 0 ? (
                    <MarkdownImageAvailableWidthContext value={bubbleContentMaxWidth}>
                      <CollapsibleUserMessageBody
                        foldKey={
                          // Linked titles can change the line count without updating the message.
                          hasThreadLinks(renderedText)
                            ? null
                            : `${props.environmentId}\0${message.id}\0${message.updatedAt}\0${renderedText.length}\0${message.context?.records.length ?? 0}`
                        }
                        availableWidth={bubbleContentMaxWidth}
                        typographyKey={`${props.workRowSizing.textSizeKey}:${styles.nativeTextStyle.fontFamily ?? ""}:${styles.nativeTextStyle.monoFontFamily}`}
                        messageId={message.id}
                        measuredFolds={props.measuredFolds}
                        collapsible={!question && foldRowId === null}
                        expanded={props.expandedWorkRows[`message:${message.id}`] ?? false}
                        onToggle={() =>
                          props.onToggleUserMessage(`message:${message.id}`, entry.id)
                        }
                        bubbleColor={userBubbleColor}
                      >
                        <UserMessageContent
                          text={renderedText}
                          environmentId={props.environmentId}
                          context={message.context}
                          markdownStyles={styles}
                          reviewCommentColors={props.reviewCommentColors}
                          skills={props.skills}
                          linkHandlers={props.markdownLinkHandlers}
                          renderImage={props.renderMarkdownImage}
                          onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
                          reply={message.projectedItem}
                        />
                      </CollapsibleUserMessageBody>
                    </MarkdownImageAvailableWidthContext>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      );
      return (
        <Animated.View
          style={question && props.onOpenTopic ? { direction: "ltr" } : undefined}
          // A prompt sits close to its own response; the answer's margin separates turns.
          className={cn(
            "items-end",
            question && openTopic
              ? entry.questionExpanded
                ? "mt-3 mb-1"
                : "w-full"
              : entry.userMessageGrouping.groupedWithNext
                ? "mb-1"
                : "mb-2",
          )}
          {...(enterAnimated ? { entering: FadeInDown.duration(220) } : {})}
        >
          {presentation.attribution === "t3code" || presentation.attribution === "page" ? (
            <Text className="mb-1 pr-1 font-t3-medium text-2xs text-foreground-muted opacity-60">
              {presentation.attribution === "page"
                ? props.m(THREAD_PAGE_MESSAGE_LABEL)
                : m(msg("Sent by T3 Code"))}
            </Text>
          ) : null}
          {presentation.guestName !== undefined ? (
            <GuestMessageName name={presentation.guestName} />
          ) : null}
          {question ? (
            <TopicSwipe open={openTopic} expanded={entry.questionExpanded === true}>
              <LiteQuestionBubble
                topic={topic}
                unread={props.unreadQuestion}
                openTopic={openTopic}
                expanded={entry.questionExpanded === true}
                onToggle={() => props.onToggleQuestion(message.id, entry.questionExpanded === true)}
                bubbleColor={userBubbleColor}
                maxWidth={props.duoColumns ? "85%" : props.userBubbleMaxWidth}
                text={renderedText}
                attachment={attachments[0]}
                fontSize={styles.nativeTextStyle.fontSize}
                lineHeight={styles.nativeTextStyle.lineHeight}
                iconColor={iconSubtleColor}
              >
                {content}
              </LiteQuestionBubble>
            </TopicSwipe>
          ) : (
            content
          )}
          {bubbleBodyVisible && entry.questionExpanded !== false ? null : collapsedProblem}
          {question && props.onOpenTopic ? null : modelSwitchNote}
          {bubbleBodyVisible && entry.questionExpanded !== false ? (
            <View
              className={cn(
                "flex-row items-center justify-end gap-1 pr-0.5",
                question && openTopic ? "min-h-[48px]" : "mt-1",
              )}
            >
              {question && openTopic ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={[m(msg("Open conversation")), topic]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={openTopic}
                  className="min-h-[50px] flex-row items-center gap-1 pr-2 active:opacity-60"
                >
                  <Text className="font-t3-medium text-xs text-primary">
                    {m(msg("Open topic"))}
                  </Text>
                  <SymbolView name="arrow.up.right" size={13} tintColorClassName="accent-primary" />
                </Pressable>
              ) : null}
              {foldRowId !== null && senderRef ? (
                <OpenSenderThreadButton
                  environmentId={senderRef.environmentId}
                  senderThreadId={senderRef.threadId}
                  linked={message.linkedSender !== undefined}
                />
              ) : null}
              {deliveryBadge}
              {intentBadge ? (
                <Text
                  accessible={false}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  className="font-t3-medium text-xs text-foreground-secondary"
                >
                  ·
                </Text>
              ) : null}
              <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
                {entry.pendingMessage &&
                !entry.acknowledged &&
                entry.id !== props.pendingFoldMessageId
                  ? m(msg({ context: "message not yet sent" })`Pending`)
                  : props.formatMessageTime(message.createdAt)}
              </Text>
              {props.onEditPendingMessage !== null &&
              entry.pendingMessage &&
              !entry.acknowledged &&
              !entry.pendingMessage.creation &&
              entry.pendingMessage.messageId !== props.dispatchingMessageId ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m(msg("Edit pending message"))}
                  hitSlop={8}
                  className="size-7 items-center justify-center"
                  onPress={() => {
                    if (entry.pendingMessage && props.onEditPendingMessage) {
                      props.onEditPendingMessage(entry.pendingMessage);
                    }
                  }}
                >
                  <SymbolView name="pencil" size={14} tintColor={iconSubtleColor} />
                </Pressable>
              ) : null}
              {renderedText.trim().length > 0 ? (
                <UserMessageCopyButton
                  topic={topic}
                  text={renderedText}
                  onBeforeCopy={props.onCancelPendingWorkRowCopy}
                  onCopy={
                    message.context && presentation.attribution !== "guest"
                      ? () =>
                          writeComposerContextClipboard(message.text, {
                            version: 1,
                            source: { environmentId: props.environmentId, messageId: message.id },
                            records: message.context!.records,
                          })
                      : undefined
                  }
                  tintColor={iconSubtleColor}
                />
              ) : null}
            </View>
          ) : null}
        </Animated.View>
      );
    }

    return (
      <AssistantMessageRow
        message={message}
        detailRef={props.detailRef}
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={props.workspaceRoot}
        threadTitle={props.threadTitle}
        attachments={attachments}
        showAssistantMeta={showAssistantMeta}
        failedRun={entry.failedRun}
        markdownContentWidth={props.markdownContentWidth}
        markdownStyles={styles}
        markdownLinkHandlers={props.markdownLinkHandlers}
        renderMarkdownImage={props.renderMarkdownImage}
        skills={props.skills}
        onCiteAssistantText={props.onCiteAssistantText}
        onUseArtifactTemplate={props.onUseArtifactTemplate}
        canOperateThread={props.canOperateThread}
        isLatestAssistantMessage={props.latestOpenChoiceMessageId === String(message.id)}
        onSubmitAssistantChoice={props.onSubmitAssistantChoice}
        activeExplain={props.activeExplain}
        onExplain={props.onExplain}
        onCloseExplain={props.onCloseExplain}
        onRetryExplain={props.onRetryExplain}
        onOpenExplainSideChat={props.onOpenExplainSideChat}
        explainRuntimeMode={props.explainRuntimeMode}
        explainModelSelection={props.explainModelSelection}
        onPressPreview={props.onPressPreview}
        onPlaybackStart={props.onPlaybackStart}
        onCancelPendingWorkRowCopy={props.onCancelPendingWorkRowCopy}
        formatMessageTime={props.formatMessageTime}
        replyActionColor={props.replyActionColor}
        replyActionSize={props.replyActionSize}
        markdownFolds={props.markdownFolds}
        liveFoldPath={entry.id}
      />
    );
  }

  if (entry.activities[0]?.projectedItem.item.type === "subagent") {
    return (
      <ThreadSubagentGroup
        entry={entry}
        environmentId={props.environmentId}
        onToggle={props.onToggleWorkGroup}
      />
    );
  }
  return (
    <ThreadWorkLog
      onGroupResize={props.onWorkGroupResize}
      activities={entry.activities}
      liveReaders={props.liveWorkReaders}
      continuesWorkLog={entry.continuesWorkLog}
      detailRef={props.detailRef}
      environmentId={props.environmentId}
      workspaceRoot={props.workspaceRoot}
      anchorKey={entry.id}
      copiedRowId={props.copiedRowId}
      expandedRows={props.expandedWorkRows}
      rowSizing={props.workRowSizing}
      scrollPositions={props.workGroupScrollPositions}
      expandedRowHeights={props.expandedWorkRowHeights}
      iconSubtleColor={iconSubtleColor}
      edgeFadeColor={props.screenColor}
      themeAppearance={props.themeAppearance}
      onCopyRow={props.onCopyWorkRow}
      onToggleRow={props.onToggleToolRow}
      renderImage={props.renderViewedImage}
      renderReasoning={props.renderReasoning}
      onPressPreview={props.onPressPreview}
    />
  );
}

type UserMessageContentProps = {
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly context?: OrchestrationMessageContext;
  readonly markdownStyles: MarkdownStyleSet;
  readonly reviewCommentColors: ReviewCommentColors;
  readonly skills?: ReadonlyArray<SelectableMarkdownSkill>;
  readonly linkHandlers: MarkdownLinkHandlers;
  readonly renderImage: MarkdownImageRenderer;
  readonly onCancelPendingWorkRowCopy: () => void;
  /** The message's own item: inherited history belongs to the thread it came from. */
  readonly reply?: MarkdownLinkReply | undefined;
};

function FileQuotePreview({ record }: { readonly record: ReviewCommentContextRecord }) {
  const { themeAppearance } = useAppearancePreferences();
  const { lines, code } = fileQuotePreview(record);
  const language = resolveHighlightLanguage({ path: record.filePath });
  const tokens =
    code && language !== "text"
      ? withTokenStarts(highlightCode(code, language, themeAppearance))
      : null;
  return (
    <View className="flex-row gap-3">
      <Text className="text-right font-mono text-xs text-user-bubble-foreground/55">
        {lines.map((line) => line.number).join("\n")}
      </Text>
      <View className="min-w-0 shrink">
        {lines.map((line, index) => (
          <Text
            key={line.number}
            className="font-mono text-xs text-user-bubble-foreground-muted"
            numberOfLines={1}
          >
            {tokens?.[index]?.map(({ token, start }) => (
              <RNText key={start} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </RNText>
            )) ?? line.text}
          </Text>
        ))}
      </View>
    </View>
  );
}

function UserMessageContent(props: UserMessageContentProps) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState<{ contextId: string; label: string } | null>(null);
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const { selectedThread } = useThreadSelection();
  const liveText = useLiveThreadLinkLabels(
    props.text,
    props.environmentId,
    useLinkedEnvironments(
      hasThreadLinks(props.text) ? props.environmentId : null,
      linkedThreadEnvironmentIds(props.text, props.environmentId),
    ),
  );
  const threadIcons = useThreadChipIcons(props.environmentId, liveText, props.context?.records);
  const checkpoints = useFileLinkCheckpoints(props.text, props.linkHandlers, props.reply);
  const displayLabel = (label: string, contextId: string) => {
    const record = props.context?.records.find((item) => item.contextId === contextId);
    return record?.kind === "review-comment" && "rangeLabel" in record
      ? reviewCommentChipLabel(label, record.rangeLabel, messages)
      : label;
  };
  const body = splitUserMessageFileQuotes(liveText, props.context?.records);
  const { text, secrets } = linkPastedSecretReferences(
    replaceComposerContextReferences(body.text, (ref) => {
      const available = props.context?.records.some((record) => record.contextId === ref.contextId);
      const label = available
        ? displayLabel(ref.label, ref.contextId)
        : gt`${{ label: ref.label }} (unavailable)`;
      return `[${label}](t3-context://v1/${ref.kind}/${ref.contextId})`;
    }),
  );
  const onLinkPress = (href: string) => {
    const reference = parseComposerContextHref(href);
    if (!reference) return props.linkHandlers.onLinkPress?.(href);
    if (reference.kind === "secret") {
      const secret = secrets[Number(reference.contextId)];
      if (secret)
        Dialog.alert(secret.name, secretRequestPrivacyNote({ delivery: "file" }, messages));
      return;
    }
    const record = props.context?.records.find(
      (record) => record.contextId === reference.contextId,
    );
    if (record?.kind === "mention" && "path" in record) {
      props.linkHandlers.onLinkPress?.(record.path);
      return;
    }
    if (record?.kind === "thread" && "threadId" in record) {
      openThreadLink(scopeThreadRef(record.environmentId, record.threadId));
      return;
    }
    const document = composerDocumentAttachmentRecord(record);
    if (document) {
      navigation.navigate("ThreadAttachment", {
        environmentId: String(props.environmentId),
        ...(selectedThread ? { threadId: String(selectedThread.id) } : {}),
        attachmentId: document.attachmentId,
        name: document.name,
        mimeType: document.mimeType,
        sizeBytes: String(document.sizeBytes),
      });
      return;
    }
    setSelected({
      contextId: reference.contextId,
      label: record ? displayLabel(record.label, record.contextId) : gt`Context unavailable`,
    });
  };
  return (
    <>
      <UserMessageMarkdownContent
        {...props}
        text={text}
        linkHandlers={{
          ...props.linkHandlers,
          onLinkPress,
          fileContextMenu: (href) => {
            const reference = parseComposerContextHref(href);
            if (!reference)
              return props.linkHandlers.fileContextMenu(href, checkpoints, props.reply);
            // A saved key has nothing to open or copy beyond its name.
            if (reference.kind === "secret") return undefined;
            const record = props.context?.records.find(
              (item) => item.contextId === reference.contextId,
            );
            return {
              title: record?.label ?? gt`Context unavailable`,
              actions: [
                { id: "open-context", title: gt`Open context` },
                { id: "copy-context", title: gt`Copy context`, disabled: !record },
              ],
            };
          },
          onFileContextMenuAction: (href, actionId) => {
            const reference = parseComposerContextHref(href);
            if (!reference)
              return props.linkHandlers.onFileContextMenuAction(href, actionId, props.reply);
            if (actionId === "open-context") return onLinkPress(href);
            const record = props.context?.records.find(
              (item) => item.contextId === reference.contextId,
            );
            if (actionId === "copy-context" && record) {
              props.onCancelPendingWorkRowCopy();
              void writeComposerContextClipboard(
                formatComposerContextReference({
                  ...reference,
                  label: record.label,
                }),
                {
                  version: 1,
                  source: { environmentId: props.environmentId },
                  records: [record],
                },
              )
                .then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
                .catch(() => {
                  Dialog.alert(gt`Could not copy context`, gt`Try copying this context again.`);
                });
            }
          },
          linkCustomization: (href) =>
            withChipIcon(
              enrichedContextLinkCustomization(
                href,
                props.context?.records ?? [],
                messages,
                locale,
              ) ?? props.linkHandlers.linkCustomization?.(href),
              threadIcons.get(href),
            ),
        }}
      />
      {body.quotes.map(({ record, start }, index) => {
        const label = displayLabel(record.label, record.contextId);
        return (
          <Pressable
            key={start}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={() => setSelected({ contextId: record.contextId, label })}
            className={cn(
              "min-w-0 rounded-lg bg-user-bubble-foreground/10 px-2.5 py-1.5",
              (text || index > 0) && "mt-2.5",
            )}
          >
            <Text className="text-xs font-t3-medium text-user-bubble-foreground" numberOfLines={1}>
              {label}
            </Text>
            <FileQuotePreview record={record} />
          </Pressable>
        );
      })}
      {selected ? (
        <ComposerContextSheet
          label={selected.label}
          environmentId={props.environmentId}
          records={props.context?.records}
          record={props.context?.records.find((record) => record.contextId === selected.contextId)}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}

function UserMessageMarkdownContent(props: UserMessageContentProps) {
  const text = props.text;
  const models = useModelMentions(props.environmentId, text);
  const messages = useMessages();
  const segments = parseReviewCommentMessageSegments(text, messages);
  const hasReviewComment = segments.some((segment) => segment.kind === "review-comment");
  const contextClipboardFragment = props.context
    ? (encodeComposerContextFragment({
        version: 1,
        source: { environmentId: props.environmentId },
        records: props.context.records,
      }) ?? undefined)
    : undefined;
  if (!text) return null;
  if (!hasReviewComment) {
    return (
      <SelectableMarkdownText
        markdown={text}
        userMessage
        contextClipboardFragment={contextClipboardFragment}
        skills={props.skills}
        models={models}
        textStyle={props.markdownStyles.nativeTextStyle}
        preserveSoftBreaks
        {...props.linkHandlers}
        renderImage={props.renderImage}
      />
    );
  }

  return (
    <View className="w-full gap-2">
      {segments.map((segment) => {
        if (segment.kind === "review-comment") {
          return (
            <ReviewCommentCard
              key={segment.comment.id}
              comment={segment.comment}
              colors={props.reviewCommentColors}
            />
          );
        }

        const text = segment.text.trim();
        if (text.length === 0) {
          return null;
        }

        return (
          <SelectableMarkdownText
            key={segment.id}
            markdown={text}
            userMessage
            contextClipboardFragment={contextClipboardFragment}
            skills={props.skills}
            models={models}
            textStyle={props.markdownStyles.nativeTextStyle}
            preserveSoftBreaks
            {...props.linkHandlers}
            renderImage={props.renderImage}
          />
        );
      })}
    </View>
  );
}

function ThreadFeedPlaceholder(props: {
  readonly bottomInset: number;
  readonly detail: string;
  readonly horizontalPadding: number;
  readonly title: string;
  readonly topInset: number;
}) {
  return (
    <View
      style={{
        flex: 1,
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingTop: props.topInset,
        paddingBottom: props.bottomInset,
        paddingHorizontal: props.horizontalPadding + 24,
      }}
    >
      <View className="max-w-[320px] items-center gap-2">
        <Text className="text-center font-t3-bold text-lg text-foreground">{props.title}</Text>
        <Text className="text-center text-sm leading-normal text-foreground-secondary">
          {props.detail}
        </Text>
      </View>
    </View>
  );
}

function usePresentationRows(
  props: ThreadFeedProps,
  expandedTurnIds: ReadonlySet<RunId>,
  expandedWorkGroups: Record<string, boolean>,
  revealedMessageId: MessageId | null,
  foldActiveWork: boolean,
  feedCache: ReturnType<typeof createThreadFeedCache>,
) {
  const messages = useMessages();
  const locale = useLocale();
  return deriveThreadFeedPresentation(
    props.feed,
    props.latestRun,
    expandedTurnIds,
    new Set(
      Object.entries(expandedWorkGroups)
        .filter(([, expanded]) => expanded)
        .map(([groupId]) => groupId),
    ),
    props.activeWorkStartedAt,
    props.runlessWorkActive ?? false,
    feedCache,
    {
      foldActiveWork,
      hasSubagents: props.onOpenAgents !== undefined,
      environmentId: props.environmentId,
      childThreadInputs: props.childThreadInputs,
      toolCallVisibility: props.toolCallVisibility ?? "showAll",
      foldBackgroundUpdates: props.foldBackgroundUpdates ?? false,
      revealedMessageId,
      windowsHost: props.windowsHost ?? false,
      cutOffRun: props.cutOffRun,
    },
    messages,
    locale,
  );
}

// A hook's return value is frozen to the compiler, so ThreadFeed's later
// hooks can't drag this derivation into an uncached scope.
function useThreadFeedPresentation(
  props: ThreadFeedProps,
  expandedTurnIds: ReadonlySet<RunId>,
  questionChoices: ReadonlyMap<MessageId, boolean>,
  visit: ReturnType<typeof useAssistantHistory>["visit"],
  expandedWorkGroups: Record<string, boolean>,
  revealedMessageId: MessageId | null,
) {
  const [feedCache] = useState(createThreadFeedCache);
  const foldActiveWork = useContext(LiteAssistantContext);
  const inbox = foldActiveWork && isLiteInbox(props.environmentId, props.threadId);
  const chats = useSideChats(inbox ? props.detailRef : null);
  const rows = usePresentationRows(
    props,
    expandedTurnIds,
    expandedWorkGroups,
    revealedMessageId,
    foldActiveWork,
    feedCache,
  );
  const { choices, replies, unread } = assistantDisclosure(rows, chats, visit, questionChoices);
  const dock = inbox && !!props.onAssistantWork;
  const questions = foldActiveWork
    ? foldAssistantHistory(rows, choices, revealedMessageId, inbox)
    : rows;
  const work = dock
    ? questions.findLast(
        (entry) => entry.type === "run-fold" && entry.workingSince && entry.collapsibleWhileWorking,
      )
    : undefined;
  const presentation = appendPendingThreadMessages(
    inbox
      ? withAssistantTopics(
          dock
            ? questions.filter(
                (entry) => entry !== work && !(entry.type === "run-fold" && entry.agentsOnly),
              )
            : questions,
          chats,
          choices,
        )
      : questions,
    props.feed,
    props.queuedMessages,
  );
  const failedRunIds = failedFeedRunIds(props.feed, props.latestRun, feedCache);
  const openWork =
    foldActiveWork && expandedTurnIds.size > 0
      ? presentation.findLast(
          (entry) => entry.type === "run-fold" && entry.collapsibleWhileWorking && entry.expanded,
        )
      : undefined;
  return {
    presentation,
    workRunId: work?.type === "run-fold" ? work.runId : null,
    replies,
    unread,
    failedRunIds,
    openWorkId: openWork?.type === "run-fold" ? openWork.runId : null,
  };
}

type DisclosureLayout = {
  /** Each row's top relative to the anchor row's top, before the toggle. */
  positions: ReadonlyMap<string, number>;
  anchorIndex: number;
  /** Distance from the anchor's top to the end of the content, before the toggle. */
  anchorToEnd: number;
  list: LegendListRef;
  playing: boolean;
};
const DISCLOSURE_DETAIL_DELAY_MS = 135;
const DISCLOSURE_DETAIL_FADE_MS = 70;
const unsubscribeNothing = () => {};

function feedContentEnd(state: ReturnType<LegendListRef["getState"]>): number | undefined {
  const last = state.data.length - 1;
  if (last < 0) return undefined;
  const position = state.positionAtIndex(last);
  return position === undefined ? undefined : position + state.sizeAtIndex(last);
}

function DisclosureRow(props: {
  itemKey: string;
  index: number;
  layout: DisclosureLayout | null;
  children: ReactNode;
}) {
  const { itemKey, layout } = props;
  const previous = layout?.positions.get(itemKey);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!layout || layout.playing || previous === undefined) return unsubscribeNothing;
      const state = layout.list.getState();
      const stops = [
        state.listenToPosition(itemKey, notify),
        state.listen("totalSize", notify),
        state.listen("isAtEnd", notify),
        state.listen("isFollowingEnd", notify),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [itemKey, layout, previous],
  );
  // Rows hold their old screen spot relative to whatever stays still: the content end
  // while the feed sits at the bottom (end follow, or a collapse that clamps the scroll),
  // otherwise the anchored disclosure row.
  const getOffset = () => {
    if (!layout || layout.playing || previous === undefined) return 0;
    const state = layout.list.getState();
    const position = state.positionAtIndex(props.index);
    if (position === undefined) return 0;
    if (state.isFollowingEnd || state.isAtEnd) {
      const end = feedContentEnd(state);
      return end === undefined ? 0 : previous - layout.anchorToEnd - (position - end);
    }
    if (previous <= 0) return 0;
    const anchor = state.positionAtIndex(layout.anchorIndex);
    return anchor === undefined ? 0 : previous - (position - anchor);
  };
  const offset = useSyncExternalStore(subscribe, getOffset, getOffset);
  const entering = !!layout && previous === undefined;
  return (
    <Animated.View
      collapsable={false}
      style={
        layout
          ? {
              opacity: entering && !layout.playing ? 0 : 1,
              transform: [{ translateY: offset }],
              transitionProperty: layout?.playing ? (entering ? "opacity" : "transform") : "none",
              transitionDuration: entering
                ? DISCLOSURE_DETAIL_FADE_MS
                : THREAD_DISCLOSURE_TRANSITION_MS,
              transitionDelay: entering ? DISCLOSURE_DETAIL_DELAY_MS : 0,
              transitionTimingFunction: "ease-out",
            }
          : undefined
      }
    >
      {props.children}
    </Animated.View>
  );
}

// A thread switch remounts the feed. Starting from the last split pane's size lays rows out once,
// instead of at width 0 and again when the new feed's own layout reports the same width.
let lastSplitViewport: { windowWidth: number; width: number; height: number } | null = null;

/** Tells mobile:metrics' probe the commit that first showed this thread's rows. */
function PerfContentMark(props: { readonly probe: PerfProbe; readonly thread: string }) {
  const { probe, thread } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the visible commit to the dev-only perf probe
  useLayoutEffect(() => probe.contentShown(thread), [probe, thread]);
  return null;
}

export const ThreadFeed = memo(function ThreadFeed(props: ThreadFeedProps) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const formatMessageTime = useMessageTimeFormatter();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const quietShell = useQuietThreadShell(threadRef);
  const inbox =
    useContext(LiteAssistantContext) && isLiteInbox(props.environmentId, props.threadId);
  const openTopic = useOpenAssistantTopic(threadRef);
  const canOperateThread = readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const startSideChat = useStartSideChat();
  const openLinkedThread = useOpenLinkedThread();
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [activeExplain, setActiveExplain] = useState<AssistantExplainTarget | null>(null);
  const startExplain = useStableCallback(
    (input: {
      readonly messageId: string;
      readonly text: string;
      readonly contextSnippet?: string;
    }) => {
      const term = input.text.trim();
      if (!term || !quietShell) return;
      setActiveExplain({
        messageId: input.messageId,
        term,
        ...(input.contextSnippet ? { contextSnippet: input.contextSnippet } : {}),
        sideChatRef: null,
        status: "starting",
      });
      void startSideChat
        .startBackground(
          threadRef,
          {
            text: buildExplainPrompt({ text: term, contextSnippet: input.contextSnippet }),
            attachments: [],
            draftAttachments: [],
            titleSeed: term.slice(0, 60),
          },
          {
            runtimeMode: quietShell.runtimeMode,
            modelSelection: quietShell.modelSelection,
          },
        )
        .then((sideChatRef) => {
          setActiveExplain((current) => {
            if (!current || current.messageId !== input.messageId || current.term !== term) {
              return current;
            }
            return sideChatRef
              ? { ...current, sideChatRef, status: "open" }
              : { ...current, status: "error" };
          });
        });
    },
  );
  const closeExplain = useStableCallback(() => setActiveExplain(null));
  const retryExplain = useStableCallback(() => {
    if (!activeExplain) return;
    startExplain({
      messageId: activeExplain.messageId,
      text: activeExplain.term,
      ...(activeExplain.contextSnippet ? { contextSnippet: activeExplain.contextSnippet } : {}),
    });
  });
  const openExplainSideChat = useStableCallback((sideChatRef: ScopedThreadRef) => {
    openLinkedThread({
      environmentId: String(sideChatRef.environmentId),
      threadId: String(sideChatRef.threadId),
    });
  });
  const submitAssistantChoice = useStableCallback(async (replyText: string) => {
    if (!quietShell || !canOperateThread) return false;
    const result = await startTurn({
      environmentId: props.environmentId,
      input: {
        commandId: CommandId.make(uuidv4()),
        threadId: props.threadId,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: replyText,
          attachments: [],
        },
        modelSelection: quietShell.modelSelection,
        titleSeed: replyText.slice(0, 60),
        runtimeMode: quietShell.runtimeMode,
        interactionMode: "default",
        createdAt: new Date().toISOString(),
        resendAfterSocketLoss: false,
      },
    });
    return result._tag === "Success";
  });
  let latestOpenChoiceMessageId: string | null = null;
  for (let index = props.feed.length - 1; index >= 0; index -= 1) {
    const candidate = props.feed[index];
    if (!candidate || candidate.type !== "message") continue;
    if (candidate.message.role === "user") break;
    if (candidate.message.role === "assistant") {
      latestOpenChoiceMessageId = String(candidate.message.id);
      break;
    }
  }
  // Reading stops on leaving the thread: when another thread shows, or this one closes. Screens
  // opened over it, such as a file preview, keep it reading.
  const readsHere = useCallback(
    () =>
      readAloudController
        .getSnapshot()
        .id?.startsWith(`${props.environmentId}:${props.threadId}:`) === true,
    [props.environmentId, props.threadId],
  );
  useFocusEffect(
    useCallback(() => {
      if (readAloudController.getSnapshot().id && !readsHere()) readAloudController.stop();
    }, [readsHere]),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing the thread stops its reading, which outlives the screen otherwise.
  useEffect(
    () => () => {
      if (readsHere()) readAloudController.stop();
    },
    [readsHere],
  );
  const { listRef, onIsAtEndChange, onHeaderMaterialVisibilityChange } = props;
  const measuredFolds = useMemo(
    () => new Map<string, boolean | null>(),
    // oxlint-disable-next-line react/memo-dependencies -- the map starts empty again when the thread changes
    [props.environmentId, props.threadId],
  );
  const liveWorkReaders = useMemo(
    () => new Map<string, () => string>(),
    // oxlint-disable-next-line react/memo-dependencies -- the map starts empty again when the thread changes
    [props.environmentId, props.threadId],
  );
  const markdownFolds = useMemo(
    () => new Map<string, boolean>(),
    // oxlint-disable-next-line react/memo-dependencies -- the map starts empty again when the thread changes
    [props.environmentId, props.threadId],
  );
  const workflowOpening = useWorkflowOpening(props.detailRef);
  const guestShare = useThreadGuestShare(props.detailRef);
  const deviceType = useDeviceType();
  const duoColumns = useNativeWorkspaceColumnsSupported() && isDuoDevice(deviceType);
  const openPullRequest = useOpenPullRequest();
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(props.environmentId);
  const openLocalPreview = useOpenLocalPreview();
  const previewTunnelOff = useEnvironmentPreviewTunnelOff(props.environmentId);
  // Without the tunnel, loopback links fall through to the system browser like any other link.
  const deviceLoopbackUrl = (href: string) =>
    previewTunnelOff ? null : loopbackUrlForDevice(href);
  // Recycling a row disposes its native audio player, so a started clip's row stays rendered.
  const [retainedMediaRowId, setRetainedMediaRowId] = useState<string | null>(null);
  const focused = useIsFocused();
  if (!focused && retainedMediaRowId !== null) setRetainedMediaRowId(null);
  const { themeAppearance } = useAppearancePreferences();
  const copyFeedbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const workRowCopyRef = useRef<WorkRowCopyCoordinator | null>(null);
  const headerMaterialVisibleRef = useRef(false);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const { appearance } = useAppearancePreferences();
  const workRowSizing = deriveThreadWorkLogSizing({
    baseFontSize: appearance.baseFontSize,
    fontScale,
  });
  const settledPaneWidth = useWorkspaceSettledContentWidth();
  const splitLayout = (props.layoutVariant ?? "compact") !== "compact";
  const [initialSplitViewport] = useState(() =>
    splitLayout && lastSplitViewport?.windowWidth === windowWidth ? lastSplitViewport : null,
  );
  const [measuredViewportWidth, setViewportWidth] = useState(() =>
    splitLayout ? (initialSplitViewport?.width ?? 0) : windowWidth,
  );
  const viewportWidth =
    settledPaneWidth !== null ? Math.round(settledPaneWidth) : measuredViewportWidth;
  const [viewportHeight, setViewportHeight] = useState(() => initialSplitViewport?.height ?? 0);
  const [disclosureLayout, setDisclosureLayout] = useState<DisclosureLayout | null>(null);
  const disclosureMotionRef = useRef<DisclosureLayout | null>(null);
  const disclosureMotionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disclosureSettleFrameRef = useRef<number | null>(null);
  const disclosureSettleSecondFrameRef = useRef<number | null>(null);
  const reflowAnchorRef = useRef<
    (ThreadFeedReflowAnchor & { readonly rowTopOffset: number }) | null
  >(null);
  const reflowFrameRef = useRef<number | null>(null);
  const reduceMotion = useReduceMotionEnabled();
  const [interactionState, setInteractionState] = useState<{
    readonly copiedRowId: string | null;
    readonly expandedWorkGroups: Record<string, boolean>;
    readonly expandedWorkRows: Record<string, boolean>;
    readonly runFolds: RunFolds;
    readonly questionChoices: ReadonlyMap<MessageId, boolean>;
    readonly revealedMessageId: MessageId | null;
  }>({
    copiedRowId: null,
    expandedWorkGroups: {},
    expandedWorkRows: {},
    runFolds: INITIAL_RUN_FOLDS,
    questionChoices: new Map(),
    revealedMessageId: null,
  });
  const { copiedRowId, expandedWorkGroups, expandedWorkRows, runFolds, revealedMessageId } =
    interactionState;
  const expandedTurnIds = runFolds.expandedRunIds;
  const markdownLinkRequest = useRef<AbortController | null>(null);
  const onInlinePlaybackStart = () => {
    markdownLinkRequest.current?.abort();
  };
  const cancelPendingWorkRowCopy = () => {
    notifyClipboardWriteStart();
  };
  useFocusEffect(
    useCallback(
      () => () => {
        markdownLinkRequest.current?.abort();
        workRowCopyRef.current?.cancel();
      },
      [],
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to app clipboard writes so a slow work-row detail fetch never overwrites a newer copy
  useEffect(() => subscribeClipboardWriteStart(() => workRowCopyRef.current?.cancel()), []);
  // A preview belongs to the thread and presentation it was opened from: a change closes it and
  // aborts a pending lookup.
  const markdownLinkScope = JSON.stringify([
    props.environmentId,
    props.threadId,
    props.contentPresentation.kind,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A scope change (thread or presentation) aborts pending link lookups and copy detail fetches opened from the old scope.
  useLayoutEffect(
    () => () => {
      markdownLinkRequest.current?.abort();
      workRowCopyRef.current?.cancel();
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- re-run cleanup whenever scope changes
    [markdownLinkScope],
  );
  const [preview, setPreview] = useState<{
    readonly scope: string;
    readonly file: FilePreviewSource | null;
    readonly video: VideoPreviewSource | null;
  } | null>(null);
  if (preview !== null && preview.scope !== markdownLinkScope) setPreview(null);
  const expandedFile = preview?.scope === markdownLinkScope ? preview.file : null;
  const expandedVideo = preview?.scope === markdownLinkScope ? preview.video : null;
  const openPreview = (
    scope: string,
    media: { file: FilePreviewSource } | { video: VideoPreviewSource },
  ) =>
    setPreview((current) => {
      const live = current?.scope === scope ? current : null;
      return {
        scope,
        file: "file" in media ? media.file : (live?.file ?? null),
        video: "video" in media ? media.video : (live?.video ?? null),
      };
    });
  const closeFilePreview = () =>
    setPreview((current) => (current === null ? null : { ...current, file: null }));
  const closeVideoPreview = () =>
    setPreview((current) => (current === null ? null : { ...current, video: null }));
  useLiveItemControls(() =>
    expandedVideo || expandedFile
      ? [
          {
            action: "close_preview",
            target: "preview",
            label: expandedVideo ? "video" : "file",
            press: expandedVideo ? closeVideoPreview : closeFilePreview,
          },
        ]
      : [],
  );
  const [toast, setToast] = useState<{ message: string; until: number } | null>(null);
  const toastExpired = useDeadlinePassed(toast?.until ?? null);
  const showToast = useStableCallback((message: string) =>
    setToast({ message, until: Date.now() + 2_000 }),
  );
  const copyThought = async (text: string) => {
    if (await tryCopyTextWithHaptic(text)) showToast(gt`Copied`);
    else Dialog.alert(gt`Could not copy`, gt`Try again.`);
  };
  const fileShareSourceIdentifier = useId();
  const shareFileChip = useFileChipShare(
    props.environmentId,
    props.threadId,
    fileShareSourceIdentifier,
    () => showToast(gt`Saved to Photos`),
  );
  const horizontalPadding = splitLayout ? 20 : 16;
  const contentLeftInset = props.contentSideInsets?.left ?? 0;
  const contentRightInset = props.contentSideInsets?.right ?? 0;
  const usableViewportWidth = Math.max(0, viewportWidth - contentLeftInset - contentRightInset);
  const contentHorizontalPadding = deriveCenteredContentHorizontalPadding({
    viewportWidth: usableViewportWidth,
    maxContentWidth: props.contentMaxWidth ?? null,
    minimumPadding: horizontalPadding,
  });
  const contentWidth = Math.max(0, usableViewportWidth - contentHorizontalPadding * 2);
  const userBubbleMaxWidth = contentWidth * (inbox ? 0.94 : 0.85);
  const markdownContentWidth = Math.max(0, contentWidth - ASSISTANT_ROW_HORIZONTAL_PADDING * 2);
  const reviewCommentBubbleWidth = Math.min(Math.max(280, contentWidth * 0.85), contentWidth);
  const barInset = useBarInset();
  const columnTopInset = Math.max(useContentTopInset(), useLinkedTopInset());
  const bottomContentInset = props.contentBottomInset ?? 18;
  const usesNativeAutomaticInsets =
    props.usesAutomaticContentInsets === true && Platform.OS === "ios";
  // Without the native contentInset, a list-header spacer clears the bar the column lays content under.
  const topContentInset = usesNativeAutomaticInsets ? 0 : columnTopInset;
  const anchorTopInset = usesNativeAutomaticInsets ? barInset : topContentInset;

  const theme = useUniwindTheme();
  const iconSubtleColor = theme["--color-icon-subtle"];
  const replyActionColor = theme["--color-icon"];
  const { buttonSize: androidButtonSize, smallIconSize: androidIconSize } =
    useAndroidControlSizing();
  const replyActionSize = useMemo(
    () =>
      Platform.OS === "android"
        ? { button: androidButtonSize, icon: androidIconSize }
        : { button: 28, icon: 13 },
    [androidButtonSize, androidIconSize],
  );
  const screenColor = theme["--color-screen"];
  const userBubbleColor = theme["--color-user-bubble"];
  const openSkillInstructions = (path: string) => {
    void Haptics.selectionAsync();
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(path),
    });
  };
  // The message's own server serves T3 Code, so its thread routes open here too.
  const parseMessageThreadLink = (href: string) => {
    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(props.environmentId),
    );
    return parseThreadLinkHref(
      href,
      Option.isSome(connection) ? [connection.value.httpBaseUrl] : [],
    );
  };
  const resolveLinkedThread = (href: string) => {
    const link = parseMessageThreadLink(href);
    if (!link) return null;
    const resolved = resolveThreadLink(
      (atom) => appAtomRegistry.get(atom),
      link,
      props.environmentId,
    );
    if (resolved !== null || link.environmentId !== null) return resolved;
    // A v1 link names no environment, so it falls back to this message's.
    return scopeThreadRef(props.environmentId, link.threadId);
  };
  const readHomeDirectory = () =>
    appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory;
  // A message's diff is its own thread's: inherited history (a side chat's parent) has its source.
  const ownerThreadRef = (detailRef: ScopedThreadRef, reply: MarkdownLinkReply | undefined) =>
    reply ? scopeThreadRef(props.environmentId, reply.sourceThreadId) : detailRef;
  const diffThreadRef = (reply: MarkdownLinkReply | undefined) =>
    props.detailRef && ownerThreadRef(props.detailRef, reply);
  // The review screen reads the thread's own folder, so a link outside it offers no diff.
  const latestTurnChangingFile = (
    target: FileChipTarget,
    ref: ScopedThreadRef | null,
    checkpoints?: ReadonlyArray<ThreadCheckpointSummary>,
  ) =>
    ref && target.relativePath
      ? findLatestTurnChangingFile(
          checkpoints ?? appAtomRegistry.get(environmentThreadDetails.checkpointSummariesAtom(ref)),
          target.relativePath,
        )
      : null;
  // Prefer the thread workspace before looking across projects or in agent directories.
  const findFileLinkTarget = async (
    linkPath: string,
    path: string,
    signal: AbortSignal,
    reply: MarkdownLinkReply | undefined,
  ): Promise<string> => {
    const relativePath = resolveWorkspaceRelativeFilePath(props.workspaceRoot, path);
    // A `./` path names its file exactly: never searched for, but an agent's folder can have it.
    const exactPath = linkPath.replace(/^(?:\.[\\/]+)+/, "");
    if (
      !props.workspaceRoot ||
      !relativePath ||
      /[\\/]$/.test(linkPath) ||
      workspaceLinkLookupQuery(exactPath, props.workspaceRoot) === null ||
      !readEnvironmentScope(props.environmentId, AuthFilesystemReadScope)
    ) {
      return relativePath ?? path;
    }
    const workspaceRoot = props.workspaceRoot;
    const basenameLookup = needsWorkspaceBasenameLookup(relativePath);
    const originalPath = resolveWorkspaceFilePath(workspaceRoot, relativePath);
    const queryOptions = { signal, reportFailure: false, reportDefect: false };
    const searchFiles = (root: string) =>
      executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.searchEntries({
          environmentId: props.environmentId,
          input: {
            cwd: root,
            query: workspaceLinkLookupQuery(relativePath, root) ?? relativePath,
            kind: "file",
            limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
          },
        }),
        queryOptions,
      ).then((result) => ({
        root,
        entries: result._tag === "Success" ? result.value.entries : [],
      }));
    const searchRoot =
      exactPath === linkPath ? searchFiles : async (root: string) => ({ root, entries: [] });
    const metadataOf = (target: string) =>
      executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.fileMetadata({
          environmentId: props.environmentId,
          input: { path: target },
        }),
        queryOptions,
      );
    const lookup = async () => {
      const own = await searchRoot(workspaceRoot);
      let match = pickWorkspaceLinkMatch(relativePath, workspaceRoot, own.entries);
      const otherProject = match === null;
      let projectSearches: ReadonlyArray<typeof own> = [];
      if (otherProject) {
        const threadProjectId = appAtomRegistry.get(
          environmentThreadShells.threadShellAtom(
            scopeThreadRef(props.environmentId, props.threadId),
          ),
        )?.projectId;
        const otherRoots = appAtomRegistry
          .get(environmentProjects.projectsAtom)
          .flatMap((project) =>
            project.environmentId === props.environmentId &&
            project.id !== threadProjectId &&
            project.workspaceRoot !== workspaceRoot
              ? [project.workspaceRoot]
              : [],
          );
        if (otherRoots.length > 0) {
          projectSearches = await Promise.all(otherRoots.map(searchRoot));
          match = pickProjectLinkMatch(relativePath, [own, ...projectSearches]);
        }
      }
      const caseInsensitiveMatch = () =>
        pickCaseInsensitiveLinkMatch(relativePath, own, projectSearches);
      if (match === null && reply !== undefined && !signal.aborted) {
        // An unresolved project lookup falls back to the agent's working directories.
        const original = await metadataOf(originalPath);
        if (original._tag !== "Success" || original.value !== null) return relativePath;
        const items =
          appAtomRegistry.get(
            environmentThreadDetails.quietThreadAtom(
              scopeThreadRef(props.environmentId, props.threadId),
            ),
          )?.projection.visibleTurnItems ?? [];
        const visited = agentWorkingDirectories(items, reply, workspaceRoot).filter(
          (root) => root !== workspaceRoot,
        );
        const delegates = async () =>
          agentDelegateWorktrees(
            items,
            reply,
            [workspaceRoot, ...visited],
            await threadFamilies.readWithFamily(
              appAtomRegistry,
              props.environmentId,
              reply.sourceThreadId,
              () =>
                appAtomRegistry.get(environmentThreadShells.allThreadsAtom(props.environmentId)),
              5_000,
              signal,
            ),
          );
        const literalFile = async (roots: ReadonlyArray<string>) => {
          const paths = roots.map((root) => resolveWorkspaceFilePath(root, relativePath));
          const found = await Promise.all(paths.map(metadataOf));
          if (signal.aborted) return null;
          const index = found.findIndex(
            (result) => result._tag === "Success" && result.value?.kind === "file",
          );
          return paths[index] ?? null;
        };
        return (
          (await findAgentReplyFile(
            relativePath,
            [() => visited, delegates],
            literalFile,
            searchRoot,
          )) ??
          caseInsensitiveMatch() ??
          // A folder Git only ran in never replaces a file the workspace has under another case.
          (await findAgentReplyFile(
            relativePath,
            [() => agentGitDirectories(items, reply, workspaceRoot, [workspaceRoot, ...visited])],
            literalFile,
            searchRoot,
          )) ??
          relativePath
        );
      }
      if (match === null) match = caseInsensitiveMatch();
      if (!match || match === relativePath || signal.aborted) return relativePath;
      const metadata = await metadataOf(originalPath);
      // Another project's file never replaces a thread-local file the search missed.
      return metadata._tag === "Success" &&
        (basenameLookup && !otherProject
          ? metadata.value?.kind !== "directory"
          : metadata.value === null)
        ? match
        : relativePath;
    };
    return lookup().catch(() => relativePath);
  };
  const chatImage = useChatImages(props.environmentId, props.feed);
  const fileAccessDenied = useEnvironmentScopeDenied(props.environmentId, AuthFilesystemReadScope);
  const openMarkdownLink = (
    href: string,
    imageEmbed = false,
    reply?: MarkdownLinkReply,
    withGallery?: (source: FilePreviewSource) => FilePreviewSource,
  ) => {
    markdownLinkRequest.current?.abort();
    const request = new AbortController();
    markdownLinkRequest.current = request;
    const skill = enrichedSkillReference(href, props.skills);
    if (skill) {
      const instructionsPath = enrichedSkillInstructionsPath(skill);
      if (instructionsPath) openSkillInstructions(instructionsPath);
      return;
    }
    const concept = parseConceptHref(href);
    if (concept) {
      startExplain({
        messageId: latestOpenChoiceMessageId ?? String(props.threadId),
        text: concept,
      });
      return;
    }
    // Safari would open the phone's own localhost, so these open on the device by default.
    const deviceUrl = deviceLoopbackUrl(href);
    if (deviceUrl) {
      openLocalPreview(
        { environmentId: String(props.environmentId), threadId: String(props.threadId) },
        deviceUrl,
      );
      return;
    }
    if (parseMessageThreadLink(href)) {
      const target = resolveLinkedThread(href);
      if (target) openThreadLink(target);
      return;
    }
    const workflowRun = parseWorkflowRunHref(href);
    if (workflowRun) {
      navigation.navigate("WorkflowRun", workflowRun);
      return;
    }
    const saved = chatImage(href, reply);
    if (saved?.uri) {
      const { uri, name, mimeType } = saved;
      const file = { kind: "image", uri, name, actionsSource: { uri, name, mimeType } } as const;
      openPreview(markdownLinkScope, { file: withGallery ? withGallery(file) : file });
      return;
    }
    if (saved && readEnvironmentScopeDenied(props.environmentId, AuthFilesystemReadScope)) {
      const { resource, name, mimeType } = saved;
      const environmentId = props.environmentId;
      const file = {
        kind: "image",
        name,
        environmentId,
        resource,
        actionsSource: { environmentId, resource, name, mimeType },
      } as const;
      openPreview(markdownLinkScope, { file: withGallery ? withGallery(file) : file });
      return;
    }
    const media = resolveMarkdownMediaPreview(href, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      imageEmbed,
    });
    if (media && media.kind !== "file") {
      void Haptics.selectionAsync();
      const scope = markdownLinkScope;
      const openMediaPreview = (preview = media) => {
        if (request.signal.aborted) return;
        openPreview(
          scope,
          preview.kind === "video"
            ? { video: preview.source }
            : { file: withGallery ? withGallery(preview.source) : preview.source },
        );
      };
      const resource = "resource" in media.source ? media.source.resource : null;
      const mediaPath = resource && "path" in resource ? resource.path : null;
      if (
        typeof mediaPath === "string" &&
        readEnvironmentScope(props.environmentId, AuthFilesystemReadScope)
      ) {
        void executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.fileMetadata({
            environmentId: props.environmentId,
            input: { path: mediaPath },
          }),
          { signal: request.signal, reportFailure: false, reportDefect: false },
        )
          .then(async (result) => {
            if (request.signal.aborted) return;
            if (result._tag === "Success" && result.value?.kind === "directory") {
              navigation.navigate("ThreadFile", {
                environmentId: String(props.environmentId),
                threadId: String(props.threadId),
                path: fileRoutePathSegments(mediaPath),
              });
              return;
            }
            if (result._tag === "Success" && result.value === null) {
              const presentation = resolveMarkdownLinkPresentation(href);
              if (presentation.kind === "file") {
                const target = await findFileLinkTarget(
                  presentation.path,
                  mediaPath,
                  request.signal,
                  reply,
                );
                if (request.signal.aborted) return;
                const fullPath =
                  props.workspaceRoot && !isAbsolutePath(target)
                    ? resolveWorkspaceFilePath(props.workspaceRoot, target)
                    : target;
                if (fullPath !== mediaPath) {
                  openMediaPreview(
                    retargetMarkdownMediaPreview(media, fullPath, props.workspaceRoot),
                  );
                  return;
                }
              }
            }
            openMediaPreview();
          })
          .catch(() => openMediaPreview());
      } else openMediaPreview();
      return;
    }

    const presentation = resolveMarkdownLinkPresentation(href);
    if (presentation.kind === "file") {
      const path = resolveFileLinkPath(props.workspaceRoot, presentation.path, readHomeDirectory());
      if (path === null) return;
      void findFileLinkTarget(presentation.path, path, request.signal, reply).then((target) => {
        if (request.signal.aborted) return;
        void Haptics.selectionAsync();
        navigation.navigate("ThreadFile", {
          environmentId: String(props.environmentId),
          threadId: String(props.threadId),
          path: fileRoutePathSegments(projectPanelPath(target)),
          ...(presentation.line ? { line: String(presentation.line) } : {}),
        });
      });
      return;
    }

    if (presentation.href) {
      if (/^https?:\/\//i.test(presentation.href) && isPdfFile({ name: presentation.href })) {
        openPreview(markdownLinkScope, {
          file: { kind: "pdf", uri: presentation.href, name: "Document.pdf", webLink: true },
        });
        return;
      }
      void openPullRequest(presentation.href);
    }
  };
  const onMarkdownLinkPress = useStableCallback(openMarkdownLink);
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const readAloudSettings = useReadAloudSettings();
  const [finishedReply] = useState(createFinishedReplies);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Starts the speech player when a run that was on screen finishes.
  useEffect(() => {
    const reply = finishedReply(props.latestRun, () =>
      props.feed.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    );
    if (!reply || readAloudSettings.auto !== "open" || readAloudSettings.provider === "off") return;
    const { status } = readAloudController.getSnapshot();
    if (status !== "idle" && status !== "error") return;
    // While something records, the player refuses, and the reply waits for its button.
    void readAloudController.start(
      `${props.environmentId}:${props.threadId}:${reply.id}`,
      reply.text,
      readAloudSettings,
      undefined,
      false,
      undefined,
      { windowsDrivePaths },
    );
  }, [
    finishedReply,
    props.latestRun,
    props.feed,
    props.environmentId,
    props.threadId,
    readAloudSettings,
    windowsDrivePaths,
  ]);
  const resolveHostImage = useMarkdownImageSource({
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: props.workspaceRoot ?? null,
  });
  const { detailRef } = props;
  const markdownLinkHandlers: MarkdownLinkHandlers = {
    fileEmbedLabel: (href, standalone) =>
      markdownFileEmbedLabel(
        href,
        {
          environmentId: props.environmentId,
          threadId: props.threadId,
          workspaceRoot: props.workspaceRoot,
        },
        standalone,
      ),
    onLinkPress: (href, reply) => onMarkdownLinkPress(href, false, reply),
    linkCustomization: enrichedThreadLinkCustomization,
    onImagePress: (href, withGallery, reply) => onMarkdownLinkPress(href, true, reply, withGallery),
    resolveImageSource: async (image, reply) => {
      const saved = chatImage(image.href, reply);
      if (saved?.uri) return { uri: saved.uri };
      if (saved && fileAccessDenied) {
        const uri = await refreshChatImageUrl(props.environmentId, saved.resource);
        if (!uri) throw new Error("Chat image is unavailable");
        return { uri };
      }
      return resolveHostImage(image);
    },
    windowsDrivePaths,
    ...(detailRef
      ? {
          checkpointSummariesAtom: (reply) =>
            environmentThreadDetails.checkpointSummariesAtom(ownerThreadRef(detailRef, reply)),
        }
      : {}),
    fileContextMenu: (href, checkpoints, reply) => {
      const skill = enrichedSkillReference(href, props.skills);
      if (skill) {
        return {
          title: formatProviderSkillDisplayName(skill),
          actions: [
            {
              id: "open-skill",
              title: gt`View instructions`,
              disabled: !enrichedSkillInstructionsPath(skill),
            },
            { id: "copy-skill", title: gt`Copy skill` },
          ],
        };
      }
      const thread = resolveLinkedThread(href);
      if (thread) {
        return {
          title:
            appAtomRegistry.get(environmentThreadShells.threadShellAtom(thread))?.title ??
            gt`Thread`,
          actions: [
            { id: "open-thread", title: gt`Open thread` },
            { id: "copy-thread-link", title: gt`Copy link` },
          ],
        };
      }
      // The environment's localhost, which this device can only reach through the tunnel.
      if (deviceLoopbackUrl(href)) {
        return {
          title: href,
          actions: [
            { id: "open-on-device", title: gt`Open on this device` },
            { id: "copy-link", title: gt`Copy link` },
          ],
        };
      }
      const target = resolveFileChipTarget(href, props.workspaceRoot, readHomeDirectory());
      return target
        ? fileChipMenu(
            target,
            m,
            mediaLibraryKind,
            latestTurnChangingFile(target, diffThreadRef(reply), checkpoints) !== null,
          )
        : undefined;
    },
    onFileContextMenuAction: (href, actionId, reply) => {
      const skill = enrichedSkillReference(href, props.skills);
      if (skill) {
        const instructionsPath = enrichedSkillInstructionsPath(skill);
        if (actionId === "open-skill" && instructionsPath) openSkillInstructions(instructionsPath);
        else if (actionId === "copy-skill") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(`$${skill.name}`);
        }
        return;
      }
      const thread = resolveLinkedThread(href);
      if (thread) {
        if (actionId === "open-thread") onMarkdownLinkPress(href);
        else if (actionId === "copy-thread-link") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(hostedThreadLink(thread));
        }
        return;
      }
      const deviceUrl = deviceLoopbackUrl(href);
      if (deviceUrl) {
        if (actionId === "open-on-device") {
          markdownLinkRequest.current?.abort();
          openLocalPreview(
            { environmentId: String(props.environmentId), threadId: String(props.threadId) },
            deviceUrl,
          );
        } else if (actionId === "copy-link") {
          cancelPendingWorkRowCopy();
          copyTextWithHaptic(href);
        }
        return;
      }
      const target = resolveFileChipTarget(href, props.workspaceRoot, readHomeDirectory());
      if (!target) return;
      switch (actionId) {
        case "copy-full-path":
        case "copy-relative-path": {
          const presentation = resolveMarkdownLinkPresentation(href);
          const path =
            presentation.kind === "file"
              ? resolveFileLinkPath(props.workspaceRoot, presentation.path, readHomeDirectory())
              : null;
          if (presentation.kind !== "file" || path === null) return;
          cancelPendingWorkRowCopy();
          markdownLinkRequest.current?.abort();
          const request = new AbortController();
          markdownLinkRequest.current = request;
          void findFileLinkTarget(presentation.path, path, request.signal, reply).then((found) => {
            if (request.signal.aborted) return;
            const fullPath =
              props.workspaceRoot && !isAbsolutePath(found)
                ? resolveWorkspaceFilePath(props.workspaceRoot, found)
                : found;
            const clipboardPath = fileChipClipboardPath(
              {
                ...target,
                ...(target.fullPath ? { fullPath } : {}),
                ...(target.relativePath
                  ? {
                      relativePath:
                        resolveWorkspaceRelativeFilePath(props.workspaceRoot, fullPath) ?? fullPath,
                    }
                  : {}),
              },
              actionId,
            );
            if (clipboardPath !== undefined) copyTextWithHaptic(clipboardPath);
          });
          return;
        }
        case "open-in-diff": {
          const ref = diffThreadRef(reply);
          const found = latestTurnChangingFile(target, ref);
          if (!found || !ref) return;
          markdownLinkRequest.current?.abort();
          void Haptics.selectionAsync();
          setReviewSelectedSectionIdForThread(ref, getReviewSectionIdForCheckpoint(found.summary));
          navigation.navigate("ThreadReview", {
            ...ref,
            turnCount: found.summary.checkpointTurnCount,
            path: found.path,
          });
          return;
        }
        case "open-file":
          onMarkdownLinkPress(href, false, reply);
          return;
        case "save-to-library":
          shareFileChip(target, "save-to-library");
          return;
        case "save":
          shareFileChip(target);
          return;
      }
    },
  };
  // The image renderer is shared by every row; a size key names one host file, so merge them.
  const storedMediaSizes = useMemo(() => {
    const sizes: Record<string, { readonly width: number; readonly height: number }> = {};
    for (const entry of props.feed) {
      if (entry.type === "message" && entry.message.mediaSizes) {
        Object.assign(sizes, entry.message.mediaSizes);
      }
    }
    return sizes;
  }, [props.feed]);
  const renderMarkdownImage: ReplyImageRenderer = (image, reply) => {
    const saved = chatImage(image.href, reply);
    if (saved?.uri) {
      const { uri, name, mimeType } = saved;
      return (
        <ThreadMarkdownImageView
          uri={uri}
          sourceKey={uri}
          alt={image.alt}
          unavailable={false}
          knownSize={storedMediaSizes[markdownImageSizeKey(image.href)]}
          actionsSource={{ uri, name, mimeType }}
          onPressPreview={onPressPreview}
        />
      );
    }
    if (saved && fileAccessDenied) {
      const { resource, name, mimeType } = saved;
      return (
        <ThreadMarkdownImage
          environmentId={props.environmentId}
          resource={resource}
          alt={image.alt}
          storedSize={storedMediaSizes[markdownImageSizeKey(image.href)]}
          actionsSource={{ environmentId: props.environmentId, resource, name, mimeType }}
          onPressPreview={onPressPreview}
        />
      );
    }
    const media = resolveMarkdownMediaPreview(image.href, {
      environmentId: props.environmentId,
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      imageEmbed: true,
    });
    if (media?.kind === "video") {
      return (
        <ThreadMarkdownVideo
          key={image.href}
          source={{ ...media.source, name: image.alt ?? media.source.name }}
          onPlaybackStart={onInlinePlaybackStart}
        />
      );
    }
    if (media?.kind === "audio") {
      return (
        <ThreadInlineFilePreview
          key={image.href}
          source={media.source}
          onOpen={() => onMarkdownLinkPress(image.href, true)}
          onPlaybackStart={onInlinePlaybackStart}
        />
      );
    }
    const fileLink = resolveMarkdownLinkPresentation(image.href);
    if (
      (media && (media.kind === "pdf" || media.kind === "document" || media.kind === "file")) ||
      (fileLink.kind === "file" && fileLink.line !== undefined)
    ) {
      const name =
        media?.source.name ?? (fileLink.kind === "file" ? fileLink.label : gt`Open file`);
      return (
        <Text
          accessibilityRole="link"
          accessibilityLabel={gt`Open ${{ name }}`}
          onPress={() => onMarkdownLinkPress(image.href, true)}
          style={{
            color: markdownStyles.assistant.nativeTextStyle.linkColor,
            fontSize: markdownStyles.assistant.nativeTextStyle.fontSize,
            lineHeight: markdownStyles.assistant.nativeTextStyle.lineHeight,
          }}
        >
          {name}
        </Text>
      );
    }
    const imageSource = classifyMarkdownImageSource(image.href, props.workspaceRoot ?? null);
    if (imageSource._tag === "Direct") {
      return (
        <ThreadMarkdownImageView
          uri={normalizeNativeMarkdownUrl(imageSource.uri)}
          sourceKey={imageSource.uri}
          format={
            /\.svg(?:[?#]|$)/i.test(imageSource.uri) || INLINE_SVG_DATA_URL.test(imageSource.uri)
              ? "svg"
              : undefined
          }
          unavailable={false}
          alt={image.alt}
          actionsSource={media?.source.actionsSource}
          onPressPreview={onPressPreview}
        />
      );
    }
    if (
      media?.kind !== "image" ||
      !("resource" in media.source) ||
      media.source.resource._tag !== "media-file"
    ) {
      return <ThreadMarkdownImageUnavailable alt={image.alt} />;
    }
    return (
      <ThreadMarkdownImage
        environmentId={media.source.environmentId}
        resource={media.source.resource}
        alt={image.alt}
        storedSize={storedMediaSizes[markdownImageSizeKey(image.href)]}
        srcFragment={media.source.srcFragment}
        actionsSource={media.source.actionsSource}
        onPressPreview={onPressPreview}
      />
    );
  };
  const renderViewedImage: ViewedImageRenderer = (
    path,
    storedSize,
    availableWidth = contentWidth,
  ) => {
    const viewedImage = resolveViewedImageAsset(path, {
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
    });
    const media = viewedImage
      ? resolveMarkdownMediaPreview(viewedImageMarkdownSource(path), {
          environmentId: props.environmentId,
          threadId: props.threadId,
          workspaceRoot: props.workspaceRoot,
          imageEmbed: true,
        })
      : null;
    const actionsSource = media?.source.actionsSource;
    return viewedImage ? (
      <MarkdownImageAvailableWidthContext value={availableWidth}>
        <ThreadMarkdownImage
          environmentId={props.environmentId}
          resource={viewedImage.resource}
          alt={viewedImage.alt}
          storedSize={storedSize}
          srcFragment={viewedImage.srcFragment}
          actionsSource={
            actionsSource && "resource" in actionsSource
              ? { ...actionsSource, resource: viewedImage.resource }
              : undefined
          }
          onPressPreview={onPressPreview}
        />
      </MarkdownImageAvailableWidthContext>
    ) : null;
  };
  const markdownStyles = useMarkdownStyles();
  const renderReasoning: RenderReasoning = (text, options) => (
    <AssistantMarkdownContent
      markdown={text}
      liveFolds={options?.sourceId ? markdownFolds : undefined}
      liveFoldPath={options?.sourceId}
      environmentId={props.environmentId}
      onCopyThought={options?.copyThought ? () => void copyThought(text) : undefined}
      {...(options?.sourceId
        ? {
            citationSource: { threadId: props.threadId, messageId: options.sourceId },
            onCiteAssistantText: props.onCiteAssistantText,
          }
        : {})}
      markdownStyles={markdownStyles.assistant}
      linkHandlers={markdownLinkHandlers}
      renderImage={renderMarkdownImage}
      skills={props.skills}
    />
  );
  const reviewCommentColors = useReviewCommentColors();
  const unsettledTurnId = threadFeedRunIsUnsettled(props.latestRun) ? props.latestRun.runId : null;
  const runlessWorkActive = props.runlessWorkActive ?? false;
  const compactionLabelsByEntryId = useMemo(
    () => threadFeedCompactionLabels(props.feed, m),
    [props.feed, m],
  );
  // One sheet for the setup's card, chip, and summary row, so it stays open as setup moves between them.
  const [setupDetailsThreadId, setSetupDetailsThreadId] = useState<string | null>(null);
  const setupDetailsOpen = setupDetailsThreadId === props.threadId && !!props.worktreeSetup;
  const openSetupDetails = () => setSetupDetailsThreadId(props.threadId);
  // LegendList caches rows across renderItem changes. Keep their shared inputs current,
  // including turn completion when the last message arrives before the turn settles.
  const listAppearanceData = {
    // Rows hold translated text, so a language switch has to invalidate them.
    locale,
    setupDetailsOpen,
    disclosureLayout,
    canCiteInThread: props.canCiteInThread,
    onCiteAssistantText: props.onCiteAssistantText,
    formatMessageTime,
    worktreeSetup: props.worktreeSetup,
    preparingWorktree: props.preparingWorktree,
    dispatchingMessageId: props.dispatchingMessageId,
    canEditPending: props.onEditPendingMessage !== null,
    unsettledTurnId,
    runlessWorkActive,
    copiedRowId,
    expandedWorkGroups,
    expandedWorkRows,
    workRowSizing,
    screenColor,
    previewTunnelOff,
    windowsDrivePaths,
    resolveImageSource: markdownLinkHandlers.resolveImageSource,
    workspaceRoot: props.workspaceRoot,
    threadTitle: props.threadTitle,
    iconSubtleColor,
    markdownStyles,
    reviewCommentColors,
    themeAppearance,
    userBubbleColor,
    viewportWidth,
    contentWidth,
    skills: props.skills,
    workflowOpening,
  };
  const reportHeaderMaterialVisibility = (visible: boolean) => {
    if (headerMaterialVisibleRef.current === visible) {
      return;
    }
    headerMaterialVisibleRef.current = visible;
    onHeaderMaterialVisibilityChange?.(visible);
  };
  const feedThreadKey = scopedThreadKey(props.environmentId, props.threadId);
  const [loadedListKey, setLoadedListKey] = useState<string | null>(null);
  const historyAutoLoadRef = useRef<ThreadHistoryAutoLoadState>(
    INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  );
  const autoLoadThreadKeyRef = useRef(feedThreadKey);
  const autoLoadSettleFrameRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const keyboardDismissDragOriginRef = useRef<number | null>(null);
  const reflowScrollPendingRef = useRef(false);
  const reflowSettleFrameRef = useRef<number | null>(null);
  const headerSizeRef = useRef(usesNativeAutomaticInsets ? 0 : topContentInset);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels animation frames when the feed unmounts
  useEffect(
    () => () => {
      if (autoLoadSettleFrameRef.current !== null) {
        cancelAnimationFrame(autoLoadSettleFrameRef.current);
        autoLoadSettleFrameRef.current = null;
      }
      if (reflowSettleFrameRef.current !== null) {
        cancelAnimationFrame(reflowSettleFrameRef.current);
        reflowSettleFrameRef.current = null;
      }
      reflowScrollPendingRef.current = false;
    },
    [],
  );
  const [workGroupScrollPositions] = useState(
    () => new Map<string, ThreadWorkGroupScrollPosition>(),
  );
  const [expandedWorkRowHeights] = useState(() => new Map<string, number>());

  // Opening at a message: once the filled list has loaded, the render that sees
  // the jump unfolds a run hiding the message and stops following the end, so
  // the committed list holds the target row with end maintenance off.
  // Opening at the last user message rides the same path once, from the first rows the feed shows.
  const [openAnchorMessageId, setOpenAnchorMessageId] = useState<MessageId | null | undefined>();
  if (openAnchorMessageId === undefined && props.feed.length > 0) {
    const lastUserMessage =
      props.openAtLastUserMessage && !props.jumpToMessageId
        ? props.feed.findLast((entry) => entry.type === "message" && entry.message.role === "user")
        : undefined;
    setOpenAnchorMessageId(lastUserMessage?.type === "message" ? lastUserMessage.message.id : null);
  }
  // An explicit jump owns the opening; the feed must not return to the anchor after it lands.
  if (props.jumpToMessageId && openAnchorMessageId) setOpenAnchorMessageId(null);
  const jumpToMessageId = props.jumpToMessageId ?? openAnchorMessageId ?? null;
  const jumpsToOpenAnchor = !props.jumpToMessageId && jumpToMessageId !== null;
  const jumpReady = !!jumpToMessageId && loadedListKey === feedThreadKey;
  if (jumpReady && revealedMessageId !== jumpToMessageId) {
    setInteractionState((current) => ({ ...current, revealedMessageId: jumpToMessageId }));
  }
  const {
    visit,
    seenNow,
    active: assistantActive,
    record,
    publish,
  } = useAssistantHistory(inbox, focused, quietShell?.lastVisitedAt ?? null, () =>
    setInteractionState((current) => ({
      ...current,
      questionChoices: new Map(),
      revealedMessageId: null,
    })),
  );
  const [appendPendingTurn] = useState(createPendingTurnAppender);
  const {
    presentation: basePresentedFeed,
    workRunId,
    unread,
    replies,
    failedRunIds,
    openWorkId,
  } = useThreadFeedPresentation(
    props,
    expandedTurnIds,
    interactionState.questionChoices,
    visit,
    expandedWorkGroups,
    revealedMessageId,
  );
  // Keep these derivations separate so React Compiler can reuse extraData. A fresh
  // extraData makes LegendList recheck fixed sizes for every row, including offscreen ones.
  const presentedFeed = useMemo(
    () =>
      appendGuestPendingMessages(
        appendPendingTurn(basePresentedFeed, { zen: props.toolCallVisibility === "zen" }, m),
        guestShare,
        m,
      ),
    [appendPendingTurn, basePresentedFeed, props.toolCallVisibility, m, guestShare],
  );
  useImperativeHandle(
    props.liveThreadRef,
    () => () =>
      presentedFeed.flatMap((entry) => {
        switch (entry.type) {
          case "message": {
            const { message } = entry;
            if (workflowOpening?.messageId === message.id)
              return [workflowOpening.name ?? "Workflow"];
            if (isThreadMoveMessage(message)) return ["Thread moved"];
            const attribution = resolveUserMessagePresentation(message).attribution;
            const folded = attribution === "automation" || attribution === "agent";
            const expanded =
              expandedWorkRows[(folded ? attribution : "message") + ":" + message.id];
            const collapsed = folded
              ? !expanded
              : (measuredFolds.get(message.id) ??
                (measuredFolds.has(message.id) ? false : undefined));
            const text = visibleLiveMessage(
              message.role === "assistant"
                ? {
                    ...message,
                    text: visibleMarkdownDetails(message.text, entry.id, markdownFolds, m),
                  }
                : message,
              collapsed === true
                ? "preview"
                : expanded || collapsed === false
                  ? "open"
                  : "unmeasured",
            );
            return text ? [liveMessageAuthor(message) + ": " + text] : [];
          }
          case "guest-pending":
            return ["guest: " + entry.message.text];
          case "sent-message":
            return [
              "assistant: " +
                visibleLiveMessage(
                  {
                    role: "assistant",
                    text: visibleMarkdownDetails(entry.text, entry.id, markdownFolds, m),
                  },
                  "open",
                ),
            ];
          case "activity-group":
            return entry.activities.map((activity) => {
              const item = activity.projectedItem.item;
              if (item.type === "proposed_plan")
                return visibleLiveMessage(
                  {
                    role: "assistant",
                    text: visibleMarkdownDetails(item.markdown, item.id, markdownFolds, m),
                  },
                  "open",
                );
              const read = liveWorkReaders.get(activity.id);
              if (read) return visibleLiveMessage({ role: "assistant", text: read() }, "open");
              const open = expandedWorkRows[activity.id] === true;
              const label =
                activity.groupStandIn?.label ?? workEntryRowLabel(activity.workEntry, open, m);
              const reasoning = activity.projectedItem.item.type === "reasoning";
              const detail =
                reasoning && (open || activity.groupedToolDetail)
                  ? activity.workEntry.detail
                  : open
                    ? activity.detail
                    : undefined;
              return [label, detail].filter(Boolean).join(" ");
            });
          case "work-toggle":
            return [entry.summary];
          case "run-fold":
            return [entry.label];
          case "thinking":
            return entry.label ? [entry.label] : [];
          default:
            return [];
        }
      }),
  );
  const pendingFoldMessageId =
    presentedFeed.findLast((entry) => entry.type === "pending-fold")?.messageId ?? null;
  const jumpRunId =
    jumpReady &&
    !presentedFeed.some((entry) => threadFeedEntryMatchesSource(entry, jumpToMessageId))
      ? messageFoldRunId(props.feed, jumpToMessageId, presentedFeed, props.latestRun, {
          toolCallVisibility: props.toolCallVisibility ?? "showAll",
          foldBackgroundUpdates: props.foldBackgroundUpdates ?? false,
          hasSubagents: props.onOpenAgents !== undefined,
        })
      : null;
  if (jumpRunId && !expandedTurnIds.has(jumpRunId)) {
    setInteractionState((current) => ({
      ...current,
      runFolds: expandRunFold(current.runFolds, jumpRunId),
    }));
  }
  const handedOffSetup =
    props.worktreeSetup && worktreeSetupHandedOff(props.worktreeSetup)
      ? props.worktreeSetup.snapshot
      : null;
  const setupAnchorIndex =
    props.worktreeSetup || props.preparingWorktree
      ? resolveWorktreeSetupAnchorIndex(presentedFeed, handedOffSetup)
      : -1;
  // As on web, setup still running after the agent took the turn rides on the live Working row.
  const setupFoldRowId =
    handedOffSetup?.phase === "running"
      ? (presentedFeed.find(
          (entry, index) =>
            index > setupAnchorIndex &&
            entry.type === "run-fold" &&
            entry.workingSince !== undefined,
        )?.id ?? null)
      : null;
  const [groupFeed] = useState(createThreadFeedGrouping);
  const groupedFeed = useMemo(
    () =>
      groupFeed(presentedFeed, {
        workflowOpeningMessageId: workflowOpening?.messageId,
        setupAnchorIndex,
        unfoldedFeed: props.feed,
        failedRunIds,
      }),
    [
      groupFeed,
      presentedFeed,
      workflowOpening?.messageId,
      setupAnchorIndex,
      props.feed,
      failedRunIds,
    ],
  );
  const [landedListKey, setLandedListKey] = useState<string | null>(null);
  // LegendList reports ready, and shows its rows, while rows measured during its initial scroll can
  // still leave it hundreds of points short of the end; isAtEnd stays true through that.
  const settling = props.feed.length > 0 && landedListKey !== feedThreadKey;
  const landingFallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLandingFallback = () => {
    if (landingFallback.current !== null) {
      clearTimeout(landingFallback.current);
      landingFallback.current = null;
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the landing fallback timer when switching threads or unmounting
  useEffect(() => {
    if (feedThreadKey.length > 0 && landingFallback.current !== null) {
      clearTimeout(landingFallback.current);
      landingFallback.current = null;
    }
    return () => {
      if (landingFallback.current !== null) {
        clearTimeout(landingFallback.current);
        landingFallback.current = null;
      }
    };
  }, [feedThreadKey]);
  const reportMetrics = (ready: boolean): boolean => {
    const state = listRef.current?.getState();
    if (!state) return false;
    const didLand =
      settling &&
      ready &&
      !jumpsToOpenAnchor &&
      (state.distanceFromEnd <= 2 || !state.isFollowingEnd || Boolean(jumpToMessageId));
    if (didLand) {
      clearLandingFallback();
      setLandedListKey(feedThreadKey);
    }
    // Offset 0 before the first positioning, and the gaps while rows measure in, are not the
    // user leaving the end; only a scroll away stops end following.
    onIsAtEndChange?.(settling || state.isAtEnd || state.isFollowingEnd);
    return didLand;
  };
  const handleMetricsChange = () => reportMetrics(loadedListKey === feedThreadKey);
  const gapSeamsByRow = useMemo(
    () =>
      historyGapSeamsByRow(
        props.historyControls?.gaps,
        groupedFeed,
        (row) =>
          row.type === "guest-pending" || row.type === "pending-fold"
            ? undefined
            : feedEntryHistoryEndOrdinal(row),
        (row) => (row.type === "run-fold" && !row.expanded ? row.runId : undefined),
      ),
    [props.historyControls?.gaps, groupedFeed],
  );
  const gapRowsKey = gapSeamsByRow.size === 0 ? "" : JSON.stringify([...gapSeamsByRow]);
  const historyLoading = props.historyControls?.loading ?? false;
  const listExtraData = {
    appearance: listAppearanceData,
    trackingAnswers: assistantActive && !settling,
    pendingFoldMessageId,
    setupAnchorId: presentedFeed[setupAnchorIndex]?.id,
    setupFoldRowId,
    gapRowsKey,
    gapLoading: gapSeamsByRow.size > 0 && historyLoading,
  };
  const onLoadGap = props.historyControls?.onLoadGap;
  const gapControls = (rowId: string | null) =>
    onLoadGap
      ? gapSeamsByRow
          .get(rowId)
          ?.map((seam) => (
            <ThreadFeedGapControl
              key={seam}
              loading={historyLoading}
              onLoad={() => onLoadGap(seam)}
            />
          ))
      : null;
  const { contentInsetEndAdjustment } = props;
  const attachList = (list: LegendListRef | null) => {
    listRef.current = list;
    const bottom = contentInsetEndAdjustment.get();
    if (list && bottom > 0) list.reportContentInset({ bottom });
  };
  const jumpIndex = jumpReady
    ? presentedFeed.findIndex((entry) => threadFeedEntryMatchesSource(entry, jumpToMessageId))
    : null;
  const landJump = useEffectEvent((index: number) => {
    const list = listRef.current;
    if (!list) return;
    let cancelled = false;
    const positioning =
      index === -1
        ? undefined
        : list.scrollToIndex(
            jumpsToOpenAnchor
              ? {
                  index,
                  viewPosition: 0,
                  // A native content inset already clears the bars.
                  viewOffset:
                    (usesNativeAutomaticInsets ? 0 : anchorTopInset) + CHAT_LIST_ANCHOR_OFFSET,
                  animated: false,
                }
              : { index, viewPosition: 0.2, animated: false },
          );
    void Promise.resolve(positioning).then(() => {
      if (cancelled || listRef.current !== list) return;
      if (jumpsToOpenAnchor) {
        setOpenAnchorMessageId(null);
        setLandedListKey(feedThreadKey);
      } else props.onJumpedToMessage?.();
    });
    return () => {
      cancelled = true;
    };
  });
  // A jump can unfold a run; keep end maintenance off until its position settles.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the native list to the jump target after the commit that rendered its row
  useEffect(() => {
    if (jumpIndex !== null) return landJump(jumpIndex);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Jumping to a different message whose row index is unchanged must still land the jump.
  }, [jumpToMessageId, jumpIndex]);

  const viewportRef = useRef<ViewInstance>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this feed so read aloud can scroll the word it reads into view
  useEffect(
    () =>
      registerReadAloudFeed({
        measure: (callback) =>
          viewportRef.current?.measureInWindow((_x, top, _width, height) =>
            callback({ top, height }),
          ),
        offset: () => listRef.current?.getState().scroll ?? 0,
        scrollBy: (delta) => {
          const list = listRef.current;
          if (list)
            void list.scrollToOffset({
              offset: Math.max(0, list.getState().scroll + delta),
              animated: true,
            });
        },
      }),
    [listRef],
  );

  const handleViewportLayout = (event: LayoutChangeEvent) => {
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    const nextHeight = Math.round(event.nativeEvent.layout.height);
    if (splitLayout) lastSplitViewport = { windowWidth, width: nextWidth, height: nextHeight };
    setViewportWidth((current) => (Math.abs(current - nextWidth) > 1 ? nextWidth : current));
    setViewportHeight((current) => (Math.abs(current - nextHeight) > 1 ? nextHeight : current));
  };

  const anchoredEndSpace = resolveChatListAnchoredEndSpace(
    presentedFeed,
    props.anchorMessageId,
    (entry) => (entry.type === "message" ? entry.id : null),
    { anchorOffset: anchorTopInset + CHAT_LIST_ANCHOR_OFFSET },
  );
  const contentTopInsetOffset = usesNativeAutomaticInsets ? anchorTopInset : 0;
  const historyAutoLoadSuppressed =
    settling ||
    loadedListKey !== feedThreadKey ||
    jumpToMessageId !== null ||
    anchoredEndSpace !== undefined;
  const dispatchHistoryAutoLoad = (
    type: "scroll" | "intent-up" | "sync" | "layout-settled",
    nativeEvent?: NativeScrollEvent,
  ) => {
    if (props.historyControls === undefined && historyAutoLoadRef.current.phase === "idle") {
      return;
    }
    const listState = listRef.current?.getState();
    if (!listState || listState.dataKey !== feedThreadKey) return;
    const scrollOffset = (nativeEvent?.contentOffset.y ?? listState.scroll) + contentTopInsetOffset;
    const viewportSize = Math.max(
      0,
      (nativeEvent?.layoutMeasurement.height ?? listState.scrollLength) - contentTopInsetOffset,
    );
    const contentSize = listState.contentLength;
    const viewport: ThreadHistoryAutoLoadViewport = {
      scrollOffset,
      viewportSize,
      contentSize,
      timestampMs: nowTimestampMs(),
      suppressed:
        historyAutoLoadSuppressed ||
        reflowAnchorRef.current !== null ||
        reflowScrollPendingRef.current,
    };
    const gaps: ThreadHistoryAutoLoadGap[] = [];
    if (gapSeamsByRow.size > 0 && props.historyControls?.onLoadGap) {
      const headerSize = headerSizeRef.current;
      for (const [rowId, seams] of gapSeamsByRow) {
        const rowPosition = rowId === null ? undefined : listState.positionByKey(rowId);
        const offset =
          rowId === null
            ? contentSize
            : rowPosition !== undefined && Number.isFinite(rowPosition)
              ? headerSize + rowPosition
              : Number.NaN;
        for (const seamItemId of seams) {
          gaps.push({ seamItemId, offset });
        }
      }
    }
    const boundary: ThreadHistoryAutoLoadBoundary = {
      hasMoreHistory: props.historyControls?.hasMoreHistory ?? false,
      loading: props.historyControls?.loading ?? false,
      error: props.historyControls?.error ?? null,
      leadingItemId: props.feed[0]?.id ?? null,
      gaps,
    };
    const next = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
      type,
      viewport,
      boundary,
    });
    historyAutoLoadRef.current = next.state;
    if (next.effect?.type === "load" && props.historyControls) {
      if (next.effect.target.kind === "top") {
        props.historyControls.onLoadEarlier();
      } else {
        void props.historyControls.onLoadGap(next.effect.target.seamItemId);
      }
    }
  };
  const dispatchHistoryAutoLoadEvent = useEffectEvent((type: "sync" | "layout-settled") =>
    dispatchHistoryAutoLoad(type),
  );
  const scheduleHistoryAutoLoadSettle = useEffectEvent(() => {
    if (historyAutoLoadRef.current.phase !== "settling") return;
    if (autoLoadSettleFrameRef.current !== null) {
      cancelAnimationFrame(autoLoadSettleFrameRef.current);
    }
    autoLoadSettleFrameRef.current = requestAnimationFrame(() => {
      autoLoadSettleFrameRef.current = null;
      if (historyAutoLoadRef.current.phase === "settling") {
        dispatchHistoryAutoLoadEvent("layout-settled");
      }
    });
  });
  // Moving the Android header under a held finger generates a reverse scroll.
  const chrome = useScrollChrome({
    revealAtEnd: true,
    deferUntilDragEnd: Platform.OS === "android",
  });
  const linkedScrollRef = useLinkedScrollRef("conversation", props.contentInsetEndAdjustment);
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    chrome.onScroll(event);
    const { nativeEvent } = event;
    reportHeaderMaterialVisibility(
      nativeEvent.contentOffset.y + (usesNativeAutomaticInsets ? barInset : 0) > 6,
    );
    handleMetricsChange();
    readAloudFeedScrolled();
    const dragOrigin = keyboardDismissDragOriginRef.current;
    if (
      dragOrigin !== null &&
      dragOrigin - nativeEvent.contentOffset.y > KEYBOARD_DISMISS_DRAG_DISTANCE
    ) {
      keyboardDismissDragOriginRef.current = null;
      void KeyboardController.dismiss();
    }
    if (props.historyControls !== undefined || historyAutoLoadRef.current.phase !== "idle") {
      const normalizedOffset = nativeEvent.contentOffset.y + contentTopInsetOffset;
      dispatchHistoryAutoLoad(
        isDraggingRef.current && normalizedOffset < -1 ? "intent-up" : "scroll",
        nativeEvent,
      );
    }
  };
  const handleTotalSizeChange = () => {
    handleMetricsChange();
    scheduleHistoryAutoLoadSettle();
  };
  const handleHeaderSizeChange = (size: number) => {
    if (Number.isFinite(size)) {
      headerSizeRef.current = size;
    }
    handleMetricsChange();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the list's end state and size updates to report metrics and settle history auto-loads
  useLayoutEffect(() => {
    const state = listRef.current?.getState();
    if (!state) return;
    handleMetricsChange();
    const stops = [
      state.listen("isAtEnd", handleMetricsChange),
      state.listen("isFollowingEnd", handleMetricsChange),
      state.listen("totalSize", handleTotalSizeChange),
      state.listen("footerSize", handleMetricsChange),
      state.listen("headerSize", handleHeaderSizeChange),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [listRef, handleHeaderSizeChange, handleMetricsChange, handleTotalSizeChange]);
  const historyHasMore = props.historyControls?.hasMoreHistory ?? false;
  const historyError = props.historyControls?.error ?? null;
  const historyLeadingItemId = props.feed[0]?.id ?? null;
  const syncHistoryAutoLoad = useEffectEvent(
    (snapshot: {
      readonly threadKey: string;
      readonly hasMoreHistory: boolean;
      readonly loading: boolean;
      readonly error: string | null;
      readonly leadingItemId: string | null;
      readonly gapRowsKey: string;
      readonly suppressed: boolean;
    }) => {
      if (autoLoadThreadKeyRef.current !== snapshot.threadKey) {
        autoLoadThreadKeyRef.current = snapshot.threadKey;
        isDraggingRef.current = false;
        reflowScrollPendingRef.current = false;
        if (autoLoadSettleFrameRef.current !== null) {
          cancelAnimationFrame(autoLoadSettleFrameRef.current);
          autoLoadSettleFrameRef.current = null;
        }
        if (reflowSettleFrameRef.current !== null) {
          cancelAnimationFrame(reflowSettleFrameRef.current);
          reflowSettleFrameRef.current = null;
        }
        historyAutoLoadRef.current = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
          type: "reset",
        }).state;
      }
      dispatchHistoryAutoLoad("sync");
      if (historyAutoLoadRef.current.phase === "settling") {
        scheduleHistoryAutoLoadSettle();
      } else if (autoLoadSettleFrameRef.current !== null) {
        cancelAnimationFrame(autoLoadSettleFrameRef.current);
        autoLoadSettleFrameRef.current = null;
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the imperative scroll history auto-loader with thread switches, load completion, and layout settle
  useEffect(() => {
    syncHistoryAutoLoad({
      threadKey: feedThreadKey,
      hasMoreHistory: historyHasMore,
      loading: historyLoading,
      error: historyError,
      leadingItemId: historyLeadingItemId,
      gapRowsKey,
      suppressed: historyAutoLoadSuppressed,
    });
  }, [
    feedThreadKey,
    gapRowsKey,
    historyAutoLoadSuppressed,
    historyError,
    historyHasMore,
    historyLeadingItemId,
    historyLoading,
  ]);
  const [previousLatestRun, setPreviousLatestRun] = useState(props.latestRun);
  if (previousLatestRun !== props.latestRun) {
    setPreviousLatestRun(props.latestRun);
    const latest = props.latestRun;
    const previous = previousLatestRun;
    if (latest && previous) {
      setInteractionState((current) => {
        const next = runFoldsAfterLatestRunChange(current.runFolds, previous, latest);
        return next === current.runFolds ? current : { ...current, runFolds: next };
      });
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears copy feedback, pending copy fetches, disclosure animation timers, and disclosure and reflow frames on unmount
  useEffect(
    () => () => {
      workRowCopyRef.current?.cancel();
      if (copyFeedbackTimeoutRef.current) clearTimeout(copyFeedbackTimeoutRef.current);
      if (disclosureMotionTimer.current !== null) clearTimeout(disclosureMotionTimer.current);
      if (disclosureSettleFrameRef.current !== null) {
        cancelAnimationFrame(disclosureSettleFrameRef.current);
      }
      if (disclosureSettleSecondFrameRef.current !== null) {
        cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
      }
      if (reflowFrameRef.current !== null) cancelAnimationFrame(reflowFrameRef.current);
    },
    [],
  );

  const settleDisclosureAfterLayout = () => {
    if (disclosureSettleFrameRef.current !== null) {
      cancelAnimationFrame(disclosureSettleFrameRef.current);
    }
    if (disclosureSettleSecondFrameRef.current !== null) {
      cancelAnimationFrame(disclosureSettleSecondFrameRef.current);
    }
    disclosureSettleFrameRef.current = requestAnimationFrame(() => {
      disclosureSettleSecondFrameRef.current = requestAnimationFrame(() => {
        const motion = disclosureMotionRef.current;
        if (motion && !motion.playing) {
          const playing = { ...motion, playing: true };
          disclosureMotionRef.current = playing;
          setDisclosureLayout(playing);
          disclosureMotionTimer.current = setTimeout(
            () => {
              disclosureMotionRef.current = null;
              setDisclosureLayout(null);
              disclosureMotionTimer.current = null;
            },
            DISCLOSURE_DETAIL_DELAY_MS + DISCLOSURE_DETAIL_FADE_MS + 16,
          );
        }
        disclosureSettleFrameRef.current = null;
        disclosureSettleSecondFrameRef.current = null;
      });
    });
  };

  const working = props.activeWorkStartedAt !== null || props.runlessWorkActive === true;
  const captureDisclosurePosition = (anchorKey: string, pauseLiveFollow = false) => {
    const list = listRef.current;
    if (list && (pauseLiveFollow || !(working && list.getState().isFollowingEnd))) {
      list.cancelScroll();
      list.anchorVisibleContent({ key: anchorKey });
    }
    if (list && !working && !reduceMotion) {
      const state = list.getState();
      const anchorIndex = state.indexByKey(anchorKey);
      if (anchorIndex !== undefined) {
        const anchor = state.positionAtIndex(anchorIndex);
        const anchorTop = state.elementAtIndex(anchorIndex)?.getBoundingClientRect().top;
        const positions = new Map<string, number>();
        for (let i = state.startBuffered; i <= state.endBuffered; i++) {
          const item = groupedFeed[i];
          if (!item) continue;
          const displayed =
            disclosureMotionRef.current &&
            state.elementAtIndex(i)?.firstElementChild?.getBoundingClientRect().top;
          positions.set(
            item.id,
            displayed != null && anchorTop !== undefined
              ? displayed - anchorTop
              : state.positionAtIndex(i) - anchor,
          );
        }
        const motion = {
          positions,
          anchorIndex,
          anchorToEnd: (feedContentEnd(state) ?? anchor) - anchor,
          list,
          playing: false,
        };
        if (disclosureMotionTimer.current !== null) clearTimeout(disclosureMotionTimer.current);
        disclosureMotionRef.current = motion;
        setDisclosureLayout(motion);
        settleDisclosureAfterLayout();
      }
    }
  };

  // A cached row needs the current feed and motion preference when toggled.
  const preserveDisclosurePosition = useStableCallback(captureDisclosurePosition);

  const handleItemSizeChanged = (info: { readonly itemKey: string; readonly size: number }) => {
    // A stream can resize rows every frame. Let an idle toggle finish if work starts mid-hold.
    if (!working && disclosureMotionRef.current && !disclosureMotionRef.current.playing) {
      settleDisclosureAfterLayout();
    }
    const reflowAnchor = reflowAnchorRef.current;
    if (reflowAnchor?.key !== info.itemKey) return;
    // Positions update after this callback; correct once the batch has settled.
    if (reflowFrameRef.current !== null) cancelAnimationFrame(reflowFrameRef.current);
    reflowFrameRef.current = requestAnimationFrame(() => {
      reflowFrameRef.current = null;
      const list = listRef.current;
      if (reflowAnchorRef.current !== reflowAnchor || !list) return;
      reflowAnchorRef.current = null;
      const state = list.getState();
      const position = state.positionByKey(reflowAnchor.key);
      const size = state.sizes.get(reflowAnchor.key);
      if (position === undefined || size === undefined) return;
      reflowScrollPendingRef.current = true;
      dispatchHistoryAutoLoad("sync");
      if (reflowSettleFrameRef.current !== null) {
        cancelAnimationFrame(reflowSettleFrameRef.current);
        reflowSettleFrameRef.current = null;
      }
      void Promise.resolve(
        list.scrollToOffset({
          offset:
            position + reflowAnchor.rowTopOffset + reflowAnchor.ratio * (size - reflowAnchor.size),
          animated: false,
        }),
      ).finally(() => {
        if (!reflowScrollPendingRef.current) return;
        reflowSettleFrameRef.current = requestAnimationFrame(() => {
          reflowSettleFrameRef.current = null;
          if (!reflowScrollPendingRef.current) return;
          reflowScrollPendingRef.current = false;
          if (historyAutoLoadRef.current.phase === "idle") {
            dispatchHistoryAutoLoad("sync");
          }
        });
      });
    });
  };

  const commitCopyWorkRow = (rowId: string, value: string) => {
    copyTextWithHaptic(value, {
      target: "thread-work-row",
      feedback: "selection",
    });
    setInteractionState((current) => ({ ...current, copiedRowId: rowId }));
    if (copyFeedbackTimeoutRef.current) {
      clearTimeout(copyFeedbackTimeoutRef.current);
    }
    copyFeedbackTimeoutRef.current = setTimeout(() => {
      setInteractionState((current) =>
        current.copiedRowId === rowId ? { ...current, copiedRowId: null } : current,
      );
      copyFeedbackTimeoutRef.current = null;
    }, 1200);
  };

  const onCopyWorkRow = (request: WorkRowCopyRequest) => {
    let coordinator = workRowCopyRef.current;
    if (coordinator === null) {
      coordinator = createWorkRowCopyCoordinator({ onCopyStart: notifyClipboardWriteStart });
      workRowCopyRef.current = coordinator;
    }
    void coordinator.copy({
      ...request,
      resolve: m,
      onCopy: commitCopyWorkRow,
    });
  };

  const onToggleWorkGroup = (groupId: string, anchorKey: string) => {
    preserveDisclosurePosition(anchorKey, true);
    setInteractionState((current) =>
      setThreadFolds(
        current,
        [{ kind: "group", key: groupId }],
        !current.expandedWorkGroups[groupId],
      ),
    );
  };

  const toggleWorkRow = (rowId: string, groupId?: string) => {
    setInteractionState((current) =>
      setThreadFolds(
        current,
        [{ kind: "row", key: rowId, groupId }],
        !current.expandedWorkRows[rowId],
      ),
    );
  };

  const onToggleWorkRow = (rowId: string, anchorKey: string) => {
    preserveDisclosurePosition(anchorKey);
    toggleWorkRow(rowId);
  };

  const onToggleToolRow = (rowId: string, anchorKey: string, groupId?: string) => {
    preserveDisclosurePosition(anchorKey, true);
    toggleWorkRow(rowId, groupId);
  };

  const onToggleUserMessage = useStableCallback((rowId: string, anchorKey: string) => {
    const list = listRef.current;
    if (expandedWorkRows[rowId] && list) {
      const anchor = list.anchorVisibleContent({ key: anchorKey, hold: false });
      const nextKey = groupedFeed[groupedFeed.findIndex((item) => item.id === anchorKey) + 1]?.id;
      // Once the message top is scrolled away, collapse toward it like the web: what follows stays put.
      if (anchor && anchor.offset > 0 && nextKey) {
        onToggleWorkRow(rowId, nextKey);
        return;
      }
    }
    onToggleWorkRow(rowId, anchorKey);
  });

  const readItems = useStableCallback(() =>
    shownThreadItems(
      basePresentedFeed.filter((entry) => !entry.pendingMessage),
      expandedWorkRows,
      measuredFolds,
      workflowOpening?.messageId,
    ),
  );
  const confirmFolds = useLiveConfirmation({ feedThreadKey, interactionState });
  useLiveScreenActions(
    props.environmentId,
    props.threadId,
    !!props.liveThreadRef && canOperateThread,
    () => [
      ...liveThreadItemActions(
        readItems,
        async (folds, open) => {
          if (
            !navigation.isFocused() ||
            !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
          )
            throw new Error("The current screen is unavailable.");
          const confirmed = confirmFolds(
            (next) =>
              next.feedThreadKey === feedThreadKey && next.interactionState !== interactionState,
          );
          if (inbox)
            record(
              folds.flatMap((fold) => (fold.kind === "question" ? [fold.key] : [])),
              open,
            );
          setInteractionState((current) => setThreadFolds(current, folds, open));
          await confirmed;
        },
        (id) => requestThreadMessageJump(feedThreadKey, id),
      ),
      ...(props.onOpenAgents
        ? [
            {
              id: "open_agents",
              // oxlint-disable-next-line t3code/no-untranslated-copy -- action metadata for the voice model
              description: "Open this thread's agents",
              run: props.onOpenAgents,
            },
          ]
        : []),
    ],
  );

  const publishWork = props.onAssistantWork;
  const workExpanded = workRunId !== null && expandedTurnIds.has(workRunId);
  const toggleWork = useStableCallback(() => {
    if (workRunId)
      setInteractionState((current) =>
        setThreadFolds(
          current,
          [{ kind: "work", key: workRunId }],
          !current.runFolds.expandedRunIds.has(workRunId),
        ),
      );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The assistant exposes its live work disclosure in the composer while this list scrolls.
  useLayoutEffect(() => {
    if (!publishWork || !workRunId) return;
    publishWork({ expanded: workExpanded, toggle: toggleWork });
    return () => publishWork(null);
  }, [publishWork, workRunId, workExpanded, toggleWork]);
  const questions = inbox
    ? basePresentedFeed.filter(
        (entry): entry is Extract<ThreadFeedEntry, { type: "message" }> =>
          entry.type === "message" && entry.questionExpanded !== undefined,
      )
    : [];
  const anyOpen = questions.some((entry) => entry.questionExpanded);
  const hasQuestions = questions.length > 0;
  const toggleAll = useStableCallback(() => {
    const folds = questions.map((entry) => ({ kind: "question" as const, key: entry.message.id }));
    record(
      folds.map((fold) => fold.key),
      !anyOpen,
    );
    setInteractionState((current) => setThreadFolds(current, folds, !anyOpen));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app bar lives outside the virtualized feed.
  useLayoutEffect(() => {
    if (!publish || !hasQuestions) return;
    publish({ expanded: anyOpen, toggle: toggleAll });
    return () => publish(null);
  }, [publish, hasQuestions, anyOpen, toggleAll]);

  const onToggleQuestion = useStableCallback((id: MessageId, open: boolean) => {
    preserveDisclosurePosition(id);
    if (inbox) record([id], !open);
    setInteractionState((current) =>
      setThreadFolds(current, [{ kind: "question", key: id }], !open),
    );
  });

  const onToggleTurnFold = (runId: RunId) => {
    preserveDisclosurePosition(`run-fold:${runId}`);
    setInteractionState((current) =>
      setThreadFolds(
        current,
        [{ kind: "work", key: runId }],
        !current.runFolds.expandedRunIds.has(runId),
      ),
    );
  };

  const onPressPreview = useStableCallback((source: FilePreviewSource) => {
    markdownLinkRequest.current?.abort();
    openPreview(markdownLinkScope, { file: source });
  });

  // Without this, every row above the viewport is assumed to be
  // estimatedItemSize tall, and scrolling up through unmeasured content
  // corrects each row's height as it mounts — the feed visibly jumps.
  const getFixedItemSize = (entry: ThreadFeedRow, index: number) => {
    if (gapSeamsByRow.has(entry.id)) return undefined;
    if (entry.type === "guest-pending") return undefined;
    if (entry.type === "pending-fold") {
      return workRowSizing.fixedRowHeight === undefined
        ? undefined
        : resolveThreadFeedFixedItemSize("run-fold");
    }
    if (entry.type === "html-render") {
      return htmlRenderRowHeight(htmlRenderFrameHeight(entry.render, contentWidth));
    }
    if (workRowSizing.fixedRowHeight === undefined) {
      return undefined;
    }
    switch (entry.type) {
      case "run-fold":
        if (
          entry.collapsibleWhileWorking ||
          entry.agents ||
          entry.agentsOnly ||
          entry.deferredWorkItemIds?.length
        )
          return undefined;
        return resolveThreadFeedFixedItemSize(entry.type);
      case "work-toggle":
        return entry.thought || entry.streamingThoughtItemId ? undefined : WORK_GROUP_TOGGLE_HEIGHT;
      case "thinking":
        return WORK_GROUP_TOGGLE_HEIGHT;
      case "activity-group":
        if (entry.activities[0]?.projectedItem.item.type === "subagent") {
          return undefined;
        }
        if (isContextCompactionActivityGroup(entry) || isContextHandoffActivityGroup(entry)) {
          return undefined;
        }
        // The nested list can still be showing its expanded height during a collapse, so it is
        // measured. Until then, the list would guess a new group's height from earlier groups.
        if (entry.activities[0]?.groupedToolDetail) {
          return index === setupAnchorIndex
            ? undefined
            : joinedWorkGroupHeight(
                entry.activities,
                expandedWorkRows,
                expandedWorkRowHeights,
                workRowSizing.estimatedRowHeight,
                entry.continuesWorkLog,
              );
        }
        return entry.activities.some(
          (activity) => activity.prominent || expandedWorkRows[activity.id],
        )
          ? undefined
          : collapsedWorkLogHeight(entry.activities, entry.continuesWorkLog);
      default:
        return undefined;
    }
  };
  // Row geometry inputs mostly arrive as props with no handler here. LegendList
  // reads getFixedItemSize only when it renders, so its size cache is cleared
  // after the commit that hands it rows at the new geometry; clearing earlier
  // re-caches old sizes.
  const { textSizeKey } = workRowSizing;
  const hasHtmlRenders = presentedFeed.some((entry) => entry.type === "html-render");
  const previousRowGeometry = useRef({ textSizeKey, contentWidth, gapRowsKey });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears LegendList size caches after the commit that brings new row geometry
  useLayoutEffect(() => {
    const previous = previousRowGeometry.current;
    if (
      previous.textSizeKey === textSizeKey &&
      previous.contentWidth === contentWidth &&
      previous.gapRowsKey === gapRowsKey
    )
      return;
    previousRowGeometry.current = { textSizeKey, contentWidth, gapRowsKey };
    const list = listRef.current;
    // Rows re-wrap, so MVCP's hold on the first visible row's top would let a long message above
    // the reading line move the passage being read. Take the row under the line while the list
    // still has the old sizes, and put the same part of it back on the line once it re-measures.
    reflowAnchorRef.current = null;
    let reflowAnchor: ThreadFeedReflowAnchor | undefined;
    if (list && (previous.textSizeKey !== textSizeKey || previous.contentWidth !== contentWidth)) {
      const state = list.getState();
      const first =
        state.isFollowingEnd || state.isAtEnd || state.isAtStart
          ? undefined
          : list.anchorVisibleContent({ hold: false });
      const firstPosition = first && state.positionByKey(first.key);
      if (first && firstPosition !== undefined) {
        const readingLine = anchorTopInset + (state.scrollLength - anchorTopInset) / 2;
        reflowAnchor = resolveThreadFeedReflowAnchor(
          groupedFeed,
          state,
          firstPosition + first.offset + readingLine,
        );
      }
    }
    if (
      previous.textSizeKey !== textSizeKey ||
      previous.gapRowsKey !== gapRowsKey ||
      hasHtmlRenders
    ) {
      list?.clearCaches({ mode: "sizes" });
    }
    if (list && reflowAnchor) {
      list.anchorVisibleContent({ key: reflowAnchor.key });
      const state = list.getState();
      const position = state.positionByKey(reflowAnchor.key);
      if (position !== undefined) {
        const anchor = { ...reflowAnchor, rowTopOffset: state.scroll - position };
        reflowAnchorRef.current = anchor;
        // A row whose height did not change never reports; don't let a later change use this anchor.
        setTimeout(() => {
          if (reflowAnchorRef.current === anchor) reflowAnchorRef.current = null;
        }, REFLOW_ANCHOR_TTL_MS);
      }
    }
  }, [
    textSizeKey,
    contentWidth,
    hasHtmlRenders,
    gapRowsKey,
    listRef,
    previousRowGeometry,
    anchorTopInset,
    groupedFeed,
    reflowAnchorRef,
  ]);

  const recordAnswer = assistantActive && !settling ? record : undefined;
  const answerMarker = (entry: GroupedThreadFeedRow) => {
    if (
      !recordAnswer ||
      entry.type !== "message" ||
      feedReplyIsInProgress(entry.message, { unsettledRunId: unsettledTurnId, runlessWorkActive })
    )
      return null;
    const id = replies?.get(entry.message.id);
    return id ? <VisibleAnswer id={id} record={recordAnswer} /> : null;
  };
  const renderItem = (info: { item: GroupedThreadFeedRow; index: number }) => (
    <DisclosureRow
      key={info.item.id}
      itemKey={info.item.id}
      index={info.index}
      layout={disclosureLayout}
    >
      <MessageImageGalleryScope
        entry={info.item}
        environmentId={props.environmentId}
        threadId={props.threadId}
        workspaceRoot={props.workspaceRoot}
      >
        <ThreadMediaVisibility rowId={info.item.id} setRetainedRowId={setRetainedMediaRowId}>
          {answerMarker(info.item)}
          {gapControls(info.item.id)}
          {!inbox &&
          info.item.type === "message" &&
          info.item.message.projectedItem?.item.type === "user_message" &&
          info.item.message.projectedItem.item.freshContext ? (
            <ThreadContextDivider
              label={gt`New session`}
              icon="arrow.clockwise"
              iconColor={iconSubtleColor}
            />
          ) : null}
          {renderFeedEntry(info, {
            m,
            onWorkGroupResize: (key, height) => {
              if (gapSeamsByRow.has(key) || info.index === setupAnchorIndex) return;
              listRef.current?.setItemSize(key, { width: 0, height });
            },
            detailRef: props.detailRef,
            formatMessageTime,
            environmentId: props.environmentId,
            dispatchingMessageId: props.dispatchingMessageId,
            pendingFoldMessageId,
            setupFoldRowId,
            worktreeSetup: props.worktreeSetup,
            setupDetailsOpen,
            onOpenSetupDetails: openSetupDetails,
            onEditPendingMessage: props.onEditPendingMessage,
            onOpenAgents: props.onOpenAgents,
            onUseArtifactTemplate: props.onUseArtifactTemplate,
            canCiteInThread: props.canCiteInThread === true,
            onCiteAssistantText: props.onCiteAssistantText,
            canOperateThread,
            latestOpenChoiceMessageId,
            onSubmitAssistantChoice: canOperateThread ? submitAssistantChoice : undefined,
            activeExplain,
            onExplain: quietShell ? startExplain : undefined,
            onCloseExplain: closeExplain,
            onRetryExplain: retryExplain,
            onOpenExplainSideChat: openExplainSideChat,
            explainRuntimeMode: quietShell?.runtimeMode,
            explainModelSelection: quietShell?.modelSelection,
            threadId: props.threadId,
            measuredFolds,
            markdownFolds,
            liveWorkReaders,
            copiedRowId,
            expandedWorkRows,
            workRowSizing,
            workGroupScrollPositions,
            expandedWorkRowHeights,
            unsettledTurnId,
            runlessWorkActive,
            compactionLabelsByEntryId,
            locale,
            onCancelPendingWorkRowCopy: cancelPendingWorkRowCopy,
            onCopyWorkRow,
            onToggleWorkGroup,
            onToggleWorkRow,
            onToggleToolRow,
            onToggleUserMessage,
            onToggleTurnFold,
            onToggleQuestion,
            recordAnswer,
            unreadQuestion:
              info.item.type === "message" &&
              !!unread?.has(info.item.message.id) &&
              !seenNow.has(info.item.message.id),
            onOpenTopic: inbox ? openTopic : undefined,
            onPressPreview,
            onPlaybackStart: onInlinePlaybackStart,
            markdownLinkHandlers,
            renderMarkdownImage,
            renderViewedImage,
            renderReasoning,
            iconSubtleColor,
            replyActionColor,
            replyActionSize,
            screenColor,
            userBubbleColor,
            markdownStyles,
            reviewCommentColors,
            reviewCommentBubbleWidth,
            themeAppearance,
            duoColumns,
            userBubbleMaxWidth,
            markdownContentWidth,
            contentWidth,
            threadTitle: props.threadTitle,
            skills: props.skills,
            workspaceRoot: props.workspaceRoot,
            workflowOpening,
          })}
          {props.worktreeSetup && info.index === setupAnchorIndex ? (
            <WorktreeSetupCard
              key={props.threadId}
              {...props.worktreeSetup}
              chipCarried={setupFoldRowId !== null}
              detailsOpen={setupDetailsOpen}
              onOpenDetails={openSetupDetails}
            />
          ) : props.preparingWorktree && info.index === setupAnchorIndex ? (
            <WorktreePreparingHeader />
          ) : null}
        </ThreadMediaVisibility>
      </MessageImageGalleryScope>
    </DisclosureRow>
  );

  if (props.contentPresentation.kind === "unavailable" && props.queuedMessages.length === 0) {
    return (
      <View style={{ flex: 1, marginLeft: contentLeftInset, marginRight: contentRightInset }}>
        <ThreadFeedPlaceholder
          title={props.contentPresentation.title}
          detail={props.contentPresentation.detail}
          topInset={topContentInset}
          bottomInset={bottomContentInset}
          horizontalPadding={horizontalPadding}
        />
      </View>
    );
  }

  return (
    <PresentationSource identifier={fileShareSourceIdentifier} style={{ flex: 1 }}>
      <View ref={viewportRef} className="flex-1" onLayout={handleViewportLayout}>
        {/* In a split, rows only re-wrap in the render that hands the list its new width. A native
            column resize would re-wrap them first, and the list would place the taller or shorter
            rows at their old offsets until their measurements came back. */}
        <View
          className="flex-1"
          style={splitLayout && viewportWidth > 0 ? { width: viewportWidth } : undefined}
        >
          {perfProbe && !settling && props.feed.length > 0 ? (
            <PerfContentMark key={feedThreadKey} probe={perfProbe} thread={feedThreadKey} />
          ) : null}
          {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- ThreadFeedScrollView is passed through the iOS-only spread below; the prop rejects undefined. */}
          <KeyboardAwareLegendList
            ref={attachList}
            refScrollView={linkedScrollRef}
            dataKey={feedThreadKey}
            style={settling ? { flex: 1, opacity: 0 } : { flex: 1 }}
            // RN 0.81+ drops inset-area touches (facebook/react-native#54123), making blank post-send space unscrollable.
            applyWorkaroundForContentInsetHitTestBug
            {...(Platform.OS === "ios" ? { ScrollViewComponent: ThreadFeedScrollView } : {})}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustsScrollIndicatorInsets={usesNativeAutomaticInsets}
            scrollIndicatorInsets={{ top: anchorTopInset, bottom: 0 }}
            {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
            contentInsetEndAdjustment={props.contentInsetEndAdjustment}
            keyboardOffset={props.keyboardOffset}
            {...(usesNativeAutomaticInsets ? { contentInset: { top: anchorTopInset } } : {})}
            freeze={props.freeze}
            // A send with the keyboard open scrolls to the end once the keyboard has closed; following
            // the new row while it closes jumps the feed against the keyboard.
            maintainScrollAtEnd={
              jumpReady || props.sendingWithKeyboard ? false : THREAD_FEED_MAINTAIN_SCROLL_AT_END
            }
            maintainScrollAtEndThreshold={THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD}
            maintainVisibleContentPosition
            data={groupedFeed}
            extraData={listExtraData}
            renderItem={renderItem}
            viewabilityConfig={THREAD_MEDIA_VIEWABILITY_CONFIG}
            keyExtractor={(entry) => entry.id}
            getItemType={(entry) => {
              // Same container as the live fold that replaces it.
              if (entry.type === "pending-fold") return "run-fold";
              if (entry.type !== "message") return entry.type;
              if (isCompactionCommandFeedEntry(entry)) return "message:compaction";
              if (entry.message.role === "assistant" && !entry.terminalAssistant) {
                return "message:assistant-progress";
              }
              const { attribution } = resolveUserMessagePresentation(entry.message);
              return attribution === "automation" || attribution === "agent"
                ? `message:${attribution}`
                : `message:${entry.message.role}`;
            }}
            getFixedItemSize={getFixedItemSize}
            drawDistance={500}
            {...(retainedMediaRowId ? { alwaysRender: { keys: [retainedMediaRowId] } } : {})}
            keyboardShouldPersistTaps="always"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
            // Android scrolls a tapped selectable message into view when it takes focus, which reads
            // as a user scroll and drops end following before the keyboard closes.
            scrollsChildToFocus={false}
            keyboardLiftBehavior={props.sendingWithKeyboard ? "persistent" : "whenAtEnd"}
            // Seed the initial viewport before native onLayout.
            {...(viewportHeight > 0 && viewportWidth > 0
              ? { estimatedListSize: { height: viewportHeight, width: viewportWidth } }
              : {})}
            scrollToOverflowEnabled
            estimatedItemSize={240}
            alignItemsAtEnd={!inbox}
            initialScrollAtEnd
            onReady={() => {
              setLoadedListKey(feedThreadKey);
              clearLandingFallback();
              const landed = reportMetrics(true);
              // Never leave the feed hidden if end following stalls short of the end.
              if (!landed && landedListKey !== feedThreadKey) {
                landingFallback.current = setTimeout(() => {
                  landingFallback.current = null;
                  setLandedListKey(feedThreadKey);
                }, 1000);
              }
            }}
            onLayout={handleMetricsChange}
            onMetricsChange={({ headerSize }) => {
              if (Number.isFinite(headerSize)) {
                headerSizeRef.current = headerSize;
              }
            }}
            onItemSizeChanged={handleItemSizeChanged}
            onScroll={handleScroll}
            onScrollBeginDrag={(event) => {
              chrome.onScrollBeginDrag(event);
              isDraggingRef.current = true;
              keyboardDismissDragOriginRef.current =
                Platform.OS === "ios" && KeyboardController.isVisible()
                  ? event.nativeEvent.contentOffset.y
                  : null;
              reflowAnchorRef.current = null;
              markReadAloudUserScroll();
              reflowScrollPendingRef.current = false;
              if (reflowSettleFrameRef.current !== null) {
                cancelAnimationFrame(reflowSettleFrameRef.current);
                reflowSettleFrameRef.current = null;
              }
            }}
            onScrollEndDrag={(event) => {
              chrome.onScrollEndDrag(event);
              isDraggingRef.current = false;
              keyboardDismissDragOriginRef.current = null;
            }}
            scrollEventThrottle={16}
            ListHeaderComponent={
              <>
                {usesNativeAutomaticInsets ? null : <View style={{ height: topContentInset }} />}
                {setupAnchorIndex < 0 && props.worktreeSetup ? (
                  <WorktreeSetupCard
                    key={props.threadId}
                    {...props.worktreeSetup}
                    chipCarried={setupFoldRowId !== null}
                    detailsOpen={setupDetailsOpen}
                    onOpenDetails={openSetupDetails}
                  />
                ) : setupAnchorIndex < 0 && props.preparingWorktree ? (
                  <WorktreePreparingHeader />
                ) : null}
                {props.historyControls ? (
                  <ThreadFeedLoadEarlierControl {...props.historyControls} />
                ) : null}
              </>
            }
            ListFooterComponent={
              props.pendingHandoff ||
              props.mergeBackPending ||
              props.statusLines?.length ||
              gapSeamsByRow.has(null) ||
              props.footer ? (
                <>
                  {gapControls(null)}
                  {props.pendingHandoff ? (
                    <ThreadHandoffDivider
                      environmentId={props.environmentId}
                      endpoints={props.pendingHandoff}
                      iconColor={iconSubtleColor}
                      surfaceColor={screenColor}
                      label={gt`Context handoff pending`}
                    />
                  ) : null}
                  {props.mergeBackPending ? (
                    <ThreadContextDivider
                      icon={PullRequestGlyph.merged}
                      iconColor={iconSubtleColor}
                      label={gt`Context merged back. Your next message will include it.`}
                    />
                  ) : null}
                  {props.statusLines?.map((line) => (
                    <ThreadStatusLine key={line.key} line={line} iconColor={iconSubtleColor} />
                  ))}
                  {props.footer}
                </>
              ) : null
            }
            contentContainerStyle={{
              ...(props.fitShortFeedToViewport ? { minHeight: "100%" } : {}),
              paddingTop: FEED_PADDING_TOP,
              paddingLeft: contentHorizontalPadding + contentLeftInset,
              paddingRight: contentHorizontalPadding + contentRightInset,
            }}
          />
        </View>
        {openWorkId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Show less`}
            className="absolute size-[48px] items-center justify-center rounded-full border border-border bg-card shadow-md active:opacity-70"
            style={{ top: anchorTopInset + 6, right: contentRightInset + 8 }}
            onPress={() => onToggleTurnFold(openWorkId)}
          >
            <SymbolView name="chevron.up" size={18} tintColorClassName="accent-icon" />
          </Pressable>
        ) : null}
        {presentedFeed.length === 0 &&
        !props.worktreeSetup &&
        props.activeWorkStartedAt === null &&
        props.contentPresentation.kind === "ready" ? (
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { left: contentLeftInset, right: contentRightInset }]}
          >
            <ThreadFeedPlaceholder
              title={gt`No conversation yet`}
              detail={gt`Ask the agent to inspect the repo, run a command, or continue the active thread.`}
              topInset={topContentInset}
              bottomInset={bottomContentInset}
              horizontalPadding={horizontalPadding}
            />
          </View>
        ) : null}
        <VideoPreviewModal
          source={expandedVideo}
          onRequestClose={closeVideoPreview}
          onAttachFile={props.onAttachPreviewFile}
        />
        {setupDetailsOpen && props.worktreeSetup ? (
          <WorktreeSetupDetails
            {...props.worktreeSetup}
            onClose={() => setSetupDetailsThreadId(null)}
          />
        ) : null}
        <FilePreviewModal
          source={expandedFile}
          onRequestClose={closeFilePreview}
          onAttachFile={props.onAttachPreviewFile}
        />
        {toast && !toastExpired ? (
          <View
            pointerEvents="none"
            className="absolute z-[100]"
            style={{
              top: barInset + 8,
              left: contentLeftInset + 12,
              right: contentRightInset + 12,
            }}
          >
            <Toast message={toast.message} singleLine />
          </View>
        ) : null}
      </View>
    </PresentationSource>
  );
});

function ThreadFeedGapControl(props: { loading?: boolean; onLoad: () => Promise<unknown> }) {
  const gt = useGT();
  const loading = props.loading === true;
  return (
    <View className="mb-3 items-center px-2">
      <Button
        label={loading ? gt`Loading skipped activity…` : gt`Load skipped activity`}
        tone="secondary"
        accessibilityLabel={gt`Load skipped activity`}
        disabled={loading}
        onPress={() => {
          void props.onLoad();
        }}
        icon="ellipsis"
        loading={loading}
      />
    </View>
  );
}

function ThreadFeedLoadEarlierControl(props: ThreadFeedHistoryControls) {
  const gt = useGT();
  const theme = useUniwindTheme();
  const mutedColor = theme["--color-icon-subtle"];
  if (!props.hasMoreHistory && props.error === null) {
    return null;
  }
  return (
    <View className="mb-3 items-center gap-1.5 px-2">
      {props.hasMoreHistory ? (
        <View className="self-center">
          <Button
            label={props.loading ? gt`Loading earlier activity…` : gt`Load earlier activity`}
            tone="secondary"
            accessibilityLabel={gt`Load earlier activity`}
            disabled={props.loading}
            onPress={props.onLoadEarlier}
            icon="chevron.up"
            loading={props.loading}
          />
        </View>
      ) : null}
      {props.error !== null ? (
        <Text className="text-center text-xs" style={{ color: mutedColor }}>
          {props.error}
        </Text>
      ) : null}
    </View>
  );
}

function MessageImageGalleryScope(props: {
  entry: ThreadFeedRow;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  workspaceRoot: string | null | undefined;
  children: ReactNode;
}) {
  const { entry, environmentId, threadId, workspaceRoot } = props;
  const images =
    entry.type === "message"
      ? [
          ...messageImageGallery(entry.message, { environmentId, threadId, workspaceRoot }),
          ...composerImageGallery(entry.pendingMessage?.attachments ?? [], environmentId),
        ]
      : [];
  const message = entry.type === "message" && !entry.pendingMessage ? entry.message : null;
  const target = message
    ? {
        target: "message:" + message.id,
        label: message.role + ": " + resolveUserMessagePresentation(message).text.slice(0, 100),
      }
    : entry.type === "sent-message"
      ? { target: "sent:" + entry.itemId, label: entry.text.slice(0, 100) }
      : null;
  return (
    <LiveMessage value={target}>
      <FilePreviewGallery value={images}>{props.children}</FilePreviewGallery>
    </LiveMessage>
  );
}
