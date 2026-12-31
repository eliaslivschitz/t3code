export {
  recordingTranscripts,
  recordingEditorText,
  transcribeLocalRecording,
  RECORDING_TRANSCRIPT_LABEL,
  RECORDING_PLAYER,
  replayRecording,
  recordingReplayUrl,
} from "./recordingTranscripts.ts";
export {
  assistantActionLabel,
  assistantActivity,
  assistantHighlightsThread,
  assistantRequest,
  devAssistantThreadTitle,
  formatProjectAssistantMessage,
  projectDevAssistantCandidates,
  requestAssistant,
  resolveAssistantThread,
  resolveProjectDevAssistant,
  takeAssistantRequest,
  type AssistantIntent,
  type AssistantSourceThread,
  type ProjectAssistantContext,
  type ProjectDevAssistantResolution,
} from "./assistantCall.ts";
// desktop-only: only Android lets an app be the phone's assistant, so no other client has this window
export { assistantSessionStep } from "./assistantSession.ts";
export { createFloatingDictation, isFloatingDictation } from "./floatingDictation.ts";
export {
  createQuickDictation,
  QUICK_DICTATION_HOLD_MS,
  quickDictationDestinationText,
  quickDictationFailure,
  quickDictationRefusalText,
  quickDictationStatusText,
  quickDictationTime,
  type QuickDictation,
  type QuickDictationDelivery,
  type QuickDictationDestination,
  type QuickDictationIntent,
  type QuickDictationRefusal,
  type QuickDictationSnapshot,
} from "./quickDictation.ts";
export {
  createQuickDictationMagicController,
  type QuickDictationMagicOverride,
  type QuickDictationMagicState,
} from "./quickDictationMagic.ts";
export {
  VoiceInputController,
  resolveVoiceInputState,
  MICROPHONE_PERMISSION_ERROR,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputControllerDependencies,
  type VoiceInputErrorCode,
  type VoiceInputFailure,
  type VoiceInputPhase,
  type VoiceInputState,
  type VoiceRecorder,
  type VoiceRecordingHandler,
  type VoiceRecorderStatus,
} from "./controller.ts";
export {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getGeminiLiveVoices,
  getCloudSpeechKeys,
  mintGeminiLiveToken,
  askLiveThread,
  searchLiveActions,
  runLiveAction,
  liveCallRequests,
  getCloudSpeechModels,
  requireCloudSpeechKey,
  setCloudSpeechKey,
  startOpenRouterSignIn,
  finishOpenRouterSignIn,
  getOpenRouterSignInStatus,
  transcribeCloudPcm,
  getEnvironmentHexStatus,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  getSpeechModelDownloadOutcome,
  installEnvironmentSpeechModel,
  linkEnvironmentSpeechModels,
  correctEnvironmentDraft,
  postProcessEnvironmentTranscript,
  rewriteEnvironmentTranscript,
  removeEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
  prewarmEnvironmentSpeech,
  unloadEnvironmentSpeechModel,
  transcribeEnvironmentPcm,
  updateEnvironmentSpeechAcceleration,
  updateEnvironmentSpeechModelUnloadTimeout,
} from "./environment.ts";
export {
  acceptDraftEdits,
  replacementForRange,
  singleOwnedRange,
  type AcceptedEdit,
} from "./draftCorrection.ts";
export {
  diffFromDraftEdits,
  wrapBidiIsolate,
  type DraftCorrectionDiff,
  type DraftCorrectionEdit,
  type DraftDiffSegment,
  type DraftDiffSegmentKind,
} from "./draftCorrectionDiff.ts";
export { entersAtOnce, hasDrawnSteps } from "./drawnSteps.ts";
export {
  openStepsPageStream,
  type FromStepsPage,
  type LiveDraftUpdate,
  type StepsPageProblem,
  type StepsPageRewrite,
  type StepsPageStream,
  type ToStepsPage,
} from "./stepsPage.ts";
export { openRecoveringStream, type RecoveringStream } from "./recoveringStream.ts";
export { SpokenPictures } from "./spokenPictures.ts";
export { createKeptRecordings, type KeptRecording, type KeptRecordings } from "./keptRecordings.ts";
// desktop-only: a phone's microphone records PCM16 already
export { float32ToPcm16Bytes } from "./hexStream.ts";
export { openHexLiveStream, type HexLiveFinishResult, type HexLiveUpdate } from "./hexStream.ts";
export {
  buildGeminiLiveContext,
  type LiveCallEvent,
  type LiveCallOptions,
  GEMINI_LIVE_VIDEO_FRAME_INTERVAL_MS,
  createGeminiLiveProtocolSession,
  liveCaptureRate,
  type GeminiLiveAudioFrame,
  encodePcm16Base64,
  type GeminiLiveInboundEvent,
  type GeminiLiveProtocolSession,
  type GeminiLiveProtocolSessionOptions,
  type GeminiLiveSocketConstructor,
} from "./geminiLive.ts";
export type { GeminiLiveSocketLike, LiveCallToken } from "./liveConnection.ts";
export { buildOpenAIRealtimeSetup } from "./openaiRealtime.ts";
export {
  isLiveKeyFailure,
  liveCallFailure,
  liveCallFailureText,
  type LiveCallFailure,
} from "./liveCallFailure.ts";
export { createLiveLevels, type LiveLevels } from "./liveLevels.ts";
export { createLiveTimers, layerLiveClock } from "./liveTimers.ts";
export { liveLanguageCode } from "./liveSpeechLanguage.ts";
export * from "./liveCallKeys.ts";
export {
  restoreThreadPageSpeech,
  splitThreadPageSpeech,
  type HeardWord,
} from "./threadPageSpeech.ts";
// desktop-only: the mobile recorder shows no live text to time words by, so it splits by elapsed time
export { trackHeardWords } from "./threadPageSpeech.ts";
export {
  activeAudioChoice,
  AudioChoice,
  AudioDestination,
  AudioGrant,
  pendingAudioGrant,
  VOICE_AUDIO_GRANT_STORAGE_KEY,
  voiceAudioGrantSavedKey,
} from "./destination.ts";
export { openSpeechStream } from "./stream.ts";
export {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type PreparedVoiceTranscription,
  type VoiceStreamingSession,
  type VoiceTranscriber,
  type VoiceTranscriptionErrorCode,
  type VoiceTranscriptionOptions,
} from "./transcription.ts";
export * from "./geminiLiveHistory.ts";

