import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { HEX_LANGUAGES, type EnvironmentId, type HexLanguage } from "@t3tools/contracts";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, MicIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";

import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceInputPill, VoiceWaveform } from "./VoiceInputPill";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { m, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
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

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = m,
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

function formatElapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function RecordingStatus(props: {
  level: number;
  preparing: boolean;
  recordingStartedAt?: number | null | undefined;
  recordingLimitSeconds?: number | undefined;
}) {
  const { preparing, recordingStartedAt } = props;
  const [elapsedSeconds, setElapsedSeconds] = useState(() =>
    recordingStartedAt ? Math.max(0, Math.floor((Date.now() - recordingStartedAt) / 1_000)) : 0,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the timer displaying the native recording duration
  useEffect(() => {
    if (preparing) return;
    const startedAt = recordingStartedAt ?? Date.now();
    const timer = window.setInterval(
      () => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000)),
      250,
    );
    return () => window.clearInterval(timer);
  }, [preparing, recordingStartedAt]);

  return (
    <>
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          preparing ? "bg-muted-foreground/40" : "bg-destructive",
        )}
      />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatElapsed(preparing ? 0 : elapsedSeconds)}
        {props.recordingLimitSeconds !== undefined
          ? ` / ${formatElapsed(props.recordingLimitSeconds)}`
          : ""}
      </span>
      <div className="me-1.5 flex w-16 min-w-0 shrink grow">
        <VoiceWaveform level={props.level} />
      </div>
    </>
  );
}

function ShortcutTooltip(props: {
  label: string;
  shortcut?: string | null | undefined;
  children: ReactElement;
}) {
  return (
    <SharedTooltipTrigger
      render={props.children}
      label={
        <>
          {props.label}
          {props.shortcut ? ` (${props.shortcut})` : ""}
        </>
      }
    />
  );
}

export function ComposerSpeechButton(props: {
  state: VoiceInputState;
  shortcutLabel?: string | null;
  disabled?: boolean;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact";
  hexQuickMenu?: HexQuickMenuConfig | null;
  onStart(): void;
}) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOpenedRef = useRef(false);
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(
    props.hexQuickMenu?.environmentId ?? null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears any pending touch long-press timer on unmount
  useEffect(
    () => () => {
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    },
    [],
  );

  if (props.state.phase !== "idle") return null;
  const label = gt`Start voice input`;
  const quickMenu = props.hexQuickMenu ?? null;

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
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

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    if (!quickMenu) return;
    event.preventDefault();
    setMenuOpen(true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!quickMenu) return;
    if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      setMenuOpen(true);
    }
  };

  const button = (
    <ShortcutTooltip label={label} shortcut={props.shortcutLabel}>
      <Button
        ref={anchorRef}
        type="button"
        size={props.size === "compact" ? "icon-xs" : "icon-sm"}
        variant="ghost"
        aria-label={label}
        disabled={props.disabled}
        onPointerDown={handlePointerDown}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onPointerLeave={clearLongPress}
        onContextMenu={handleContextMenu}
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (longPressOpenedRef.current) {
            longPressOpenedRef.current = false;
            return;
          }
          if (!props.disabled) props.onStart();
        }}
        className="shrink-0"
      >
        <MicIcon />
      </Button>
    </ShortcutTooltip>
  );

  if (!quickMenu) return button;

  return (
    <>
      {button}
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuPopup anchor={anchorRef} side="top" align="end">
          <MenuGroup>
            <MenuGroupLabel>
              <T>Hex dictation</T>
            </MenuGroupLabel>
            <MenuCheckboxItem
              checked={quickMenu.live}
              onCheckedChange={(checked) => updateEnvironmentSettings({ hexLive: checked })}
            >
              <T>Live dictation</T>
            </MenuCheckboxItem>
            <MenuCheckboxItem
              checked={quickMenu.otherModelEnabled}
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
              {gt`Hex hears: ${{ language: HEX_LANGUAGE_LABELS[quickMenu.language] }}`}
            </MenuSubTrigger>
            <MenuSubPopup>
              <MenuRadioGroup
                value={quickMenu.language}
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
        </MenuPopup>
      </Menu>
    </>
  );
}

export function ComposerSpeechRecordingPill(props: {
  state: VoiceInputState;
  progress: DownloadProgress;
  statusMessage?: string | null;
  hexLive?: boolean;
  finishShortcutLabel?: string | null;
  cancelShortcutLabel?: string | null;
  level: number;
  recordingStartedAt?: number | null | undefined;
  recordingLimitSeconds?: number | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact";
  onStart(): void;
  disabled?: boolean;
  onStop(): void;
  onCancel(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const pending = props.hexLive && (phase === "preparing" || phase === "transcribing");
  const shown = useDelayedStatus(phase, pending ? phase : null);
  const quietTransition = pending && shown === null;
  const compact = props.size === "compact";
  if (phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel={props.cancelShortcutLabel ?? null}
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  const presentation = resolveSpeechPresentation(props.state, props.progress, m);
  if (!presentation.active) return null;
  const statusText = props.statusMessage ?? presentation.status;
  const recording = phase === "recording";
  const starting = phase === "preparing" && props.progress === null && !props.statusMessage;
  const showRecordingLayout = starting || recording;
  const trailing = showRecordingLayout || quietTransition || phase === "post-processing";

  return (
    <VoiceInputPill size={props.size}>
      <ShortcutTooltip label={gt`Cancel voice input`} shortcut={props.cancelShortcutLabel}>
        <Button
          type="button"
          size={compact ? "icon-xs" : "icon-sm-pill"}
          variant="ghost"
          aria-label={gt`Cancel voice input`}
          onPointerDown={keepFocus}
          onClick={props.onCancel}
          className="shrink-0"
        >
          <XIcon />
        </Button>
      </ShortcutTooltip>
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 overflow-hidden",
          !trailing && "pe-2.5",
        )}
        role="status"
        aria-live={recording ? "off" : "polite"}
        aria-label={statusText ?? undefined}
      >
        {showRecordingLayout ? (
          <>
            {starting && <span className="sr-only">{statusText}</span>}
            <RecordingStatus
              preparing={starting}
              level={starting ? 0 : props.level}
              recordingStartedAt={props.recordingStartedAt}
              recordingLimitSeconds={props.recordingLimitSeconds}
            />
          </>
        ) : quietTransition ? (
          <span className="sr-only">{statusText}</span>
        ) : (
          <>
            <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
            <span className="min-w-0 truncate text-sm text-muted-foreground">{statusText}</span>
          </>
        )}
      </div>
      {phase === "post-processing" ? (
        <Button
          type="button"
          size={compact ? "xs" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      ) : showRecordingLayout || quietTransition ? (
        <ShortcutTooltip label={gt`Finish voice input`} shortcut={props.finishShortcutLabel}>
          <Button
            type="button"
            size={compact ? "icon-xs" : "icon-sm-pill"}
            aria-label={gt`Finish voice input`}
            disabled={!recording}
            onPointerDown={keepFocus}
            onClick={props.onStop}
            className="shrink-0"
          >
            {starting && !quietTransition ? <Spinner aria-hidden /> : <CheckIcon />}
          </Button>
        </ShortcutTooltip>
      ) : null}
    </VoiceInputPill>
  );
}
