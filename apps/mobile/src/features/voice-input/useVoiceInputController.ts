import { useGT } from "gt-react-native";
import Constants from "expo-constants";
import { StackActions, useFocusEffect, useRoute } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useRef } from "react";
import {
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { isNewTaskDraftKey } from "../../state/new-task-draft-key";
import { selectedIssueKeyOf } from "../issues/issueParams";
import { loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { appAtomRegistry } from "../../state/atom-registry";
import { useGlobalVoiceInput, voiceInputAvailableAtom } from "./VoiceInputProvider";
import { prewarmVoiceDestination, voicePrewarmConnectionAtom } from "./voiceDestination";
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
  readonly onChangeDraftMessage: (value: string, selection: ComposerEditorSelection) => void;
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
    (sendAfterQuiet?: (text: string) => void) => {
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
            }
          : undefined;
      const ownsDraft = () => mounted.current && latestInput.current.ownerKey === ownerKey;
      if (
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
          commitDraft: (text, selection) => {
            captured.onChangeDraftMessage(text, selection);
            if (ownsDraft()) {
              latestInput.current.onChangeSelection(selection);
            }
          },
        });
        return;
      }
      if (sendAfterQuiet) return;
      void session.start({
        ...createVoiceInputTarget(
          ownerKey,
          captured.readDraftMessage,
          (text, selection) => {
            captured.onChangeDraftMessage(text, selection);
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
        recordingHandler: captured.recordingHandler ?? null,
        open: opener(ownerKey),
      });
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
