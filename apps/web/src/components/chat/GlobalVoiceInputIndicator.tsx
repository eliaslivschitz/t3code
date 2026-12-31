import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { useHexLiveSessionSnapshot, useRetainedHexLiveSession } from "../../speech/hexLiveSession";
import { useQuickDictation } from "../../speech/quickDictation";
import { useRunningHexDictation, type RunningHexDictation } from "../../speech/runningHexDictation";
import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import {
  IDLE_VOICE_STATE,
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
  useVoiceOwnerPresented,
} from "../../speech/voiceInputSession";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { resolveSpeechPresentation, StopGlyph, useQuietNoSpeech } from "./ComposerSpeechButton";
import { QuickDictationPill } from "./QuickDictationPill";
import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VOICE_LEVEL_PILL_METER, VOICE_LEVEL_PILL_SURFACE } from "./VoiceInputPill";
import { VoiceLevelLine } from "./VoiceLevelLine";

/**
 * Keeps the chosen destination's dictation alive across navigation and, while the draft it
 * records into is off screen, names that draft so it can be stopped or returned to.
 */
export function GlobalVoiceInputIndicator({ hidden = false }: { hidden?: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { state, target } = useVoiceInputSessionSnapshot(session);
  const runningHex = useRunningHexDictation();
  const { state: hexState } = useHexLiveSessionSnapshot(runningHex?.session ?? null);
  const hexPresented = useVoiceOwnerPresented(runningHex?.target.ownerKey ?? null);
  // Holds the session through a new connection to the same computer, until it is done.
  useRetainedHexLiveSession({
    enabled: runningHex !== null,
    prepared: runningHex?.session.key.prepared ?? null,
    grantId: runningHex?.session.key.grantId ?? null,
  });
  const quick = useQuickDictation();
  const presented = useVoiceOwnerPresented(target?.ownerKey ?? null);
  // The draft's own composer shows this note while it is on screen; off screen it shows here.
  const heardNothing = useQuietNoSpeech(
    hidden || presented || !session || quick.delivery ? IDLE_VOICE_STATE : state,
    () => session?.cancel(),
  );
  if (hidden) return null;
  if (quick.delivery || quick.sent)
    return (
      <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
        <QuickDictationPill />
      </div>
    );
  const recorded = session && target && state.phase !== "idle" && !presented;
  // A recording that runs or can still be retried comes before an error that is only told.
  if (runningHex && !hexPresented && (!recorded || voiceInputBlocksSubmission(hexState)))
    return <HexDictationPill dictation={runningHex} />;
  if (!recorded) return null;
  const recording = state.phase === "recording";
  const threadLabel = target.label ?? gt`Untitled thread`;
  const status =
    target.attachRecording && state.phase === "transcribing"
      ? gt`Saving…`
      : (resolveSpeechPresentation(state, null, m).status ?? "");

  return (
    <IndicatorPill>
      {state.phase === "error" ? (
        <ThreadButton label={threadLabel} open={target.open} />
      ) : (
        // The level is the whole face of the pill, drawn as the composer's but shorter, so it
        // clears the header; the thread it records into is its tooltip.
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="sm-pill"
              variant="ghost"
              disabled={!target.open}
              onClick={() => target.open?.()}
              className="shrink-0"
            />
          }
          label={threadLabel}
        >
          <span className="sr-only">{threadLabel}</span>
          <VoiceLevelLine
            subscribe={session.subscribeLevel}
            history={session.getLevelHistory()}
            fadeEdges="symmetric"
            className={cn(VOICE_LEVEL_PILL_METER, "w-28 text-foreground")}
          />
        </SharedTooltipTrigger>
      )}
      {heardNothing ? (
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      ) : state.phase === "error" ? (
        <VoiceInputErrorPill
          error={state.error}
          errorAction={
            target.attachRecording && state.errorAction === "retry" ? null : state.errorAction
          }
          errorCode={state.errorCode}
          onRetry={() => void session.start(target)}
          onDismiss={() => session.cancel()}
        />
      ) : recording ? (
        <StopButton onStop={() => void session.stop()} />
      ) : (
        <Working status={status} />
      )}
      {state.phase === "post-processing" ? (
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onClick={() => session.skipPostProcessing()}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      ) : null}
    </IndicatorPill>
  );
}

function HexDictationPill({ dictation }: { readonly dictation: RunningHexDictation }) {
  const gt = useGT();
  const m = useMessages();
  const { session, label, open } = dictation;
  const { state, statusMessage } = useHexLiveSessionSnapshot(session);
  if (state.phase === "idle") return null;
  return (
    <IndicatorPill>
      <ThreadButton label={label ?? gt`Untitled thread`} open={open} />
      {state.phase === "error" ? (
        <VoiceInputErrorPill
          error={m(state.error)}
          errorAction={state.errorAction === "settings" ? "settings" : null}
          errorCode={state.errorCode}
          onRetry={() => {}}
          onDismiss={() => session.cancel()}
        />
      ) : state.phase === "recording" ? (
        <>
          {statusMessage ? <Working status={m(statusMessage)} /> : null}
          <StopButton onStop={() => void session.stop()} />
        </>
      ) : (
        <Working status={statusMessage ? m(statusMessage) : gt`Finishing…`} />
      )}
    </IndicatorPill>
  );
}

function IndicatorPill({ children }: { readonly children: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
      <div
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 [-webkit-app-region:no-drag]",
          // Drops into place from the top of the window, as the composer's capsule rises.
          "origin-top transition-[opacity,translate,scale] duration-260 ease-out starting:-translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function ThreadButton(props: { readonly label: string; readonly open: (() => void) | null }) {
  return (
    <Button
      type="button"
      size="sm-pill"
      variant="ghost"
      disabled={!props.open}
      onClick={() => props.open?.()}
      className="min-w-0 shrink"
    >
      <span className="truncate" dir={textDirection(props.label)}>
        {props.label}
      </span>
    </Button>
  );
}

function StopButton({ onStop }: { readonly onStop: () => void }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="icon-sm-pill"
          variant="ghost"
          aria-label={gt`Stop voice input`}
          onClick={onStop}
          className="shrink-0"
        />
      }
      label={gt`Stop voice input`}
    >
      <StopGlyph />
    </SharedTooltipTrigger>
  );
}

function Working({ status }: { readonly status: string }) {
  return (
    <span
      role="status"
      aria-label={status}
      className="flex size-8 shrink-0 items-center justify-center sm:size-7"
    >
      <Spinner aria-hidden size="sm" tone="muted" />
    </span>
  );
}
