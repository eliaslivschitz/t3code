import { useStudioOpener } from "../studio/StudioWorkspace";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { HEX_LANGUAGES, type EnvironmentId, type HexLanguage } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { mSource, msg, T, useGT, useMessages } from "gt-react";
import { MicIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { DictationWaysMenu } from "./DictationWaysMenu";
import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VOICE_LEVEL_PILL_METER, VOICE_LEVEL_PILL_SURFACE, VoiceInputPill } from "./VoiceInputPill";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  IDLE_VOICE_STATE,
  SILENT_LEVEL_HISTORY,
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type HexQuickMenuConfig = {
  readonly environmentId: EnvironmentId;
  readonly live: boolean;
  readonly language: HexLanguage;
  readonly otherModelEnabled: boolean;
};

const HEX_LANGUAGE_LABELS: Record<HexLanguage, string> = {
  auto: "Any language",
  he: "Hebrew",
  en: "English",
  ar: "Arabic",
  ru: "Russian",
  fr: "French",
  de: "German",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
  uk: "Ukrainian",
};

type DownloadProgress = { downloaded: number; total: number } | null;

const keepFocus = (event: PointerEvent) => event.preventDefault();

/** True while starting or transcribing has not lasted long enough to show, as most end at once. */
function useBriefVoicePhase(phase: VoiceInputState["phase"]): boolean {
  const pending = phase === "preparing" || phase === "transcribing";
  return useDelayedStatus(phase, pending ? phase : null) === null && pending;
}

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = mSource,
): { status: string | null; active: boolean } {
  switch (state.phase) {
    case "idle":
      return { status: null, active: false };
    case "error":
      return { status: state.error ?? resolve(msg("Voice input failed")), active: false };
    case "preparing":
      return {
        status: progress
          ? resolve(
              msg`Downloading model ${{
                percent: speechModelDownloadPercent(
                  progress.downloaded,
                  Math.max(1, progress.total),
                ),
              }}%`,
            )
          : resolve(msg("Starting…")),
        active: true,
      };
    case "recording":
      return {
        status: resolve(msg({ context: "voice input status" })`Recording`),
        active: true,
      };
    case "transcribing":
      return { status: resolve(msg("Transcribing…")), active: true };
    case "post-processing":
      return { status: resolve(msg("Cleaning up…")), active: true };
  }
}

/** The recording-stop square, the same shape as the composer's Interrupt glyph. */
export function StopGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className="size-3 text-destructive"
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

type SpeechControlsProps = {
  state: VoiceInputState;
  rawAudio?: boolean | undefined;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** Hex dictation settings, in the menu that right-click, long-press or the context-menu key opens. */
  hexQuickMenu?: HexQuickMenuConfig | null | undefined;
  /** Adds the canvases of the studio to that menu, where a computer hears and may be changed. */
  choosesWay?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  onStart(): void;
  onStop(): void;
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
};

/**
 * The one dictation control: a mic that becomes Stop while it records and a spinner while
 * dictation starts or the transcript is on its way. A phase too brief for the spinner keeps the
 * icon before it. It never moves or grows.
 */
