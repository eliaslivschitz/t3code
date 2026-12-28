import { useAtomValue } from "@effect/atom-react";
import {
  quickDictationDestinationText,
  quickDictationStatusText,
  quickDictationTime,
  type QuickDictationSnapshot,
} from "@t3tools/client-runtime/voice-input";
import type { QuickPillAction } from "app-t3uikit";
import { msg } from "gt-i18n";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openAppLink, openVoiceSettings } from "../../navigation/rootNavigation.ts";
import { t3Platform } from "../../platform/native.ts";
import { composerDraftsAtom } from "../../state/composerDrafts.ts";
import { quickPill } from "../../ui/uikit.ts";
import { quickDictation } from "./quickDictation.ts";
import { globalVoiceSession } from "./voiceSession.ts";

const SENT_NOTE_MS = 6_000;

export const useQuickDictation = () =>
  useSyncExternalStore(quickDictation.subscribe, quickDictation.getSnapshot);

function pillActions(snapshot: QuickDictationSnapshot, m: MessageResolver): QuickPillAction[] {
  const { phase, error, sent, delivery } = snapshot;
  const action = (
    id: string,
    title: string,
    systemImage: string,
    options: { readonly text?: string; readonly primary?: boolean } = {},
  ): QuickPillAction => ({ id, title, systemImage, text: "", primary: false, ...options });
  if (sent && !delivery)
    return [
      action("dismiss", m(msg("Dismiss")), "xmark"),
      action("open", m(msg("Open Assistant")), "", {
        text: m(msg({ context: "verb, shows the assistant's thread" })`Open`),
      }),
    ];
  const discard = action("cancel", m(msg("Discard recording")), "xmark");
  const cancel = action("cancel", m(msg("Cancel recording")), "xmark");
  const review = action("review", m(msg("Review before sending")), "square.and.pencil");
  const send = action(
    "send",
    m(msg({ context: "verb, submits the dictated message" })`Send`),
    "arrow.up",
    { primary: true },
  );
  switch (phase) {
    case "idle":
    case "sending":
      return [];
    case "preparing":
    case "processing":
      return [cancel];
    case "recording":
      return [cancel, action("stop", m(msg("Stop recording")), "stop.fill"), send];
    case "ready":
      return [discard, review, send];
    case "error":
      if (error?.reason === "audio-unsupported") {
        const text = m(msg("Use text"));
        return [cancel, action("text", text, "", { text })];
      }
      if (error?.reason === "delivery")
        return [discard, action("retry", m(msg("Retry")), "arrow.clockwise"), review];
      if (error?.state.errorCode === "no-speech") return [discard];
      return error?.state.errorAction === "settings"
        ? [discard, action("settings", m(msg("Open settings")), "gearshape")]
        : [discard, action("retry", m(msg("Retry")), "arrow.clockwise")];
  }
}

function runAction(id: string) {
  const { sent, error } = quickDictation.getSnapshot();
  switch (id) {
    case "dismiss":
      return quickDictation.dismissSent();
    case "open":
      quickDictation.dismissSent();
      if (sent)
        openAppLink({
          kind: "thread",
          environmentId: sent.environmentId,
          threadId: sent.threadId,
        });
      return;
    case "cancel":
      return quickDictation.cancel();
    case "stop":
      return quickDictation.stop();
    case "send":
      return quickDictation.send();
    case "review":
      return quickDictation.review();
    case "text":
      return quickDictation.recordText();
    case "retry":
      return quickDictation.retry();
    case "settings": {
      const blocked =
        error?.reason === "capture" && error.state.errorCode?.startsWith("microphone-") === true;
      quickDictation.cancel();
      if (blocked) t3Platform().openAppSettings();
      else openVoiceSettings();
    }
  }
}

/** Shows the one recording a held New chat or Assistant button started, over every screen. */
export function QuickDictationPill() {
  const snapshot = useQuickDictation();
  const m = useMessages();
  const { phase, delivery, sent, audio, durationSeconds } = snapshot;
  const ownerKey = delivery?.ownerKey;
  const preview = useAtomValue(composerDraftsAtom, (drafts) =>
    phase === "ready" && !audio && ownerKey ? (drafts[ownerKey]?.text.trim() ?? "") : "",
  );
  const visible = delivery !== null || sent !== null;
  const title = delivery ? quickDictationDestinationText(delivery, m) : "";
  const label = quickDictationStatusText(snapshot, m) ?? "";
  const status =
    phase === "ready" && audio
      ? `${label} · ${quickDictationTime(durationSeconds)}`
      : preview || label;
  const actions = useMemo(() => pillActions(snapshot, m), [snapshot, m]);
  const shown = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the native pill, which floats over every screen
  useEffect(() => {
    if (!visible) {
      if (shown.current) quickPill.hide();
      shown.current = false;
      return;
    }
    shown.current = true;
    quickPill.show({
      title,
      status,
      kind:
        phase === "recording" || phase === "error"
          ? phase
          : phase === "ready" || phase === "idle"
            ? "plain"
            : "busy",
      actions,
      onAction: runAction,
    });
  }, [visible, title, status, phase, actions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the microphone level without rendering for every sample
  useEffect(() => {
    if (phase !== "recording") return;
    const update = () => {
      const { elapsedSeconds, levels } = globalVoiceSession.getSnapshot();
      quickPill.update(quickDictationTime(elapsedSeconds), levels.at(-1) ?? 0);
    };
    update();
    return globalVoiceSession.subscribe(update);
  }, [phase]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sent note leaves by itself after a while
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(quickDictation.dismissSent, SENT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [sent]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the native pill would outlive its owner
  useEffect(() => () => quickPill.hide(), []);
  return null;
}
