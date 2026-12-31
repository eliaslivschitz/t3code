import { useAtomValue } from "@effect/atom-react";
import {
  acceptDraftEdits,
  cancelEnvironmentSpeechModelDownload,
  correctEnvironmentDraft,
  downloadEnvironmentSpeechModel,
  entersAtOnce,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  transcribeEnvironmentPcm,
  getSpeechModelDownloadOutcome,
  replacementForRange,
  prewarmEnvironmentSpeech,
  selectEnvironmentSpeechModel,
  speechModelDownloadErrorDetail,
  VoiceTranscriptionError,
  voiceInputBlocksSubmission,
  type DraftCorrectionEdit,
} from "@t3tools/client-runtime/voice-input";
import type {
  EnvironmentPresentation as BaseEnvironmentPresentation,
  PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type EnvironmentSpeechModel,
  type EnvironmentSpeechStatus,
  type SpeechBenchmarkTier,
} from "@t3tools/contracts/speech";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { chooseSetupSpeechModel, encodeSpeechWav } from "@t3tools/shared/speech";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import {
  type AttachmentAddition,
  beginAttachmentAddition,
  endAttachmentAddition,
} from "@t3tools/client-runtime/state/attachments";
import { useMessages, msg } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { getComposerDraftGeneration } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { toastManager } from "../components/ui/toast";

import {
  getClientSettings,
  readEnvironmentSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../hooks/useSettings";
import { useIsClientHostEnvironment } from "../state/clientHostEnvironment";
import { usePrimaryEnvironmentId } from "../state/environments";
import { environmentPresentations } from "../state/presentation";
import {
  readPreparedConnection,
  useEnvironmentScope,
  usePreparedConnection,
} from "../state/session";
import { webTranscripts } from "./recordingTranscripts";
import { readCorrectionTerms } from "./correctionTerms";
import { preferredSpeechLanguages } from "./preferredSpeechLanguages";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import {
  bindAudioGrant,
  chooseAudioDestination,
  readDraftCorrectionGrant,
  useAudioChoice,
  useRawAudioChoice,
} from "./voiceConsent";
import {
  clearUnrecoveredHexDictation,
  hexLiveActive,
  readUnrecoveredHexDictation,
  useHexLiveSessionLevel,
  useHexLiveSessionSnapshot,
  useRetainedHexLiveSession,
  type HexLiveEditorBridge,
  type HexLiveTarget,
} from "./hexLiveSession";
import {
  adoptHexDictation,
  leaveHexDictation,
  leaveHexEditor,
  startHexDictation,
  useRunningHexDictation,
} from "./runningHexDictation";
import type { VoiceCorrectionState } from "./hexLiveSession";
import {
  activeVoiceInputTarget,
  IDLE_VOICE_STATE,
  presentVoiceOwner,
  useRetainedVoiceInputSession,
  useVoiceInputSessionActivity,
  useVoiceInputSessionSnapshot,
  type VoiceInputSessionActivity,
  type VoiceInputTarget,
} from "./voiceInputSession";

const NULL_PRESENTATION_ATOM = Atom.make<BaseEnvironmentPresentation | null>(null);

const INITIAL_SETUP = {
  open: false,
  step: 0,
  model: null as EnvironmentSpeechModel | null,
  language: null as string | null,
  downloading: false,
  /** The download runs without the dialog and reports its progress beside the mic. */
  inline: false,
  catalogFailed: false,
  error: null as string | null,
};

// Every mounted editor shares one status probe per destination; starting a recording refreshes it.
const statusProbes = new WeakMap<PreparedConnection, Promise<EnvironmentSpeechStatus>>();
export function probeSpeechStatus(prepared: PreparedConnection, refresh = false) {
  const cached = refresh ? undefined : statusProbes.get(prepared);
  if (cached) return cached;
  const probe = runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared));
  statusProbes.set(prepared, probe);
  probe.catch(() => {
    if (statusProbes.get(prepared) === probe) statusProbes.delete(prepared);
  });
  return probe;
}

// A mic press that granted the local destination is dropped if recording cannot start this soon.
const GRANT_RESUME_WINDOW_MS = 5_000;

type DraftInput = {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
};

export type VoiceInputPersistentDraft = {
  readonly readStoredText: () => string | null;
  readonly commitStoredText: (text: string) => void;
  readonly appendStoredTail?: (tail: string, expectedTentative?: string) => boolean;
  readonly open: () => void;
};

type HookInput = {
  /** Model support gates starting a recording. The same draft can still finish it after a switch. */
  readonly acceptsAudio?: boolean;
  readonly attachAudio?:
    | ((wav: Uint8Array<ArrayBuffer>, addition: AttachmentAddition) => Promise<File | void>)
    | undefined;
  /** The draft's own environment. Optional transcript cleanup runs there, never on the audio destination. */
  readonly environmentId: EnvironmentId;
  /** The draft's project: its vocabulary on that environment and its name become recognition hints. */
  readonly projectId?: ProjectId | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly ownerKey: string;
  readonly disabled?: boolean | undefined;
  /** Something else records now, so a running dictation has to end. */
  readonly microphoneTaken?: boolean | undefined;
  /**
   * Until a destination is chosen, voice input is offered and its first gesture opens Voice
   * settings. False hides it instead, for editors whose draft would not survive the navigation.
   */
  readonly offerSetup?: boolean | undefined;
  /** The editor shows a first-use model download beside its mic, so setup skips the dialog. */
  readonly inlineSetup?: boolean | undefined;
  /** False for editors that do not show live text, sparing them its updates and the stream's partial text. */
  readonly readsActivity?: boolean | undefined;
  readonly allowDraftEdits?: boolean;
  /** True for editors that draw the microphone level from this hook; each level re-renders them. */
  readonly readsLevel?: boolean | undefined;
  /** False keeps the transcript off the cleanup provider even when cleanup is on; the model test uses it. */
  readonly cleanup?: boolean | undefined;
  readonly waitForDraft?: VoiceInputTarget["waitForDraft"];
  readonly waitForSubmission?: VoiceInputTarget["waitForSubmission"];
  readonly readDraft: () => DraftInput;
  readonly commitDraft: (
    text: string,
    selection: { readonly start: number; readonly end: number },
  ) => void;
  /** Names the draft in the indicator shown while a recording's editor is off screen. */
  readonly label?: string | null | undefined;
  /** False while the editor stays mounted out of sight, so the indicator still shows. */
  readonly presented?: boolean | undefined;
  /**
   * A draft that is stored outside its editor keeps recording when the editor shows another
   * owner or unmounts; the transcript lands in the stored draft instead.
   */
  readonly persistentDraft?: VoiceInputPersistentDraft | undefined;
  /**
   * Provided by the thread/draft Tiptap composer so Hex Live streams directly into the editor
   * without freezing typing or overwriting manual edits. Omitted for question answers and other fields.
   */
  readonly liveEditor?: (() => HexLiveEditorBridge | null) | undefined;
};