function ComposerSpeechButton(props: SpeechControlsProps) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const brief = useBriefVoicePhase(phase);
  // A retried recording goes to transcribing without recording first, so the phase alone cannot
  // tell which icon was up.
  const [lastIcon, setLastIcon] = useState<"mic" | "stop">("mic");
  const icon =
    phase === "recording" ? "stop" : phase === "idle" || phase === "error" ? "mic" : lastIcon;
  if (icon !== lastIcon) setLastIcon(icon);
  const [menuOpen, setMenuOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOpenedRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears any pending touch long-press timer on unmount
  useEffect(
    () => () => {
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    },
    [],
  );
  if (phase === "error" && !props.floatingStatus) return null;
  const download = props.rawAudio ? null : (props.download ?? null);
  const recording = phase === "recording";
  // With its notice floating, a failed dictation leaves the mic ready to record again.
  const idle = (phase === "idle" || phase === "error") && download === null;
  // A failed transcription keeps its audio, so the next press retries it instead of recording.
  const retries =
    !props.rawAudio && phase === "error" && props.state.errorCode === "transcription-failed";
  const label = idle
    ? retries
      ? gt`Retry transcription`
      : props.rawAudio
        ? gt`Record audio`
        : gt`Start voice input`
    : recording
      ? gt`Stop voice input`
      : phase === "transcribing" && props.rawAudio
        ? gt`Saving…`
        : (resolveSpeechPresentation(
            download ? { ...props.state, phase: "preparing" } : props.state,
            download,
            m,
          ).status ?? "");
  const showsShortcut = (idle || recording) && props.shortcutLabel;
  const hexMenu = props.hexQuickMenu ?? null;
  const quickMenu = idle && (hexMenu !== null || props.choosesWay === true);
  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  const onClick = () => {
    if (longPressOpenedRef.current) {
      longPressOpenedRef.current = false;
      return;
    }
    if (recording) props.onStop();
    else if (idle && !props.disabled) props.onStart();
  };
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    keepFocus(event);
    longPressOpenedRef.current = false;
    if (!quickMenu || event.pointerType === "mouse") return;
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressOpenedRef.current = true;
      setMenuOpen(true);
    }, 500);
  };
  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (!quickMenu) return;
    event.preventDefault();
    setMenuOpen(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!quickMenu) return;
    if (
      (event.shiftKey && event.key === "F10") ||
      event.key === "ContextMenu" ||
      event.key === "ArrowDown"
    ) {
      event.preventDefault();
      setMenuOpen(true);
    }
  };

  const button = (
    <SharedTooltipTrigger
      render={
        <Button
          ref={anchorRef}
          type="button"
          size={props.size === "compact" ? "icon-xs" : "icon-sm"}
          variant="ghost"
          aria-label={label}
          aria-haspopup={quickMenu ? "menu" : undefined}
          aria-busy={!idle && !recording ? true : undefined}
          aria-disabled={!idle && !recording && !brief ? true : undefined}
          disabled={idle && props.disabled}
          onPointerDown={onPointerDown}
          onPointerUp={clearLongPress}
          onPointerCancel={clearLongPress}
          onPointerLeave={clearLongPress}
          onContextMenu={onContextMenu}
          onKeyDown={onKeyDown}
          onPointerEnter={idle ? props.onPrewarm : undefined}
          onFocus={idle ? props.onPrewarm : undefined}
          onClick={onClick}
          className="shrink-0"
        />
      }
      label={
        <>
          <div>
            {label}
            {showsShortcut ? ` (${props.shortcutLabel})` : ""}
          </div>
          {recording ? <div>{gt`Esc discards the recording`}</div> : null}
        </>
      }
    >
      {!idle && !recording && !brief ? (
        <Spinner aria-hidden size="sm" />
      ) : icon === "stop" ? (
        <StopGlyph />
      ) : (
        <MicIcon />
      )}
    </SharedTooltipTrigger>
  );

  if (!quickMenu) return button;

  return (
    <>
      {button}
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuPopup anchor={anchorRef} side="top" align="end">
          {props.choosesWay ? (
            <>
              <DictationWaysMenu showOpenCanvas={false} onChosen={() => setMenuOpen(false)} />
              <MenuSeparator />
            </>
          ) : null}
          <SpeechMoreOptionsSub hexMenu={hexMenu} onClose={() => setMenuOpen(false)} />
        </MenuPopup>
      </Menu>
    </>
  );
}

