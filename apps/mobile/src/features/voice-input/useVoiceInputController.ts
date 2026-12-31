import { useGT } from "gt-react-native";
import Constants from "expo-constants";
import { StackActions, useFocusEffect, useRoute } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  voiceInputBlocksSubmission,
  type KeptRecording,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { isNewTaskDraftKey } from "../../state/new-task-draft-key";
import { selectedIssueKeyOf } from "../issues/issueParams";
import { loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { appAtomRegistry } from "../../state/atom-registry";
import { keptRecordings, keptRecordingUri } from "./keptRecordings";
import { useGlobalVoiceInput, voiceInputAvailableAtom } from "./VoiceInputProvider";
import { prewarmVoiceDestination, voicePrewarmConnectionAtom } from "./voiceDestination";
import type { DictationPicture } from "./dictationPictures";
import { createVoiceInputTarget, type VoiceInputTarget } from "./voiceInputSession";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export function useVoiceInputController(input: {
  readonly ownerKey: string | null;
  readonly label: string;
  readonly readDraftMessage: () => string | null;
  readonly waitForDraft?: VoiceInputTarget["waitForDraft"];
  readonly readResetGeneration?: () => number;
  readonly supportsLive?: boolean;
  readonly selection: ComposerEditorSelection;
  readonly readSelection?: () => ComposerEditorSelection;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly recordingHandler?: VoiceInputTarget["recordingHandler"];
  /** Takes screenshots while the dictation runs. */
  readonly pictures?: VoiceInputTarget["pictures"];
  readonly onChangeDraftMessage: (
    value: string,
    selection: ComposerEditorSelection,
    pictures?: ReadonlyArray<DictationPicture>,
  ) => void;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
}) {
  const global = useGlobalVoiceInput();
  const { session, hexLiveSession } = global;
  const route = useRoute();
  const latestInput = useRef(input);
  // oxlint-disable-next-line react/refs -- Transcription finishes asynchronously and must reach the composer's current selection setter, not the one captured at start.
  latestInput.current = input;
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount so async transcription results skip a composer that has unmounted
  useEffect(() => {
    mounted.current = true;
    void loadDraftCorrectionEnabled();
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const ownerKey = input.ownerKey;
      if (!ownerKey || input.hidden) return;
      session.setOwnerFocused(ownerKey, true);
      return () => {
        session.setOwnerFocused(ownerKey, false);
        hexLiveSession.ownerBlurred(ownerKey);
      };
    }, [hexLiveSession, input.hidden, input.ownerKey, session]),
  );

  /** Brings a composer back on screen from wherever the app is, for work that outlives it. */
  const opener = useCallback(
    (ownerKey: string) => () => {
      // The inspector's private stack can still report its thread after the pane closes.
      const root = rootNavigationRef.getRootState();
      if (!root) return;
      const { routes, index } = root;
      const ownsDraft = mounted.current && latestInput.current.ownerKey === ownerKey;
      // Reopening a recording creates a new route key. Sidebar selection can also reuse
      // the old key for another thread, so match the draft before popping to it.
      const at = routes.findLastIndex((entry) => {
        if (entry.key === route.key && (entry.params === route.params || ownsDraft)) return true;
        if (entry.name === "Issue" && route.name === "Issue") {
          const key = selectedIssueKeyOf(route.params);
          return key !== null && selectedIssueKeyOf(entry.params) === key;
        }
        if (entry.name !== "Thread" || route.name !== "Thread") return false;
        const current = entry.params as ReactNavigation.RootParamList["Thread"];
        const original = route.params as ReactNavigation.RootParamList["Thread"];
        if (isNewTaskDraftKey(ownerKey)) return current?.draft?.draftId === ownerKey;
        return (
          original?.threadId !== undefined &&
          current?.threadId === original.threadId &&
          current.environmentId === original.environmentId
        );
      });
      if (at !== -1) {
        if (at !== index) rootNavigationRef.dispatch(StackActions.pop(index - at));
        return;
      }
      // Project picker routes create a new draft unless we reopen the one they created.
      const params =
        route.name === "Thread" && isNewTaskDraftKey(ownerKey)
          ? { draft: { draftId: ownerKey } }
          : route.params;
      rootNavigationRef.dispatch(StackActions.push(route.name, params));
    },
    [route.key, route.name, route.params],
  );

  const gt = useGT();
  const begin = useCallback(
    (sendAfterQuiet?: (text: string) => void, kept?: KeptRecording) => {
      const captured = latestInput.current;
      const { ownerKey } = captured;
      if (
        !mounted.current ||
        !ownerKey ||
        ownerKey !== input.ownerKey ||
        captured.disabled ||
        captured.hidden ||
        !session.getSnapshot().focusedOwners.has(ownerKey)
      )
        return;
      const variant = Constants.expoConfig?.extra?.appVariant;
      const notification =
        captured.supportsLive && (variant === "plus" || variant === "lite")
          ? {
              title: captured.recordingHandler && !sendAfterQuiet ? gt`Raw audio` : gt`Dictation`,
              stop: gt`Stop recording`,
              saving: gt`Saving…`,
              paused: gt`Paused while a call uses the microphone`,
              silent: gt`Your microphone sends no sound`,
            }
          : undefined;
      // T3 Lite has no floating button on purpose, so its dictation takes no pictures either.
      const pictures = variant === "plus" && notification ? captured.pictures : null;
      const ownsDraft = () => mounted.current && latestInput.current.ownerKey === ownerKey;
      if (
        !kept &&
        captured.supportsLive &&
        global.isHexLiveAvailable &&
        (!captured.recordingHandler || sendAfterQuiet)
      ) {
        void hexLiveSession.start({
          ...(sendAfterQuiet
            ? {
                sendAfterQuiet: (text: string) => {
                  if (
                    ownsDraft() &&
                    !latestInput.current.hidden &&
                    !latestInput.current.disabled &&
                    session.getSnapshot().focusedOwners.has(ownerKey)
                  )
                    sendAfterQuiet(text);
                },
              }
            : {}),
          ownerKey,
          label: captured.label,
          notification,
          open: opener(ownerKey),
          readText: captured.readDraftMessage,
          readSelection: () =>
            ownsDraft()
              ? latestInput.current.selection
              : (captured.readSelection?.() ?? captured.selection),
          readResetGeneration: () => captured.readResetGeneration?.() ?? 0,
          pictures,
          commitDraft: (text, selection, named) => {
            captured.onChangeDraftMessage(text, selection, named);
            if (ownsDraft()) {
              latestInput.current.onChangeSelection(selection);
            }
          },
        });
        return;
      }
      if (sendAfterQuiet) return;
      const target = {
        ...createVoiceInputTarget(
          ownerKey,
          captured.readDraftMessage,
          (text, selection, _rebase, named) => {
            captured.onChangeDraftMessage(text, selection, named);
            if (ownsDraft()) {
              latestInput.current.onChangeSelection(selection);
            }
          },
          () =>
            (ownsDraft() ? latestInput.current : captured).readSelection?.() ?? captured.selection,
        ),
        readResetGeneration: captured.readResetGeneration,
        waitForDraft: captured.waitForDraft,
        label: captured.label,
        notification,
        pictures,
        recordingHandler: captured.recordingHandler ?? null,
        open: opener(ownerKey),
      };
      if (!kept) void session.start(target);
      else if (session.startFromRecording(target, keptRecordingUri(kept), kept.fromMillis))
        keptRecordings.use(kept.id);
    },
    [global.isHexLiveAvailable, gt, hexLiveSession, input.ownerKey, opener, session],
  );

  const queueSubmission = useCallback(
    (submit: () => void): boolean => {
      const ownerKey = latestInput.current.ownerKey;
      if (!ownerKey || !hexLiveSession.isActive) return false;
      return hexLiveSession.queueSubmission(ownerKey, submit);
    },
    [hexLiveSession],
  );

  const kept = useSyncExternalStore(keptRecordings.subscribe, keptRecordings.list);
  const owns = global.ownerKey === input.ownerKey;
  const ownsCorrection =
    input.ownerKey !== null &&
    global.correctionOwnerKey === input.ownerKey &&
    global.correctionResetGeneration === (input.readResetGeneration?.() ?? 0);
  const globalNote = !global.ownerFocused && global.state.errorCode === "no-speech";
  const state = owns && !globalNote ? global.state : IDLE_STATE;
  const isBusy = voiceInputBlocksSubmission(state);
  const isLiveMode = Boolean(input.supportsLive && owns && global.isHexLiveActive);
  const sendPending =
    global.pendingSendOwnerKey !== null && global.pendingSendOwnerKey === input.ownerKey;
  const isAvailable =
    isBusy || ((global.isAvailable || !!input.recordingHandler) && !global.isBusy);
  const micVisible =
    isAvailable && !isBusy && input.ownerKey !== null && !input.hidden && !input.recordingHandler;
  const prewarmConnection = useAtomValue(voicePrewarmConnectionAtom);
  useFocusEffect(
    useCallback(() => {
      if (micVisible && prewarmConnection) {
        prewarmVoiceDestination(prewarmConnection, () =>
          appAtomRegistry.get(voiceInputAvailableAtom),
        );
      }
    }, [micVisible, prewarmConnection]),
  );
  return {
    dictationEdit: session.dictationEditFor(input.ownerKey),
    isAvailable,
    state,
    audioLevels: global.audioLevels,
    elapsedSeconds: global.elapsedSeconds,
    draftHadText: owns && global.draftHadText,
    rawAudio: owns && global.rawAudio,
    caption: owns && global.rawAudio ? global.caption : undefined,
    heldPreview: owns ? global.heldPreview : undefined,
    captionUnavailable: owns && global.rawAudio && global.captionUnavailable,
    editCaption: () => {
      if (input.ownerKey) session.editCaption(input.ownerKey);
    },
    paused: owns && global.paused,
    reconnecting: owns && global.reconnecting,
    /** What was said into this draft and is not in it. */
    keptRecording: kept.find(({ ownerKey }) => ownerKey === input.ownerKey) ?? null,
    takeKeptRecording: (recording: KeptRecording) => begin(undefined, recording),
    isBusy,
    /** Another draft holds the microphone. */
    busyElsewhere: global.isBusy && !owns,
    openOwner: input.ownerKey === null ? null : opener(input.ownerKey),
    isLiveMode,
    correctionState: ownsCorrection ? global.correctionState : null,
    correctionPreview: ownsCorrection ? global.correctionPreview : null,
    undoCorrection: useCallback(async () => {
      const ownerKey = latestInput.current.ownerKey;
      const preview = global.correctionPreview;
      if (!ownerKey || !preview) return false;
      return global.undoCorrection(ownerKey, preview.id);
    }, [global]),
    dismissCorrection: useCallback(() => {
      const ownerKey = latestInput.current.ownerKey;
      if (!ownerKey) return;
      global.dismissCorrection(ownerKey, global.correctionPreview?.id ?? null);
    }, [global]),
    // Hex Live keeps the composer visible and editable while words stream in.
    freezesEditor: isBusy && !isLiveMode && (!input.readResetGeneration || sendPending),
    canApplySuggestion: () =>
      !latestInput.current.disabled &&
      latestInput.current.ownerKey === input.ownerKey &&
      session.getSnapshot().pendingSendOwnerKey !== input.ownerKey,
    // Allow Send during Hex Live recording (draining atomically via queueSubmission).
    blocksSubmission: isLiveMode ? state.phase === "transcribing" : isBusy,
    queueSubmission,
    start: () => begin(),
    startAndSend: (send: (text: string) => void) => begin(send),
    stop: global.stop,
    cancel: global.cancel,
    discard: useCallback(() => session.cancel(input.ownerKey), [session, input.ownerKey]),
    sendPending,
    /** Finishes dictation and calls `send` once the transcript is in the draft. */
    queueSend: (send: () => void) =>
      input.ownerKey !== null && session.queueSend(input.ownerKey, send),
  };
}
