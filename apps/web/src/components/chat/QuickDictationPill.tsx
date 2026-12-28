import {
  quickDictationDestinationText,
  quickDictationStatusText,
  quickDictationTime,
} from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  AudioLinesIcon,
  MicIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import {
  openQuickDictationThread,
  quickDictation,
  useQuickDictation,
} from "~/speech/quickDictation";
import {
  readVoiceInputSession,
  subscribeVoiceInputSessions,
  type VoiceInputSession,
} from "~/speech/voiceInputSession";
import { textDirection } from "~/textDirection";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { StopGlyph } from "./ComposerSpeechButton";
import { VOICE_LEVEL_PILL_METER, VOICE_LEVEL_PILL_SURFACE } from "./VoiceInputPill";
import { VoiceLevelLine } from "./VoiceLevelLine";

const SENT_NOTE_MS = 6_000;

function PillButton(props: {
  label: string;
  onClick: () => void;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm-pill"
          variant={props.primary ? "default" : "ghost"}
          aria-label={props.label}
          onClick={props.onClick}
          className="shrink-0"
        />
      }
      label={props.label}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function RecordingLevel({ session }: { session: VoiceInputSession }) {
  const startedAt = session.getSnapshot().recordingStartedAt;
  const now = useNowSecond();
  return (
    <>
      <VoiceLevelLine
        subscribe={session.subscribeLevel}
        history={session.getLevelHistory()}
        fadeEdges="symmetric"
        className={cn(VOICE_LEVEL_PILL_METER, "w-20 text-foreground")}
      />
      <span aria-hidden className="shrink-0 text-sm tabular-nums">
        {quickDictationTime(Math.max(0, (now - (startedAt ?? now)) / 1000))}
      </span>
    </>
  );
}

/** The one recording a held New thread or Assistant button started, on whichever page is open. */
export function QuickDictationPill() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const snapshot = useQuickDictation();
  const { phase, delivery, error, sent, audio } = snapshot;
  const text = useComposerDraftStore((store) =>
    phase === "ready" && delivery
      ? (store.draftsByThreadKey[delivery.ownerKey]?.prompt.trim() ?? "")
      : "",
  );
  const session = useSyncExternalStore(subscribeVoiceInputSessions, () =>
    delivery ? readVoiceInputSession(delivery.ownerKey) : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sent note leaves by itself after a while
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(quickDictation.dismissSent, SENT_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [sent]);
  if (!delivery && !sent) return null;
  const status = quickDictationStatusText(snapshot, m);
  const detail =
    phase === "ready"
      ? audio
        ? [status, quickDictationTime(snapshot.durationSeconds)].join(" · ")
        : text || status
      : status;
  const needsSettings = error?.reason === "capture" && error.state.errorAction === "settings";
  return (
    <div
      data-slot="quick-dictation-pill"
      className={cn(
        VOICE_LEVEL_PILL_SURFACE,
        "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 [-webkit-app-region:no-drag]",
        "origin-top transition-[opacity,translate,scale] duration-260 ease-out starting:-translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
      )}
    >
      {delivery === null ? (
        <PillButton label={gt`Dismiss`} onClick={quickDictation.dismissSent}>
          <XIcon />
        </PillButton>
      ) : phase === "sending" ? null : (
        <PillButton
          label={
            phase === "ready" || (phase === "error" && error?.reason !== "audio-unsupported")
              ? gt`Discard recording`
              : gt`Cancel recording`
          }
          onClick={quickDictation.cancel}
        >
          <XIcon />
        </PillButton>
      )}
      {delivery ? (
        <span className="flex min-w-0 shrink-[0.4] items-center gap-1.5 pl-1 text-sm text-muted-foreground">
          {audio ? (
            <AudioLinesIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <MicIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="max-w-56 truncate" dir={textDirection(delivery.projectTitle)}>
            {quickDictationDestinationText(delivery, m)}
          </span>
        </span>
      ) : null}
      {phase === "recording" && session ? <RecordingLevel session={session} /> : null}
      <span
        role={phase === "error" ? "alert" : "status"}
        dir={textDirection(detail ?? "")}
        className={cn(
          "min-w-0 max-w-80 truncate px-1.5 text-sm",
          phase === "recording" && "sr-only",
          phase === "error" && "whitespace-normal text-destructive",
        )}
      >
        {detail}
      </span>
      {phase === "preparing" || phase === "processing" || phase === "sending" ? (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center sm:size-7">
          <Spinner size="sm" tone="muted" />
        </span>
      ) : null}
      {phase === "recording" ? (
        <PillButton label={gt`Stop recording`} onClick={quickDictation.stop}>
          <StopGlyph />
        </PillButton>
      ) : null}
      {phase === "error" ? (
        error?.reason === "audio-unsupported" ? (
          <Button
            type="button"
            size="sm-pill"
            variant="ghost"
            className="shrink-0"
            onClick={quickDictation.recordText}
          >
            {gt`Use text`}
          </Button>
        ) : (
          <>
            {needsSettings ? (
              <PillButton
                label={gt`Open voice settings`}
                onClick={() => void navigate({ to: "/settings/voice" })}
              >
                <SettingsIcon />
              </PillButton>
            ) : null}
            <PillButton label={gt`Retry`} onClick={quickDictation.retry}>
              <RefreshCwIcon />
            </PillButton>
          </>
        )
      ) : null}
      {phase === "ready" || (phase === "error" && error?.reason === "delivery") ? (
        <PillButton label={gt`Review before sending`} onClick={quickDictation.review}>
          <SquarePenIcon />
        </PillButton>
      ) : null}
      {phase === "recording" || phase === "ready" ? (
        <PillButton
          primary
          label={gt({ context: "verb, submits the dictated message" })`Send`}
          onClick={quickDictation.send}
        >
          <ArrowUpIcon />
        </PillButton>
      ) : null}
      {sent && !delivery ? (
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          className="shrink-0"
          onClick={() => {
            quickDictation.dismissSent();
            openQuickDictationThread(sent);
          }}
        >
          {gt({ context: "verb, shows the assistant's thread" })`Open`}
        </Button>
      ) : null}
    </div>
  );
}