function SpeechMoreOptionsSub({
  hexMenu,
  onClose,
}: {
  hexMenu: HexQuickMenuConfig | null;
  onClose(): void;
}) {
  const navigate = useNavigate();
  const openInChat = useStudioOpener();
  return (
    <MenuSub>
      <MenuSubTrigger>
        <T>More options</T>
      </MenuSubTrigger>
      <MenuSubPopup>
        {hexMenu ? (
          <>
            <HexMenuItems config={hexMenu} />
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem
          onClick={() => {
            onClose();
            if (!openInChat({ feature: "dictation" }))
              void navigate({ to: "/studio/{-$feature}", params: { feature: "dictation" } });
          }}
        >
          <T>Open the canvas</T>
        </MenuItem>
        <MenuItem
          onClick={() => {
            onClose();
            void navigate({ to: "/settings/voice" });
          }}
        >
          <T>Dictation settings</T>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

/** What the idle mic's quick menu changes about Hex. */
function HexMenuItems({ config }: { config: HexQuickMenuConfig }) {
  const gt = useGT();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(config.environmentId);
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Hex dictation</T>
        </MenuGroupLabel>
        <MenuCheckboxItem
          checked={config.live}
          onCheckedChange={(checked) => updateEnvironmentSettings({ hexLive: checked })}
        >
          <T>Live dictation</T>
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={config.otherModelEnabled}
          onCheckedChange={(checked) =>
            updateEnvironmentSettings({ hexOtherModelEnabled: checked })
          }
        >
          <T>Model for other languages</T>
        </MenuCheckboxItem>
      </MenuGroup>
      <MenuSeparator />
      <MenuSub>
        <MenuSubTrigger>
          {gt`Hex hears: ${{ language: HEX_LANGUAGE_LABELS[config.language] }}`}
        </MenuSubTrigger>
        <MenuSubPopup>
          <MenuRadioGroup
            value={config.language}
            onValueChange={(value) => {
              if (HEX_LANGUAGES.includes(value as HexLanguage)) {
                updateEnvironmentSettings({ hexLanguage: value as HexLanguage });
              }
            }}
          >
            {HEX_LANGUAGES.map((code) => (
              <MenuRadioItem key={code} value={code} closeOnClick>
                <span className="flex items-center justify-between gap-3">
                  {HEX_LANGUAGE_LABELS[code]}
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuSubPopup>
      </MenuSub>
    </>
  );
}

/** Every dictation state for one editor: the mic, its error, and Skip while a transcript is cleaned up. */
export function ComposerSpeechControls(
  props: SpeechControlsProps & { onCancel(): void; onSkipPostProcessing(): void },
) {
  const gt = useGT();
  // With a floating status, ComposerSpeechNotice shows (and clears) the note instead.
  const heardNothing = useQuietNoSpeech(
    props.floatingStatus ? IDLE_VOICE_STATE : props.state,
    props.onCancel,
  );
  if (props.floatingStatus) return <ComposerSpeechButton {...props} />;
  if (heardNothing) {
    return (
      <VoiceInputPill size={props.size}>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    );
  }
  if (props.state.phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  return (
    <>
      {props.state.phase !== "post-processing" ? null : (
        <Button
          type="button"
          size={props.size === "compact" ? "xs-pill" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      )}
      <ComposerSpeechButton {...props} />
    </>
  );
}

/** A first-use model download, reported where the mic sits until dictation can start. */
function ComposerSpeechDownload(props: {
  progress: NonNullable<DownloadProgress>;
  onCancel(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = resolveSpeechPresentation(
    { phase: "preparing", error: null, errorAction: null },
    props.progress,
    m,
  );
  return (
    <VoiceInputPill>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={gt`Cancel download`}
            onPointerDown={keepFocus}
            onClick={props.onCancel}
            className="shrink-0"
          />
        }
        label={gt`Cancel download`}
      >
        <XIcon />
      </SharedTooltipTrigger>
      <div role="status" className="flex min-w-0 items-center gap-2 pe-2.5">
        <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
        <span className="min-w-0 truncate text-sm text-muted-foreground">{status}</span>
      </div>
    </VoiceInputPill>
  );
}

/**
 * Subscribe here so microphone levels never re-render the editor. Pass `level` when another
 * recorder (Hex) owns the microphone; the bars then follow that number instead.
 */
export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  /**
   * `row` fills an empty draft; `pill` is the capsule's meter that floats above the editor.
   * `compact` shares the controls row.
   */
  size?: "row" | "pill" | "compact";
  level?: number | undefined;
}) {
  return props.level === undefined ? (
    <SessionDictationLevel {...props} />
  ) : (
    <LiveLevelLine {...props} level={props.level} />
  );
}

function dictationLevelClassName(size: "row" | "pill" | "compact" | undefined, live: boolean) {
  return cn(
    "text-foreground",
    size === "pill"
      ? cn(VOICE_LEVEL_PILL_METER, "mx-0.5 w-48")
      : size === "compact"
        ? "h-5 min-w-6 flex-1"
        : "h-8 w-full",
    !live && "opacity-50",
  );
}

function SessionDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  size?: "row" | "pill" | "compact" | undefined;
}) {
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const { target } = useVoiceInputSessionSnapshot(session);
  const owns = session !== null && target?.ownerKey === props.ownerKey;
  // After Stop the bars hold their last shape, dimmed, until the transcript takes their place.
  return (
    <VoiceLevelLine
      subscribe={owns ? session.subscribeLevel : undefined}
      history={session?.getLevelHistory() ?? SILENT_LEVEL_HISTORY}
      fadeEdges={props.size === "pill" ? "symmetric" : true}
      className={dictationLevelClassName(props.size, props.live)}
    />
  );
}

const LIVE_LEVEL_TRAIL = 128;

function LiveLevelLine(props: {
  live: boolean;
  level: number;
  size?: "row" | "pill" | "compact" | undefined;
}) {
  const [trail, setTrail] = useState(() => ({
    level: props.level,
    revision: 0,
    history: new Float32Array(LIVE_LEVEL_TRAIL),
  }));
  let current = trail;
  if (props.level !== trail.level) {
    const history = new Float32Array(LIVE_LEVEL_TRAIL);
    history.set(trail.history.subarray(1));
    history[LIVE_LEVEL_TRAIL - 1] = props.level;
    current = { level: props.level, revision: trail.revision + 1, history };
    setTrail(current);
  }
  return (
    <VoiceLevelLine
      history={current.history}
      fadeEdges={props.size === "pill" ? "symmetric" : true}
      className={dictationLevelClassName(props.size, props.live)}
    />
  );
}

/** The level meter. It floats above the composer, so the text stays readable. */
export function ComposerDictationLevelPill(props: {
  ownerKey: string;
  live: boolean;
  level?: number | undefined;
}) {
  return (
    <div
      className={cn(
        VOICE_LEVEL_PILL_SURFACE,
        "flex h-8 items-center rounded-full px-0.75",
        // Rises into place from the composer below it.
        "origin-bottom transition-[opacity,translate,scale] duration-260 ease-out starting:translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
      )}
    >
      <ComposerDictationLevel
        size="pill"
        ownerKey={props.ownerKey}
        live={props.live}
        level={props.level}
      />
    </div>
  );
}

/**
 * Silence is not a failure: its note is quiet and clears itself. True while `state` is that note,
 * which `onDismiss` ends after a moment.
 */
export function useQuietNoSpeech(state: VoiceInputState, onDismiss: () => void): boolean {
  const heardNothing = state.phase === "error" && state.errorCode === "no-speech";
  const dismiss = useEffectEvent(onDismiss);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(dismiss, 2_500);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  return heardNothing;
}

/**
 * What dictation has to say while its control stays put: a failure and how to recover, a model
 * download with its cancel, or transcript cleanup with Skip. Null when there is nothing to say.
 */
export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  download: DownloadProgress;
  /** Hex's own progress note (for example "Finishing…"), shown while it holds the microphone. */
  statusMessage?: string | null | undefined;
  disabled?: boolean;
  onStart(): void;
  onCancel(): void;
  onCancelDownload(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const heardNothing = useQuietNoSpeech(props.state, props.onCancel);
  const brief = useBriefVoicePhase(phase);

  const content =
    phase === "idle" && props.download ? (
      <ComposerSpeechDownload progress={props.download} onCancel={props.onCancelDownload} />
    ) : heardNothing ? (
      <VoiceInputPill>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    ) : phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {resolveSpeechPresentation(props.state, null, m).status}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      </VoiceInputPill>
    ) : props.statusMessage && !brief && (phase === "preparing" || phase === "transcribing") ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 px-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {props.statusMessage}
          </span>
        </div>
      </VoiceInputPill>
    ) : null;
  // The capsules are translucent; this backs them so text under the notice does not show through.
  return content ? (
    <div className="absolute end-0 bottom-full z-20 mb-2 w-max max-w-[min(22rem,100%)] rounded-full bg-popover shadow-lg">
      {content}
    </div>
  ) : null;
}
