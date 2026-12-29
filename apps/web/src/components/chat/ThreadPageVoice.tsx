import {
  restoreThreadPageSpeech,
  splitThreadPageSpeech,
  trackHeardWords,
  type HeardWord,
} from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  THREAD_PAGE_PENDING_SPEECH_MAX_CHARS,
  type ThreadPageSpeech,
} from "@t3tools/contracts/threadPage";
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
  /** Puts back speech whose interaction the server refused, to go with the next one. */
  readonly restore: (speech: ThreadPageSpeech) => void;
}

// An interaction waits this long for its transcript. Past it the interaction goes alone and the
// transcript, when it lands, waits for the next one: late, never lost.
const TRANSCRIPT_WAIT_MS = 45_000;
// The level of a voice, even a quiet one. A recording that never reached it holds nothing to
// transcribe, so a touch during silence does not stop and restart the microphone.
const VOICE_LEVEL = 0.05;
const VOICE_SAMPLE_MS = 100;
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
export function ThreadPageVoice({
  threadRef,
  ref,
  onListeningChange,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly ref: Ref<ThreadPageVoiceHandle>;
  readonly onListeningChange: (listening: boolean) => void;
}) {
  const gt = useGT();
  const shell = useThreadShell(threadRef);
  const granted = useVoiceTranscriptionDestination().grantId !== null;
  const visible = useSyncExternalStore(subscribeVisibility, readVisibility, () => true);
  const [muted, setMuted] = useState(false);
  const draft = useRef("");
  const heard = useRef<ReadonlyArray<HeardWord>>([]);
  const voiced = useRef<Array<number>>([]);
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
  // A sound that turned out not to be speech is no reason to stop listening.
  const heardNothing = phase === "error" && speech.state.errorCode === "no-speech";
  const listening = phase === "recording";
  // A press on the mic is what grants a destination, so nothing starts by itself before one exists.
  const wanted = granted && !muted && visible;
  const liveText = speech.preview ? speech.preview.committed + speech.preview.tentative : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the microphone while the page is on screen and closes it when the page is muted or hidden
  useEffect(() => {
    if (heardNothing) {
      cancel();
      mayStart.current = true;
      return;
    }
    if (!wanted) {
      // Stopped, not cancelled: what was said before the page was muted or hidden is kept.
      if (phase === "recording") void stop();
      else if (phase === "preparing") cancel();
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
  }, [wanted, phase, available, heardNothing, start, stop, cancel]);

  const { recordingStartedAt, level } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a recording's timeline; the last one is kept until then because an interaction reads it while that recording finishes
  useEffect(() => {
    if (recordingStartedAt === null) return;
    heard.current = [];
    voiced.current = [];
  }, [recordingStartedAt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stamps each partial transcript as the microphone stream delivers it, to place a hold among the words
  useEffect(() => {
    if (recordingStartedAt !== null)
      heard.current = trackHeardWords(heard.current, liveText, Date.now());
  }, [recordingStartedAt, liveText]);
  const speaking = level >= VOICE_LEVEL;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notes when the microphone picks up a voice, which places a hold for engines that show no live text
  useEffect(() => {
    if (recordingStartedAt === null || !speaking) return;
    voiced.current.push(Date.now());
    const timer = setInterval(() => voiced.current.push(Date.now()), VOICE_SAMPLE_MS);
    return () => clearInterval(timer);
  }, [recordingStartedAt, speaking]);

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
      const earlier = draft.current;
      let fresh = "";
      if (phase === "recording" && (heard.current.length > 0 || voiced.current.length > 0)) {
        const finished = await Promise.race([
          stop().then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), TRANSCRIPT_WAIT_MS)),
        ]);
        // Unfinished: the draft is left alone, so the transcript joins it whenever it lands.
        if (!finished) return undefined;
        fresh = draft.current.startsWith(earlier)
          ? draft.current.slice(earlier.length)
          : draft.current;
      }
      draft.current = "";
      // Read after the stop: words the engine delivered while finishing count as heard too.
      const split = splitThreadPageSpeech({
        transcript: fresh,
        heard: heard.current,
        voiced: voiced.current,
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
    return run.finally(() => {
      taking.current = null;
    });
  });
  const restore = useStableCallback((said: ThreadPageSpeech) => {
    draft.current = restoreThreadPageSpeech(said, draft.current);
  });
  useImperativeHandle(ref, () => ({ take, restore }), [take, restore]);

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
      {(speech.state.error !== null && !heardNothing) || caption !== "" ? (
        // Placed by the panel's direction; only the words inside follow their own.
        <div
          role="status"
          className="pointer-events-none absolute end-full top-0 me-2 w-max max-w-64 truncate rounded-full bg-popover px-3 py-1 text-xs text-muted-foreground shadow-sm"
        >
          <bdi dir="auto">{speech.state.error ?? caption}</bdi>
        </div>
      ) : null}
      <Button
        variant={listening ? "secondary" : "ghost"}
        size="icon-xs"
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
