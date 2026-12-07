import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef } from "react";
import {
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { loadDraftCorrectionEnabled } from "./draftCorrectionPreference";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { createVoiceInputTarget } from "./voiceInputSession";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export function useVoiceInputController(input: {
  readonly ownerKey: string | null;
  readonly label: string;
  readonly readDraftMessage: () => string | null;
  readonly readResetGeneration?: () => number;
  readonly supportsLive?: boolean;
  readonly selection: ComposerEditorSelection;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
}) {
  const global = useGlobalVoiceInput();
  const { session, hexLiveSession } = global;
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
        // Switching away from a thread during Hex Live closes the mic and drains the final phrase cleanly.
        if (hexLiveSession.isActive && hexLiveSession.ownerKey === ownerKey) {
          void hexLiveSession.stop();
        }
      };
    }, [hexLiveSession, input.hidden, input.ownerKey, session]),
  );

  const start = useCallback(() => {
    const captured = latestInput.current;
    if (!captured.ownerKey || captured.disabled) return;
    if (captured.supportsLive && global.isHexLiveAvailable) {
      const capturedOwnerKey = captured.ownerKey;
      void hexLiveSession.start({
        ownerKey: capturedOwnerKey,
        label: captured.label,
        readText: captured.readDraftMessage,
        readSelection: () =>
          latestInput.current.ownerKey === capturedOwnerKey
            ? latestInput.current.selection
            : captured.selection,
        readResetGeneration: () => captured.readResetGeneration?.() ?? 0,
        commitDraft: (text, selection) => {
          captured.onChangeDraftMessage(text);
          if (mounted.current && latestInput.current.ownerKey === capturedOwnerKey) {
            latestInput.current.onChangeSelection(selection);
          }
        },
      });
      return;
    }
    void session.start({
      ...createVoiceInputTarget(
        captured.ownerKey,
        captured.readDraftMessage,
        (text, selection) => {
          captured.onChangeDraftMessage(text);
          if (mounted.current && latestInput.current.ownerKey === captured.ownerKey) {
            latestInput.current.onChangeSelection(selection);
          }
        },
        captured.selection,
      ),
      label: captured.label,
    });
  }, [global.isHexLiveAvailable, hexLiveSession, session]);

  const queueSubmission = useCallback(
    (submit: () => void): boolean => {
      const ownerKey = latestInput.current.ownerKey;
      if (!ownerKey || !hexLiveSession.isActive) return false;
      return hexLiveSession.queueSubmission(ownerKey, submit);
    },
    [hexLiveSession],
  );

  const ownsActive = global.ownerKey === input.ownerKey;
  const state = ownsActive ? global.state : IDLE_STATE;
  const isBusy = voiceInputBlocksSubmission(state);
  const isLiveMode = Boolean(input.supportsLive && ownsActive && global.isHexLiveActive);
  return {
    isAvailable: global.isAvailable && (!global.isBusy || ownsActive),
    state,
    audioLevels: global.audioLevels,
    elapsedSeconds: global.elapsedSeconds,
    isBusy,
    isLiveMode,
    // Hex Live keeps the composer visible and editable while words stream in.
    freezesEditor: isBusy && !isLiveMode,
    // Allow Send during Hex Live recording (draining atomically via queueSubmission).
    blocksSubmission: isLiveMode ? state.phase === "transcribing" : isBusy,
    queueSubmission,
    start,
    stop: global.stop,
    cancel: global.cancel,
  };
}