/**
 * Dictation audio leaves this device only for the environment the person chose, and the
 * recording is abandoned the moment that choice changes or its connection drops.
 */
export function useVoiceTranscriptionDestination() {
  const hydrated = useClientSettingsHydrated();
  const choice = useAudioChoice();
  const grant = choice === "off" ? null : choice;
  const environmentId = hydrated && grant ? grant.destination.environmentId : null;
  const environmentPresentationAtom =
    environmentId === null
      ? NULL_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(environmentId);
  const environmentLabel = useAtomValue(
    environmentPresentationAtom,
    (presentation) => presentation?.entry.target.label ?? null,
  );
  const clientHost = useIsClientHostEnvironment(environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryIsClientHost = useIsClientHostEnvironment(primaryEnvironmentId);
  const primaryTranscribes = useAtomValue(
    primaryEnvironmentId === null
      ? NULL_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(primaryEnvironmentId),
    (presentation) =>
      presentation?.serverConfig?.environment.capabilities.voiceTranscription === true,
  );
  const connection = Option.getOrNull(usePreparedConnection(environmentId));
  const canDictate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const supported = useAtomValue(environmentPresentationAtom, (presentation) => {
    const capabilities = presentation?.serverConfig?.environment.capabilities;
    return capabilities?.voiceTranscription === true || capabilities?.hexVoice === true;
  });
  const hexVoiceSupported = useAtomValue(
    environmentPresentationAtom,
    (presentation) => presentation?.serverConfig?.environment.capabilities.hexVoice === true,
  );
  return {
    ...(hydrated && choice === null ? { offerFirstRunSetup: true } : {}),
    ...(hydrated && choice === null && primaryIsClientHost && primaryTranscribes
      ? { localDefaultEnvironmentId: primaryEnvironmentId }
      : {}),
    // The chosen environment runs on this machine.
    ...(clientHost ? { clientHost: true } : {}),
    environmentId,
    ...(hexVoiceSupported ? { hexVoiceSupported: true as const } : {}),
    grantId: grant?.id ?? null,
    label: environmentLabel,
    prepared: supported && canDictate ? connection : null,
  };
}

export interface DictationCorrectionPreview {
  readonly id: string;
  readonly ownerKey: string;
  readonly before: string;
  readonly after: string | null;
  readonly edits: readonly DraftCorrectionEdit[];
  readonly state: VoiceCorrectionState;
  readonly canUndo?: boolean;
}

const selectPreview = (activity: VoiceInputSessionActivity) => activity.preview;
const selectLevel = (activity: VoiceInputSessionActivity) => activity.level;

export function useEnvironmentSpeechInput(input: HookInput) {
  const m = useStableCallback(useMessages());
  const navigate = useNavigate();
  const [rawAudioChoice, setRawAudioChoice] = useRawAudioChoice();
  const destination = useVoiceTranscriptionDestination();
  const prepared = destination.prepared;
  const grantId = destination.grantId;
  const draftSupportsCleanup = useAtomValue(
    environmentPresentations.presentationAtom(input.environmentId),
    (presentation) => {
      const capabilities = presentation?.serverConfig?.environment.capabilities;
      return Boolean(capabilities?.voiceTranscription || capabilities?.cloudVoiceTranscription);
    },
  );
  const originatingConnection = Option.getOrNull(usePreparedConnection(input.environmentId));
  const canCleanUp = useEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope);
  const cleanupPrepared = canCleanUp && draftSupportsCleanup ? originatingConnection : null;
  const hexSettings = useEnvironmentSettings(
    destination.environmentId ??
      input.environmentId ??
      EnvironmentId.make(PRIMARY_LOCAL_ENVIRONMENT_ID),
    (settings) => ({
      speechEngine: settings.speechEngine,
      hexLive: settings.hexLive,
      atOnce: entersAtOnce(settings.speechSteps),
    }),
  );
  const canWriteHexSettings = useEnvironmentScope(
    destination.environmentId,
    AuthSettingsWriteScope,
  );
  const hexEngineActive =
    prepared !== null &&
    destination.hexVoiceSupported === true &&
    hexSettings.speechEngine === "hex";
  const runningHex = useRunningHexDictation();
  const runningHexState = useHexLiveSessionSnapshot(runningHex?.session ?? null).state;
  // What another draft's live dictation left behind is no business of this editor.
  const hexElsewhere =
    runningHex !== null &&
    runningHex.target.ownerKey !== input.ownerKey &&
    voiceInputBlocksSubmission(runningHexState);
  const shownHex =
    runningHex && (hexElsewhere || runningHex.target.ownerKey === input.ownerKey)
      ? runningHex
      : null;
  const hexLiveMode =
    input.liveEditor !== undefined &&
    (shownHex !== null || (hexEngineActive && hexSettings.hexLive));
  const [status, setStatus] = useState<{
    readonly prepared: PreparedConnection;
    readonly value: EnvironmentSpeechStatus | null;
  } | null>(null);
  const [setup, setSetup] = useState(INITIAL_SETUP);
  const [correctionPreview, setCorrectionPreview] = useState<DictationCorrectionPreview | null>(
    null,
  );
  const [previousDestination, setPreviousDestination] = useState({ prepared, grantId });
  const [previousOwner, setPreviousOwner] = useState({
    key: input.ownerKey,
    disabled: input.disabled,
  });
  if (previousDestination.prepared !== prepared || previousDestination.grantId !== grantId) {
    setPreviousDestination({ prepared, grantId });
    setSetup(INITIAL_SETUP);
  }
  if (previousOwner.key !== input.ownerKey || previousOwner.disabled !== input.disabled) {
    setPreviousOwner({ key: input.ownerKey, disabled: input.disabled });
    setSetup(INITIAL_SETUP);
    if (correctionPreview && correctionPreview.ownerKey !== input.ownerKey) {
      setCorrectionPreview(null);
    }
  }

  const { session, destinationSession } = useRetainedVoiceInputSession({
    prepared,
    grantId,
  });
  const destinationHexSession = useRetainedHexLiveSession({
    enabled: hexLiveMode,
    prepared,
    grantId,
  });
  const hexSession = shownHex?.session ?? destinationHexSession;
  const snapshot = useVoiceInputSessionSnapshot(session);
  const hexSnapshot = useHexLiveSessionSnapshot(hexSession);
  const owns = snapshot.target?.ownerKey === input.ownerKey;
  const hexOwns = hexSnapshot.ownerKey === input.ownerKey;
  const preview = useVoiceInputSessionActivity(
    input.readsActivity === false ? null : session,
    input.ownerKey,
    selectPreview,
  );
  const level = useVoiceInputSessionActivity(
    input.readsLevel ? session : null,
    input.ownerKey,
    selectLevel,
  );
  const hexLevel = useHexLiveSessionLevel(hexSession, input.ownerKey);
  const state = hexLiveMode
    ? hexOwns
      ? hexSnapshot.state
      : IDLE_VOICE_STATE
    : owns
      ? snapshot.state
      : IDLE_VOICE_STATE;
  const retryingDictation =
    state.phase === "error" &&
    state.errorCode === "transcription-failed" &&
    !snapshot.target?.attachRecording;
  // Hex live writes into the editor as it hears; attaching a raw recording is for the other engines.
  const rawAudio = hexLiveMode
    ? false
    : voiceInputBlocksSubmission(state)
      ? Boolean(snapshot.target?.attachRecording)
      : !retryingDictation && rawAudioChoice === true && input.acceptsAudio === true;
  // One microphone: another draft's recording leaves this editor without voice input until it ends.
  const busyElsewhere = hexElsewhere || (!owns && voiceInputBlocksSubmission(snapshot.state));

  const [unrecoveredOwner, setUnrecoveredOwner] = useState(input.ownerKey);
  // A dictation that still listens writes its own words into the draft when it ends.
  const readUnrecovered = () =>
    hexLiveMode && !(hexOwns && voiceInputBlocksSubmission(hexSnapshot.state))
      ? readUnrecoveredHexDictation(input.ownerKey)
      : null;
  const [hexUnrecoveredText, setHexUnrecoveredText] = useState(readUnrecovered);
  if (unrecoveredOwner !== input.ownerKey) {
    setUnrecoveredOwner(input.ownerKey);
    setHexUnrecoveredText(readUnrecovered());
  }

  const closedForNow = input.disabled === true && input.persistentDraft !== undefined;
  const startRequestRef = useRef(0);
  const correctionSeqRef = useRef(0);
  const activeCorrectionIdRef = useRef<string | null>(null);
  const dismissedCorrectionIdRef = useRef<string | null>(null);
  const grantedPressRef = useRef<{ readonly owner: string; readonly settle: () => void } | null>(
    null,
  );
  // Ends a granted press that will not start, so whoever awaits `start()` stops waiting.
  const dropGrantedPress = (owner?: string) => {
    const press = grantedPressRef.current;
    if (!press || (owner !== undefined && press.owner !== owner)) return;
    grantedPressRef.current = null;
    press.settle();
  };
  const latestSetupRef = useRef(setup);
  const latest = {
    input,
    cleanupPrepared,
    session,
    destinationSession,
    rawAudio,
    hexSession,
    destinationHexSession,
    hexLiveMode,
  };
  const latestRef = useRef(latest);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed props before an async completion can read them through the session
  useLayoutEffect(() => {
    // Let a download or an already open setup dialog finish loading in the background.
    if (rawAudio && !latestRef.current.rawAudio && !setup.downloading && !setup.open)
      startRequestRef.current += 1;
    latestRef.current = latest;
    latestSetupRef.current = setup;
  });
  const mountedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidate setup requests when their transcription destination changes or the editor unmounts
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startRequestRef.current += 1;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new destination runs the cleanup, which drops setup requests for the old one
  }, [destinationSession, destinationHexSession]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads where the open phrase is before the editor swaps its draft or unmounts
  useLayoutEffect(() => () => leaveHexEditor(input.ownerKey), [input.ownerKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a live dictation goes on without the editor that unmounts
  useEffect(() => () => leaveHexDictation(latestRef.current.input.ownerKey), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release a recording that cannot outlive its editor, even when it belongs to a previous destination
  useEffect(() => () => session?.ownerChanged(latestRef.current.input.ownerKey), [session]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the global indicator this draft is on screen
  useEffect(
    // A composer that is closed for now may hide its controls, so the indicator offers Stop.
    () =>
      input.presented === false || closedForNow ? undefined : presentVoiceOwner(input.ownerKey),
    [input.ownerKey, input.presented, closedForNow],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes the chosen environment's speech status once its connection is available
  useEffect(() => {
    if (rawAudio || !prepared) return;
    let disposed = false;
    void probeSpeechStatus(prepared)
      .then((value) => {
        if (!disposed) setStatus({ prepared, value });
      })
      .catch(() => {
        if (!disposed) setStatus({ prepared, value: null });
      });
    return () => {
      disposed = true;
    };
  }, [prepared, rawAudio]);
  const currentStatus = status?.prepared === prepared ? status.value : null;
  const setupModelId = setup.model?.id;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls download progress while setup owns an active model download
  useEffect(() => {
    if (!(setup.open || setup.inline) || !setup.downloading || !prepared || !setupModelId) return;
    let disposed = false;
    let refreshing = false;
    const timer = window.setInterval(() => {
      if (refreshing) return;
      refreshing = true;
      void runEnvironmentSpeech(getEnvironmentSpeechModels(prepared))
        .then((result) => {
          if (disposed) return;
          const model = result.models.find((candidate) => candidate.id === setupModelId) ?? null;
          if (model)
            setSetup((current) => ({
              ...current,
              model: { ...model, recommended: current.model?.recommended ?? false },
            }));
        })
        .catch(() => undefined)
        .finally(() => {
          refreshing = false;
        });
    }, 1_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [prepared, setup.downloading, setup.inline, setup.open, setupModelId]);

  const previousOwnerRef = useRef(input.ownerKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- abandons a recording that cannot outlive its editor when the draft's owner changes
  useEffect(() => {
    const previous = previousOwnerRef.current;
    if (previous === input.ownerKey && !input.disabled) return;
    previousOwnerRef.current = input.ownerKey;
    startRequestRef.current += 1;
    if (previous !== input.ownerKey) {
      activeCorrectionIdRef.current = null;
      session?.ownerChanged(previous);
      leaveHexDictation(previous);
      return;
    }
    // An approval or a lost connection closes this editor. A stored draft still gets the words.
    const stored = latestRef.current.input.persistentDraft !== undefined;
    const microphoneTaken = input.microphoneTaken === true;
    if (session?.ownerKey === input.ownerKey) {
      if (!stored || !voiceInputBlocksSubmission(session.state)) session.cancel();
      else if (microphoneTaken && session.state.phase === "recording") void session.stop();
    } else if (hexSession?.activeOwnerKey === input.ownerKey) {
      if (!stored) hexSession.cancel();
      else {
        hexSession.leaveEditor(true);
        if (microphoneTaken) void hexSession.stop();
      }
    }
  }, [input.ownerKey, input.disabled, input.microphoneTaken, session, hexSession]);

  const createHexTarget = useStableCallback((): HexLiveTarget => {
    const owner = latestRef.current.input.ownerKey;
    const { hexSession: shown, destinationHexSession: next } = latestRef.current;
    const correctionSession = shown?.activeOwnerKey === owner ? shown : next;
    const persistent = latestRef.current.input.persistentDraft ?? null;
    const isEditorLive = () =>
      mountedRef.current &&
      latestRef.current.input.ownerKey === owner &&
      !(latestRef.current.input.disabled && persistent);
    return {
      ownerKey: owner,
      entersAtOnce: hexSettings.atOnce,
      readConnection: readPreparedConnection,
      isEditorLive,
      getEditorBridge: () =>
        isEditorLive() ? (latestRef.current.input.liveEditor?.() ?? null) : null,
      readDraftText: () =>
        isEditorLive()
          ? latestRef.current.input.readDraft().text
          : (persistent?.readStoredText() ?? null),
      onCorrectionState: (state) => {
        if (correctionSession?.activeOwnerKey === owner)
          correctionSession.setCorrectionState(state);
        if (state === "skipped") {
          setCorrectionPreview((previous) => {
            if (!previous || previous.ownerKey !== owner || previous.state !== "correcting") {
              return previous;
            }
            if (activeCorrectionIdRef.current === previous.id) {
              activeCorrectionIdRef.current = null;
            }
            return null;
          });
          return;
        }
        setCorrectionPreview((previous) => {
          if (
            !previous ||
            previous.ownerKey !== owner ||
            previous.id !== activeCorrectionIdRef.current
          ) {
            return previous;
          }
          return { ...previous, state };
        });
      },
      correctCommittedSpan: async ({ span, draft, generation, apply }) => {
        const prepared = latestRef.current.cleanupPrepared;
        if (!prepared || readDraftCorrectionGrant() === null || span.trim().length === 0)
          return "skipped" as const;
        if (isEditorLive() && latestRef.current.input.readDraft().text !== draft)
          return "cancelled" as const;
        const at = draft.indexOf(span);
        const unique = at >= 0 && draft.indexOf(span, at + span.length) === -1;
        const before = unique ? draft.slice(Math.max(0, at - 600), at) : "";
        const after = unique ? draft.slice(at + span.length, at + span.length + 600) : "";
        const id = `correction-${++correctionSeqRef.current}`;
        activeCorrectionIdRef.current = id;
        dismissedCorrectionIdRef.current = null;
        setCorrectionPreview({
          id,
          ownerKey: owner,
          before: span,
          after: null,
          edits: [],
          state: "correcting",
        });
        const terms = readCorrectionTerms();
        try {
          const result = await runEnvironmentSpeech(
            correctEnvironmentDraft(
              prepared,
              { span: span.slice(0, 4_000), before, after, terms },
              () =>
                readDraftCorrectionGrant() !== null &&
                getComposerDraftGeneration(owner) === generation,
            ),
          );
          if (activeCorrectionIdRef.current !== id) return "cancelled" as const;
          if (
            getComposerDraftGeneration(owner) !== generation ||
            !isEditorLive() ||
            latestRef.current.input.readDraft().text !== draft
          ) {
            activeCorrectionIdRef.current = null;
            setCorrectionPreview((previous) => (previous?.id === id ? null : previous));
            return "cancelled" as const;
          }
          const range = { start: 0, end: span.length };
          const accepted = acceptDraftEdits({ text: span, range, edits: result.edits, terms });
          const replacement = replacementForRange(span, range, accepted);
          if (!replacement) {
            activeCorrectionIdRef.current = null;
            setCorrectionPreview((previous) => (previous?.id === id ? null : previous));
            return "skipped";
          }
          const applied = apply(replacement, id, () => {
            setCorrectionPreview((previous) =>
              previous?.id === id ? { ...previous, canUndo: false } : previous,
            );
          });
          if (activeCorrectionIdRef.current !== id) return applied ? "applied" : "cancelled";
          if (applied) {
            if (dismissedCorrectionIdRef.current !== id) {
              setCorrectionPreview({
                id,
                ownerKey: owner,
                before: span,
                after: replacement,
                edits: accepted,
                state: "applied",
                canUndo: true,
              });
            }
          } else {
            activeCorrectionIdRef.current = null;
            setCorrectionPreview((previous) => (previous?.id === id ? null : previous));
          }
          return applied ? "applied" : "cancelled";
        } catch {
          if (activeCorrectionIdRef.current === id && dismissedCorrectionIdRef.current !== id) {
            setCorrectionPreview((previous) =>
              previous?.id === id ? { ...previous, state: "failed" } : previous,
            );
          }
          return "failed" as const;
        }
      },
      cutStoredPhrase: ({ text, from, to }) => {
        if (persistent?.readStoredText() === text)
          persistent.commitStoredText(text.slice(0, from) + text.slice(to));
      },
      appendStoredTail: (tail: string, expectedTentative?: string) => {
        if (persistent?.appendStoredTail)
          return persistent.appendStoredTail(tail, expectedTentative);
        if (!persistent) return false;
        const current = persistent.readStoredText();
        if (current === null) return false;
        const trimmedTentative = expectedTentative?.trim() ?? "";
        if (trimmedTentative) {
          const idx = current.lastIndexOf(trimmedTentative);
          if (idx >= 0) {
            const before = current.slice(0, idx);
            const after = current.slice(idx + trimmedTentative.length);
            persistent.commitStoredText(
              tail ? `${before}${tail}${after}` : `${before.replace(/\s+$/, "")}${after}`,
            );
            return true;
          }
        }
        if (!tail) return true;
        const sep = current && !/\s$/.test(current) && !/^\s/.test(tail) ? " " : "";
        persistent.commitStoredText(`${current}${sep}${tail}`);
        return true;
      },
    };
  });

  const submitAfterDictation = useStableCallback((submit: (text: string) => void) => {
    if (latestRef.current.input.disabled || state.phase === "preparing") return;
    if (latestRef.current.hexLiveMode) {
      const currentHex = latestRef.current.hexSession;
      if (!currentHex || !voiceInputBlocksSubmission(state)) {
        submit(latestRef.current.input.readDraft().text);
        return;
      }
      currentHex.queueSubmission(latestRef.current.input.ownerKey, submit);
      return;
    }
    if (!session || !voiceInputBlocksSubmission(state)) {
      submit(latestRef.current.input.readDraft().text);
      return;
    }
    session.queueSubmission(latestRef.current.input.ownerKey, submit);
  });

  const createTarget = useStableCallback((): VoiceInputTarget => {
    const owner = latestRef.current.input.ownerKey;
    const readContext = () => {
      const current = latestRef.current;
      return {
        environmentId: current.input.environmentId,
        projectName: current.input.projectName ?? null,
        projectWords: resolveProjectSettings(
          readEnvironmentSettings(current.input.environmentId),
          current.input.projectId ?? null,
        ).settings.speechProjectCustomWords,
        clientSettings: getClientSettings(),
        cleanup: current.input.cleanup !== false,
        cleanupPrepared: current.cleanupPrepared,
        partialText: current.input.readsActivity !== false,
      };
    };
    // Once this editor shows another draft, its environment and cleanup must not see this one.
    const startContext = readContext();
    const persistent = latestRef.current.input.persistentDraft ?? null;
    // While this editor shows the owner, the live editor is the draft; otherwise the stored one.
    const live = () => mountedRef.current && latestRef.current.input.ownerKey === owner;
    return {
      ownerKey: owner,
      attachRecording: rawAudio
        ? (uri, { signal }) => {
            // The recording has ended: what joins the draft while it is read goes behind it.
            const addition = beginAttachmentAddition();
            const attach = async () => {
              const response = await fetch(uri, { signal });
              const samples = new Float32Array(await response.arrayBuffer());
              signal.throwIfAborted();
              const current = latestRef.current.input;
              if (!live() || current.disabled || !current.attachAudio) {
                throw new VoiceTranscriptionError({
                  code: "unavailable",
                  ...translatableMessage(msg("This draft is no longer available.")),
                });
              }
              const file = await current.attachAudio(encodeSpeechWav(samples), addition);
              if (!file || !grantId || !destination.clientHost) return;
              const consent = bindAudioGrant(grantId);
              const pcm = new Uint8Array(samples.buffer);
              void webTranscripts.capture(
                current.environmentId,
                { name: file.name, sizeBytes: file.size },
                async (captionSignal) => {
                  if (!consent()) return "";
                  const speechLanguage = startContext.clientSettings.speechLanguage;
                  if (!prepared) return "";
                  const result = await runEnvironmentSpeech(
                    transcribeEnvironmentPcm(
                      prepared,
                      pcm,
                      {
                        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
                        speechLanguage,
                        speechLocalOnly: true,
                      },
                      consent,
                    ),
                    { signal: captionSignal },
                  );
                  return result.text;
                },
              );
            };
            return attach().finally(() => endAttachmentAddition(addition));
          }
        : null,
      label: latestRef.current.input.label ?? null,
      persistent: persistent !== null,
      open: persistent?.open ?? null,
      waitForSubmission: latestRef.current.input.waitForSubmission,
      waitForDraft: (signal) =>
        live() ? latestRef.current.input.waitForDraft?.(signal) : undefined,
      readDraft: () => {
        if (live()) return latestRef.current.input.readDraft();
        const text = persistent?.readStoredText();
        return text == null ? null : { text, selection: { start: text.length, end: text.length } };
      },
      commitDraft: (text, selection) => {
        if (!live() || latestRef.current.input.disabled) {
          persistent?.commitStoredText(text);
          return;
        }
        latestRef.current.input.commitDraft(text, selection);
      },
      readContext: () => (live() ? readContext() : startContext),
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a remounted editor takes over its draft's running recording so a queued Send still sees the transcript
  useEffect(() => {
    if (session?.ownerKey === input.ownerKey && voiceInputBlocksSubmission(session.state))
      session.adopt(createTarget());
  }, [session, input.ownerKey, createTarget]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a live dictation writes into the editor that shows its draft now, not the one it began in
  useEffect(() => {
    if (!input.disabled && hexSession?.activeOwnerKey === input.ownerKey)
      adoptHexDictation(createHexTarget());
  }, [hexSession, input.ownerKey, input.disabled, createHexTarget]);
  // `modelId` is passed when setup has only just chosen the model and state has not caught up.
  const downloadSetupModel = useStableCallback(async (chosenModelId?: string) => {
    const modelId = chosenModelId ?? setupModelId;
    if (!prepared || !modelId || setup.downloading) return;
    const request = ++startRequestRef.current;
    setSetup((current) => ({ ...current, downloading: true, error: null }));
    try {
      const downloaded = await runEnvironmentSpeech(
        downloadEnvironmentSpeechModel(prepared, modelId),
      );
      if (request !== startRequestRef.current) return;
      const outcome = getSpeechModelDownloadOutcome(downloaded, modelId);
      if (outcome === "needs-selection") {
        try {
          await runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, modelId));
        } catch {
          if (request !== startRequestRef.current) return;
          setSetup((current) => ({
            ...current,
            open: true,
            inline: false,
            downloading: false,
            error: m(
              msg("The model downloaded, but this environment could not select it. Try again."),
            ),
          }));
          return;
        }
      }
      if (request !== startRequestRef.current) return;
      const next = await probeSpeechStatus(prepared, true);
      if (request !== startRequestRef.current) return;
      setStatus({ prepared, value: next });
      const ready =
        outcome !== "incomplete" &&
        next.supported &&
        next.modelId === modelId &&
        next.state !== "missing-model";
      if (ready && latestSetupRef.current.inline) {
        setSetup(INITIAL_SETUP);
        toastManager.add({
          type: "success",
          title: m(msg("Voice input is ready")),
          description: m(msg("Press the microphone to start dictating.")),
        });
        return;
      }
      // A failed inline download opens the dialog, which explains it and offers the retry.
      setSetup((current) => ({
        ...current,
        open: true,
        inline: false,
        downloading: false,
        step: ready ? 1 : current.step,
        error: ready ? null : m(msg("The model is not ready. Try downloading it again.")),
      }));
    } catch (error) {
      if (request !== startRequestRef.current) return;
      setSetup((current) => ({
        ...current,
        open: true,
        inline: false,
        downloading: false,
        error:
          speechModelDownloadErrorDetail(error) ??
          m(
            msg("Could not download the model. Check this environment's connection and try again."),
          ),
      }));
    }
  });

  const cancelSetupDownload = useStableCallback(async () => {
    if (!prepared || !setupModelId) return;
    startRequestRef.current += 1;
    setSetup((current) => ({ ...current, open: false, inline: false, downloading: false }));
    try {
      await runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(prepared, setupModelId));
    } catch (error) {
      setSetup((current) => ({
        ...current,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  });

  const loadSetupCatalog = useStableCallback(
    async (
      connection: PreparedConnection,
      selectedModelId: string,
      benchmarkTier: SpeechBenchmarkTier,
      request: number,
    ) => {
      // On this machine the recommended model downloads straight away, beside the mic.
      const inline =
        destination.clientHost === true && latestRef.current.input.inlineSetup === true;
      setSetup({ ...INITIAL_SETUP, open: !inline, inline });
      const catalog = await runEnvironmentSpeech(
        getEnvironmentSpeechModels(connection, true),
      ).catch(() => null);
      if (request !== startRequestRef.current) return;
      const choice = chooseSetupSpeechModel(catalog?.models ?? [], {
        selectedModelId,
        intent: getClientSettings().speechLanguage,
        preferred: preferredSpeechLanguages(),
        benchmarkTier,
      });
      setSetup((current) => ({
        ...current,
        // Without a model to download there is a choice to make, which needs the dialog.
        open: current.open || !choice,
        inline: current.inline && choice !== null,
        model: choice ? { ...choice.model, recommended: choice.recommended } : null,
        language: choice?.language ?? null,
        catalogFailed: catalog === null,
        error: choice
          ? null
          : catalog
            ? m(
                msg(
                  "No model matches your language. Choose a model or change the language in Voice settings.",
                ),
              )
            : m(msg("Could not load transcription models. Check the connection and try again.")),
      }));
      if (inline && choice) await downloadSetupModel(choice.model.id);
    },
  );

  const dismissCorrection = useStableCallback((ownerKey?: string) => {
    if (ownerKey !== undefined && correctionPreview?.ownerKey !== ownerKey) return;
    // Hiding an in-progress preview must not cancel the correction or a queued send.
    dismissedCorrectionIdRef.current = correctionPreview?.id ?? activeCorrectionIdRef.current;
    setCorrectionPreview(null);
  });

  const undoCorrection = useStableCallback((): boolean => {
    const preview = correctionPreview;
    if (!preview || preview.ownerKey !== latestRef.current.input.ownerKey) return false;
    if (preview.state !== "applied") return false;
    const bridge = latestRef.current.input.liveEditor?.() ?? null;
    const reverted = bridge?.undoCorrection(preview.id) === true;
    if (activeCorrectionIdRef.current === preview.id) activeCorrectionIdRef.current = null;
    setCorrectionPreview((current) => (current?.id === preview.id ? null : current));
    return reverted;
  });

  const start = useStableCallback(async () => {
    if (latestRef.current.input.disabled || activeVoiceInputTarget() !== null || hexLiveActive())
      return;
    activeCorrectionIdRef.current = null;
    dismissCorrection();
    if (session !== destinationSession && session?.state.phase === "error") session.cancel();
    if (rawAudio) {
      if (destinationSession) await destinationSession.start(createTarget());
      return;
    }
    if (setup.downloading) {
      // An inline download already reports beside the mic.
      if (!setup.inline) setSetup((current) => ({ ...current, open: true }));
      return;
    }
    if (!grantId) {
      if (destination.localDefaultEnvironmentId) {
        // This press is the consent: the audio stays on this machine. Recording starts once the
        // grant's session exists, and the returned promise waits for it so a held shortcut's
        // release still lands after preparation.
        const environmentId = destination.localDefaultEnvironmentId;
        dropGrantedPress();
        await new Promise<void>((settle) => {
          const press = { owner: latestRef.current.input.ownerKey, settle };
          grantedPressRef.current = press;
          window.setTimeout(() => {
            if (grantedPressRef.current === press) dropGrantedPress();
          }, GRANT_RESUME_WINDOW_MS);
          chooseAudioDestination({ kind: "environment", environmentId });
        });
        return;
      }
      if (destination.offerFirstRunSetup && latestRef.current.input.offerSetup !== false)
        await navigate({ to: "/settings/voice", hash: "voice-transcription-destination" });
      return;
    }
    if (latestRef.current.hexLiveMode) {
      const { hexSession: shown, destinationHexSession: next } = latestRef.current;
      if (shown !== next) shown?.cancel();
      if (!next) return;
      await startHexDictation({
        session: next,
        target: createHexTarget(),
        label: latestRef.current.input.label ?? null,
        open: latestRef.current.input.persistentDraft?.open ?? null,
      });
      return;
    }
    if (!destinationSession) return;
    if (rawAudioChoice === null && input.acceptsAudio) {
      setRawAudioChoice(false);
      toastManager.add({
        type: "info",
        title: m(msg("This model accepts audio. You can turn on raw audio in Voice settings.")),
        timeout: 8000,
        actionProps: {
          children: m(msg("Voice settings")),
          onClick: () => void navigate({ to: "/settings/voice", hash: "voice-raw-audio" }),
        },
      });
    }
    const request = ++startRequestRef.current;
    const owner = latestRef.current.input.ownerKey;
    if (!prepared) return;
    setSetup(INITIAL_SETUP);
    const stillCurrent = () =>
      request === startRequestRef.current &&
      latestRef.current.destinationSession === destinationSession &&
      latestRef.current.input.ownerKey === owner &&
      !latestRef.current.input.disabled;
    const handleStatus = async (latestStatus: EnvironmentSpeechStatus) => {
      if (!stillCurrent()) return;
      setStatus({ prepared, value: latestStatus });
      if (!latestStatus.supported) {
        destinationSession.cancel();
        toastManager.add({
          type: "error",
          title: m(msg("Voice input is not available")),
          description: latestStatus.reason,
        });
      } else if (latestStatus.state === "missing-model") {
        destinationSession.cancel();
        await loadSetupCatalog(prepared, latestStatus.modelId, latestStatus.benchmarkTier, request);
      }
    };

    if (currentStatus?.supported && currentStatus.state === "missing-model") {
      // Setup must remain usable without opening the microphone.
      const target = destinationSession.getSnapshot().target;
      const probeCurrent = () =>
        stillCurrent() && destinationSession.getSnapshot().target === target;
      const latestStatus = await probeSpeechStatus(prepared, true).catch((error: unknown) => {
        if (probeCurrent()) {
          toastManager.add({
            type: "error",
            title: m(msg("Could not start voice input")),
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return null;
      });
      if (!probeCurrent() || !latestStatus) return;
      await handleStatus(latestStatus);
      if (!latestStatus.supported || latestStatus.state === "missing-model" || !probeCurrent())
        return;
    }

    await destinationSession.start(
      createTarget(),
      (latestStatus) => void handleStatus(latestStatus),
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- continues the mic press that granted this machine as the destination once that grant's session and connection exist
  useEffect(() => {
    const press = grantedPressRef.current;
    if (!press) return;
    const canResume = press.owner === input.ownerKey && !input.disabled && !rawAudio;
    // The status probe decides between recording and the model download, so the press waits for it.
    if (
      canResume &&
      (!grantId || !destinationSession || !prepared || status?.prepared !== prepared)
    )
      return;
    grantedPressRef.current = null;
    if (canResume) void start().finally(press.settle);
    else press.settle();
  }, [
    grantId,
    destinationSession,
    prepared,
    status,
    input.ownerKey,
    input.disabled,
    rawAudio,
    start,
  ]);

  const destinationReady =
    grantId === null
      ? Boolean(destination.localDefaultEnvironmentId) ||
        (Boolean(destination.offerFirstRunSetup) && input.offerSetup !== false)
      : prepared !== null &&
        (hexEngineActive || (status?.prepared === prepared && status.value?.supported !== false));
  const resolveHexUnrecovered = useStableCallback((keep: boolean) => {
    const ownerKey = latestRef.current.input.ownerKey;
    // Re-check persisted generation right at Restore time so cleared/sent drafts are never resurrected.
    const verifiedText = readUnrecoveredHexDictation(ownerKey);
    clearUnrecoveredHexDictation(ownerKey);
    setHexUnrecoveredText(null);
    if (!keep || !verifiedText) return;
    const draft = latestRef.current.input.readDraft();
    const sep = draft.text && !/\s$/.test(draft.text) && !/^\s/.test(verifiedText) ? " " : "";
    const next = `${draft.text}${sep}${verifiedText}`;
    latestRef.current.input.commitDraft(next, { start: next.length, end: next.length });
  });
  const { inline: inlineSetup, ...setupState } = setup;
  return {
    available:
      (rawAudio || destinationReady || voiceInputBlocksSubmission(state)) &&
      !busyElsewhere &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof AudioWorkletNode !== "undefined",
    status: currentStatus,
    transcriptionEnvironmentId: destination.environmentId,
    transcriptionEnvironmentLabel: destination.label,
    hexEngineActive,
    hexLiveMode,
    choosesWay: prepared !== null && canWriteHexSettings,
    hexUnrecoveredText,
    resolveHexUnrecovered,
    statusMessage: hexLiveMode && hexOwns ? hexSnapshot.statusMessage : null,
    correctionPreview:
      correctionPreview?.ownerKey === input.ownerKey && correctionPreview.state !== "skipped"
        ? correctionPreview
        : null,
    undoCorrection,
    dismissCorrection,
    setup: {
      ...setupState,
      open: setup.open && !rawAudio,
      setOpen: (open: boolean) => setSetup((current) => ({ ...current, open })),
      retryCatalog:
        setup.open && setup.catalogFailed && prepared && currentStatus?.supported
          ? () =>
              loadSetupCatalog(
                prepared,
                currentStatus.modelId,
                currentStatus.benchmarkTier,
                ++startRequestRef.current,
              )
          : null,
      download: downloadSetupModel,
      cancelDownload: cancelSetupDownload,
      startRecording: async () => {
        setSetup((current) => ({ ...current, open: false }));
        await start();
      },
    },
    // Progress of a model download that runs beside the mic rather than in the dialog.
    ...(inlineSetup && setup.downloading
      ? {
          download: {
            downloaded: setup.model?.downloaded ?? 0,
            total: setup.model?.size ?? 0,
          },
        }
      : {}),
    state,
    preview:
      !hexLiveMode && (state.phase === "recording" || state.phase === "transcribing")
        ? preview
        : null,
    level: hexLiveMode ? hexLevel : level,
    recordingStartedAt: hexLiveMode
      ? hexOwns
        ? hexSnapshot.recordingStartedAt
        : null
      : owns
        ? snapshot.recordingStartedAt
        : null,
    draftHadText: !hexLiveMode && owns && snapshot.draftHadText,
    preparing: state.phase === "preparing",
    busyElsewhere,
    blocksSubmission: voiceInputBlocksSubmission(state),
    freezesEditor: hexLiveMode
      ? false
      : voiceInputBlocksSubmission(state) && (!input.allowDraftEdits || snapshot.sendPending),
    start,
    rawAudio,
    prewarm: useStableCallback(() => {
      if (rawAudio || !grantId || !prepared || state.phase !== "idle") return;
      // A cached missing-model status can predate a model selection; the environment decides.
      if (currentStatus?.supported === false) return;
      prewarmEnvironmentSpeech(prepared, runEnvironmentSpeech, bindAudioGrant(grantId));
    }),
    submitAfterDictation,
    stop: useStableCallback(() => {
      if (latestRef.current.hexLiveMode) {
        return hexOwns && hexSession ? hexSession.stop() : Promise.resolve();
      }
      return owns && session ? session.stop() : Promise.resolve();
    }),
    /** Controls this draft's recording later, even once the editor shows another draft. */
    bindRecording: useStableCallback(() => {
      const owner = latestRef.current.input.ownerKey;
      // Read late: a first press that grants this machine gets its session a moment after binding.
      const bound = () => {
        dropGrantedPress(owner);
        const current = latestRef.current.session;
        const target = current?.getSnapshot().target;
        return target?.ownerKey === owner && Boolean(target.attachRecording) === rawAudio
          ? current
          : null;
      };
      return {
        stop: () =>
          latestRef.current.hexLiveMode
            ? (latestRef.current.hexSession?.stop() ?? Promise.resolve())
            : (bound()?.stop() ?? Promise.resolve()),
        cancel: () =>
          latestRef.current.hexLiveMode
            ? latestRef.current.hexSession?.cancel()
            : bound()?.cancel(),
      };
    }),
    cancel: useStableCallback(() => {
      dropGrantedPress();
      if (!rawAudio) {
        startRequestRef.current += 1;
        setSetup(INITIAL_SETUP);
      }
      if (latestRef.current.hexLiveMode) {
        if (hexOwns) hexSession?.cancel();
        return;
      }
      if (owns) session?.cancel();
    }),
    skipPostProcessing: useStableCallback(() => {
      if (owns) session?.skipPostProcessing();
    }),
  };
}
