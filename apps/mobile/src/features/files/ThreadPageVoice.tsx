import {
  restoreThreadPageSpeech,
  splitThreadPageSpeech,
} from "@t3tools/client-runtime/voice-input";
import type { ThreadPageSpeech } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";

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
const LEVEL_SAMPLE_MS = 200;
const CAPTION_CHARS = 72;
const NO_SELECTION = { start: 0, end: 0 };

/**
 * The thread page's microphone. It listens while the page is on screen and never acts on speech
 * alone: the words wait here until the reader touches the page. The page's WebView gets no
 * microphone; it only reports the touch.
 */
export function ThreadPageVoice(props: {
  readonly threadKey: string;
  readonly top: number;
  /** The screen is focused and the app is in front. */
  readonly active: boolean;
  readonly ref: Ref<ThreadPageVoiceHandle>;
  readonly onListeningChange: (listening: boolean) => void;
}) {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const { onListeningChange } = props;
  const { session, audioLevels } = useGlobalVoiceInput();
  const [muted, setMuted] = useState(false);
  // What the last interaction carried, so the reader can see what was heard.
  const [heard, setHeard] = useState("");
  const draft = useRef("");
  const voiced = useRef<Array<number>>([]);
  const mayStart = useRef(true);
  const taking = useRef<Promise<unknown> | null>(null);

  const ownerKey = `thread-page:${props.threadKey}`;
  const voice = useVoiceInputController({
    ownerKey,
    label: gt`Thread page`,
    readDraftMessage: () => draft.current,
    selection: NO_SELECTION,
    onChangeDraftMessage: (text) => {
      draft.current = text;
    },
    onChangeSelection: () => {},
  });
  const { isAvailable, start, cancel } = voice;
  const phase = voice.state.phase;
  const listening = phase === "recording";
  const wanted = !muted && props.active;
  // A sound that turned out not to be speech is no reason to stop listening.
  const heardNothing = phase === "error" && voice.state.errorCode === "no-speech";
  const { stop } = voice;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the microphone while the page is on screen and closes it when the page is muted, covered or in the background
  useEffect(() => {
    if (heardNothing) {
      cancel();
      mayStart.current = true;
      return;
    }
    if (!wanted) {
      // Stopped, not cancelled: what was said before the page was muted or covered is kept.
      if (phase === "recording") stop();
      else if (phase === "preparing") cancel();
      mayStart.current = true;
      return;
    }
    if (phase === "recording") {
      mayStart.current = true;
      return;
    }
    // One try per recording that ran, so a microphone that will not open is not asked in a loop.
    if (phase !== "idle" || !isAvailable || !mayStart.current) return;
    mayStart.current = false;
    start();
  }, [wanted, phase, isAvailable, heardNothing, start, stop, cancel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a page that leaves the stack without losing focus first must not leave its recording running
  useEffect(() => () => session.cancel(ownerKey), [session, ownerKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples the recorder's level meter to know whether anything was said, and tells the page whether a hold can carry speech
  useEffect(() => {
    onListeningChange(listening);
    if (!listening) return () => onListeningChange(false);
    voiced.current = [];
    const timer = setInterval(() => {
      if (Math.max(0, ...audioLevels.get().slice(-4)) >= VOICE_LEVEL)
        voiced.current.push(Date.now());
    }, LEVEL_SAMPLE_MS);
    return () => {
      clearInterval(timer);
      onListeningChange(false);
    };
  }, [listening, audioLevels, onListeningChange]);

  const take = async (heldMs: number | undefined) => {
    // Speech belongs to the first interaction that asks; one arriving meanwhile goes without.
    if (taking.current !== null) {
      await taking.current;
      return undefined;
    }
    const run = (async () => {
      const endedAt = Date.now();
      // Only this page's own recording: the one microphone may be dictating into a composer.
      const mine = session.ownerKey === ownerKey && phase === "recording";
      if (mine && voiced.current.length > 0) {
        const finished = await Promise.race([
          session.controller.stop().then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), TRANSCRIPT_WAIT_MS)),
        ]);
        // Unfinished: the draft is left alone, so the transcript joins it whenever it lands.
        if (!finished) return undefined;
      }
      const transcript = draft.current;
      draft.current = "";
      const said = splitThreadPageSpeech({
        transcript,
        heard: [],
        voiced: voiced.current,
        heldSince: heldMs === undefined ? undefined : endedAt - heldMs,
      });
      if (said !== undefined) setHeard([said.pending, said.attached].filter(Boolean).join(" "));
      return said;
    })();
    taking.current = run;
    try {
      return await run;
    } finally {
      taking.current = null;
    }
  };
  const latestTake = useRef(take);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the handle calling this render's take, which reads the current recording
  useEffect(() => {
    latestTake.current = take;
  });
  useImperativeHandle(
    props.ref,
    () => ({
      take: (heldMs) => latestTake.current(heldMs),
      restore: (said) => {
        draft.current = restoreThreadPageSpeech(said, draft.current);
      },
    }),
    [],
  );

  if (!isAvailable && phase === "idle") return null;
  const off = muted || (phase === "error" && !heardNothing);
  const caption =
    phase === "error" && !heardNothing ? voice.state.error : heard.slice(-CAPTION_CHARS);
  return (
    <View
      pointerEvents="box-none"
      style={{ top: props.top }}
      className="absolute inset-x-3 flex-row items-center justify-end gap-2"
    >
      {caption ? (
        <View
          pointerEvents="none"
          accessibilityRole="text"
          accessibilityLiveRegion="polite"
          className="max-w-[70%] rounded-full border border-border/60 bg-card px-3 py-1"
        >
          {/* The row follows the app's direction; the words follow their own. */}
          <Text
            numberOfLines={1}
            className="text-xs text-foreground-muted"
            style={{ writingDirection: "auto" }}
          >
            {caption}
          </Text>
        </View>
      ) : null}
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: !off }}
        accessibilityLabel={
          off ? gt`Turn on the thread page microphone` : gt`Mute the thread page microphone`
        }
        hitSlop={8}
        className="h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-card"
        onPress={() => {
          mayStart.current = true;
          if (phase === "error") {
            cancel();
            setMuted(false);
            return;
          }
          setMuted((current) => !current);
        }}
      >
        <SymbolView
          name={off ? "mic.slash" : "mic"}
          size={16}
          tintColor={listening ? theme.variables["--destructive"] : theme.variables["--foreground"]}
          type="monochrome"
        />
      </Pressable>
    </View>
  );
}