export {
  liveMessageAuthor,
  visibleLiveMessage,
  type LiveThreadReader,
} from "./geminiLiveVisibleThread.ts";

export { liveThreadItemActions, setThreadFolds, shownThreadItems } from "./liveThreadItems.ts";
export { createLiveScreenActions, type LiveScreenAction } from "./liveScreenActions.ts";
export { createLiveItemControls, type LiveItemControl } from "./liveItemControls.ts";
export { liveRunReceipt } from "./liveRunResult.ts";
export { liveThreadFeed, type LiveThreadFeed, type LiveThreadState } from "./liveThreadFeed.ts";
export {
  liveQueueControl,
  matchLiveThread,
  searchLiveThreads,
  liveQueueEntries,
  liveQueueListing,
  type LiveQueueListing,
  type LiveQueueControl,
  type LiveQueueEntry,
  type LiveThreadSearchResult,
  type LiveUiActionInfo,
  type LiveUiControl,
} from "./liveControl.ts";
export {
  createLiveCaptionsStore,
  liveCaptionPlaceholder,
  liveCaptionStatus,
  liveCaptionStatusText,
  type LiveCaptionStatus,
  type LiveCaptions,
  type LiveCaptionsStore,
} from "./liveCaptions.ts";

export {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  getSpeechSynthesisModels,
  getSpeechSynthesisTimings,
  isSpeechModelBusyError,
  speechModelDownloadErrorDetail,
  speakSpeechMath,
  linkSpeechSynthesisModels,
  prepareSpeechSynthesis,
  removeSpeechSynthesisModel,
  startSpeechSynthesis,
} from "./environment.ts";
export {
  assistantCallOptions,
  assistantInput,
  createAssistantPipelines,
} from "./assistantPipeline.ts";
export type { StepsPageStreamInput } from "./stepsPage.ts";
export type {
  DictationPerf,
  ModelPerf,
  PerfPlace,
  PerfPower,
  PerfWords,
  WordScores,
} from "./dictationPerf.ts";
