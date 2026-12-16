import {
  splitThreadPageSpeech,
  trackHeardWords,
  type HeardWord,
} from "@t3tools/client-runtime/voice-input";
import {
  THREAD_PAGE_PENDING_SPEECH_MAX_CHARS,
  type ScopedThreadRef,
  type ThreadPageSpeech,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MicIcon, MicOffIcon } from "lucide-react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import {
  useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "~/speech/useEnvironmentSpeechInput";

import { useThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import { VoiceInputSetup } from "./VoiceInputSetup";

export interface ThreadPageVoiceHandle {
  /** What was said since the last interaction, split at the start of a hold; taking it uses it up. */
  readonly take: (heldMs: number | undefined) => Promise<ThreadPageSpeech | undefined>;
}

// An interaction waits this long for the words said just before it, then goes without them.
const TRANSCRIPT_WAIT_MS = 8_000;
// Loud enough to have been speech, for engines that show no text until the recording ends.
const SPOKEN_LEVEL = 0.12;
const CAPTION_CHARS = 72;

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const readVisibility = () => document.visibilityState === "visible";

/**
 * The thread page's microphone. It listens while the page is on screen and never acts on speech
 * alone: the words wait here until the reader touches the page. The page's frame gets no
 * microphone; it only reports the touch.
 */
export function ThreadPageVoice(props: {
  readonly threadRef: ScopedThreadRef;
  readonly ref: Ref<ThreadPageVoiceHandle>;
  readonly onListeningChange: (listening: boolean) => void;
}) {
  const gt = useGT();
  const { threadRef, onListeningChange } = props;
  const shell = useThreadShell(threadRef);
  const granted = useVoiceTranscriptionDestination().grantId !== null;
  const visible = useSyncExternalStore(subscribeVisibility, readVisibility, () => true);
  const [muted, setMuted] = useState(false);
  const draft = useRef("");
  const heard = useRef<ReadonlyArray<HeardWord>>([]);
  const loudest = useRef(0);
  const recording = useRef<number | null>(null);
  const mayStart = useRef(true);
  const taking = useRef<Promise<unknown> | null>(null);

  const speech = useEnvironmentSpeechInput({
    environmentId: threadRef.environmentId,
    projectId: shell?.projectId,
    ownerKey: JSON.stringify(["thread-page", threadRef.environmentId, threadRef.threadId]),
    label: gt`Thread page`,
    // The agent gets the reader's words as said, so nothing rewrites them on the way.
    cleanup: false,
    readDraft: () => ({
      text: draft.current,
      selection: { start: draft.current.length, end: draft.current.length },
    }),
    commitDraft: (text) => {
      draft.current = text;
    },
  });
  const { available, start, stop, cancel } = speech;
  const phase = speech.state.phase;
  const listening = phase === "recording";
  // A press on the mic is what grants a destination, so nothing starts by itself before one exists.
  const wanted = granted && !muted && visible;
  const liveText = speech.preview ? speech.preview.committed + speech.preview.tentative : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the microphone while the page is on screen and closes it when the page is muted or hidden
  useEffect(() => {
    if (!wanted) {
      if (phase === "recording" || phase === "preparing") cancel();
      mayStart.current = true;
      return;
    }
    if (phase === "recording") {
      mayStart.current = true;
      return;
    }
    // One try per recording that ran, so a microphone that will not open is not asked in a loop.
    if (phase !== "idle" || !available || !mayStart.current) return;
    mayStart.current = false;
    void start();
  }, [wanted, phase, available, start, cancel]);

  const { recordingStartedAt, level } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stamps each partial transcript as the microphone stream delivers it, to place a hold among the words
  useEffect(() => {
    if (recording.current !== recordingStartedAt) {
      recording.current = recordingStartedAt;
      heard.current = [];
      loudest.current = 0;
    }
    if (recordingStartedAt === null) return;
    heard.current = trackHeardWords(heard.current, liveText, Date.now());
    loudest.current = Math.max(loudest.current, level);
  }, [recordingStartedAt, liveText, level]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page's frame whether a hold can carry speech
  useEffect(() => {
    onListeningChange(listening);
    return () => onListeningChange(false);
  }, [listening, onListeningChange]);

  const take = useStableCallback(async (heldMs: number | undefined) => {
    // Speech belongs to the first interaction that asks; one arriving meanwhile goes without.
    if (taking.current !== null) {
      await taking.current;
      return undefined;
    }
    const run = (async () => {
      const endedAt = Date.now();
      const startedAt = recording.current ?? endedAt;
      const live = heard.current;
      const earlier = draft.current;
      let fresh = "";
      if (phase === "recording" && (live.length > 0 || loudest.current >= SPOKEN_LEVEL)) {
        const finished = await Promise.race([
          stop().then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), TRANSCRIPT_WAIT_MS)),
        ]);
        if (finished) {
          fresh = draft.current.startsWith(earlier)
            ? draft.current.slice(earlier.length)
            : draft.current;
        } else {
          // Dropped so a transcript that lands late is not counted again at the next interaction.
          cancel();
          fresh = live.map((word) => word.word).join(" ");
        }
      }
      draft.current = "";
      const split = splitThreadPageSpeech({
        transcript: fresh,
        heard: live,
        startedAt,
        endedAt,
        heldSince: heldMs === undefined ? undefined : endedAt - heldMs,
      });
      const pending = [earlier.trim(), split?.pending ?? ""].filter(Boolean).join(" ");
      return split?.attached === undefined && pending === ""
        ? undefined
        : {
            ...(split?.attached === undefined ? {} : { attached: split.attached }),
            ...(pending === ""
              ? {}
              : { pending: pending.slice(-THREAD_PAGE_PENDING_SPEECH_MAX_CHARS) }),
          };
    })();
    taking.current = run;
    try {
      return await run;
    } finally {
      taking.current = null;
    }
  });
  useImperativeHandle(props.ref, () => ({ take }), [take]);

  const toggle = () => {
    mayStart.current = true;
    if (!granted) {
      void start();
      return;
    }
    if (phase === "error") {
      cancel();
      setMuted(false);
      return;
    }
    setMuted((current) => !current);
  };

  if (!granted && !available) return null;
  const off = !granted || muted || phase === "error";
  const caption = listening ? liveText.trim().slice(-CAPTION_CHARS) : "";
  return (
    <>
      {speech.state.error !== null || caption !== "" ? (
        <div
          role="status"
          dir="auto"
          className="pointer-events-none absolute end-full top-0 me-2 w-max max-w-64 truncate rounded-full bg-popover px-3 py-1 text-xs text-muted-foreground shadow-sm"
        >
          {speech.state.error ?? caption}
        </div>
      ) : null}
      <Button
        variant={listening ? "secondary" : "ghost"}
        size="icon-sm"
        aria-pressed={!off}
        aria-label={
          off ? gt`Turn on the thread page microphone` : gt`Mute the thread page microphone`
        }
        title={
          off
            ? gt`Microphone off`
            : gt`Listening. Hold any part of the page while you talk to attach what you say to it.`
        }
        onClick={toggle}
      >
        {off ? <MicOffIcon /> : <MicIcon className={listening ? "text-destructive" : undefined} />}
      </Button>
      <VoiceInputSetup
        environmentId={speech.transcriptionEnvironmentId}
        open={speech.setup.open}
        step={speech.setup.step}
        status={speech.status}
        model={speech.setup.model}
        language={speech.setup.language}
        downloading={speech.setup.downloading}
        error={speech.setup.error}
        onOpenChange={speech.setup.setOpen}
        onRetryCatalog={speech.setup.retryCatalog}
        onDownload={() => void speech.setup.download()}
        onCancelDownload={() => void speech.setup.cancelDownload()}
        onStartRecording={() => void speech.setup.startRecording()}
      />
    </>
  );
}
