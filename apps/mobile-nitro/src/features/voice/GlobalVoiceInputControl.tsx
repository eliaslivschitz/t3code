import { useAtomValue } from "@effect/atom-react";
import {
  createFloatingDictation,
  isFloatingDictation,
  resolveVoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { Platform } from "nitro-ui-core";
import { getNativeVoice, voiceGrantLoadedAtom } from "../../state/voice.ts";
import { msg } from "gt-i18n";
import { useEffect, useRef } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { hideVoicePill, showVoicePill } from "../../ui/uikit.ts";
import { useQuickDictation } from "./QuickDictationPill.tsx";
import { formatVoiceElapsed, resolveVoiceComposerPresentation } from "./voiceInputPresentation.ts";
import { useGlobalVoiceInput } from "./voiceSession.ts";

/**
 * Mirrors apps/mobile's GlobalVoiceInputControl: renders a floating edge-docked dictation pill
 * above all tabs, pushed screens, and sheets whenever dictation is active or errored away from
 * the composer that started it. Android’s external editor has its own controls.
 */
export function GlobalVoiceInputControl() {
  const voice = useGlobalVoiceInput();
  const quick = useQuickDictation().delivery;
  const m = useMessages();
  const shownRef = useRef(false);
  const presentation = resolveVoiceComposerPresentation(voice.state, m);
  const visible =
    !isFloatingDictation(voice.ownerKey) &&
    // A recording from a held button has a pill of its own.
    (voice.ownerKey === null || voice.ownerKey !== quick?.ownerKey) &&
    presentation.statusLabel !== null &&
    !(voice.ownerKey !== null && voice.focusedOwners.has(voice.ownerKey));

  const phase = voice.state.phase;
  const openSettings = phase === "error" && voice.state.errorAction === "settings";
  const label = voice.label ?? m(msg({ context: "noun, the draft being dictated into" })`Draft`);
  const statusLabel =
    voice.rawAudio && phase === "transcribing"
      ? m(msg("Saving…"))
      : (presentation.statusLabel ?? "");
  const elapsedText = formatVoiceElapsed(voice.elapsedSeconds);
  const retryable =
    phase === "error" && voice.state.errorCode !== "no-speech" && (openSettings || voice.canRetry);

  // The hook returns a new object on every level update; the session behind it never changes.
  const { session } = voice;
  const grantLoaded = useAtomValue(voiceGrantLoadedAtom);
  const available = grantLoaded && voice.isAvailable;
  useEffect(() => {
    if (Platform.OS !== "android" || !available) return;
    const native = getNativeVoice();
    if (!native.supportsFloatingDictation()) return;
    const bridge = createFloatingDictation({
      session: () => session,
      describe: (state) =>
        resolveVoiceComposerPresentation(resolveVoiceInputState(state, m), m).statusLabel ?? "",
      update: (id, phase, value) => native.updateDictation(id, phase, value),
    });
    native.setDictationListener(bridge.receive);
    return () => {
      bridge.dispose();
      native.setDictationListener(undefined);
    };
  }, [available, m, session]);

  useEffect(() => {
    if (!visible) {
      if (shownRef.current) {
        shownRef.current = false;
        hideVoicePill();
      }
      return;
    }
    shownRef.current = true;
    showVoicePill({
      phase,
      label,
      statusLabel,
      elapsedText,
      retryable,
      onCancel: () => session.cancel(),
      onStop: () => session.stop(),
      onRetry: () => {
        if (openSettings) {
          session.cancel();
          t3Platform().openAppSettings();
          return;
        }
        void session.retry();
      },
    });
  }, [visible, phase, label, statusLabel, elapsedText, retryable, openSettings, session]);

  useEffect(
    () => () => {
      if (shownRef.current) {
        shownRef.current = false;
        hideVoicePill();
      }
    },
    [],
  );
  return null;
}
