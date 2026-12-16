import { useIsFocused } from "@react-navigation/native";
import { splitThreadPageSpeech } from "@t3tools/client-runtime/voice-input";
import type { ThreadPageSpeech } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { AppState, Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";

export interface ThreadPageVoiceHandle {
  /** What was said since the last interaction, split at the start of a hold; taking it uses it up. */
  readonly take: (heldMs: number | undefined) => Promise<ThreadPageSpeech | undefined>;
}

// An interaction waits this long for the words said just before it, then goes without them.
const TRANSCRIPT_WAIT_MS = 8_000;
// Loud enough to have been speech; a silent recording is left running instead of transcribed.
const SPOKEN_LEVEL = 0.15;
const LEVEL_SAMPLE_MS = 400;
const NO_SELECTION = { start: 0, end: 0 };

const subscribeAppState = (notify: () => void) => {
  const subscription = AppState.addEventListener("change", notify);
  return () => subscription.remove();
};
const readAppActive = () => AppState.currentState === "active";

/**
 * The thread page's microphone. It listens while the page is on screen and never acts on speech
 * alone: the words wait here until the reader touches the page. The page's WebView gets no
 * microphone; it only reports the touch.
 */
export function ThreadPageVoice(props: {
  readonly threadKey: string;
  readonly top: number;
  readonly ref: Ref<ThreadPageVoiceHandle>;
  readonly onListeningChange: (listening: boolean) => void;
}) {
  const gt = useGT();
  const theme = useHtmlRenderTheme();
  const { onListeningChange } = props;
  const { session, audioLevels } = useGlobalVoiceInput();
  const focused = useIsFocused();
  const appActive = useSyncExternalStore(subscribeAppState, readAppActive, () => true);
  const [muted, setMuted] = useState(false);
  const draft = useRef("");
  const loudest = useRef(0);
  const startedAt = useRef<number | null>(null);
  const mayStart = useRef(true);
  const taking = useRef<Promise<unknown> | null>(null);

  const voice = useVoiceInputController({
    ownerKey: `thread-page:${props.threadKey}`,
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
  const wanted = !muted && focused && appActive;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the microphone while the page is on screen and closes it when the page is muted, covered or in the background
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
    if (phase !== "idle" || !isAvailable || !mayStart.current) return;
    mayStart.current = false;
    start();
  }, [wanted, phase, isAvailable, start, cancel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples the recorder's level meter to know whether anything was said, and tells the page whether a hold can carry speech
  useEffect(() => {
    onListeningChange(listening);
    if (!listening) return () => onListeningChange(false);
    startedAt.current = Date.now();
    loudest.current = 0;
    const timer = setInterval(() => {
      loudest.current = Math.max(loudest.current, ...audioLevels.get());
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
      const began = startedAt.current ?? endedAt;
      const spoke = Math.max(loudest.current, ...audioLevels.get()) >= SPOKEN_LEVEL;
      if (session.controller.currentState.phase === "recording" && spoke) {
        const finished = await Promise.race([
          session.controller.stop().then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), TRANSCRIPT_WAIT_MS)),
        ]);
        // Dropped so a transcript that lands late is not counted again at the next interaction.
        if (!finished) cancel();
      }
      const transcript = draft.current;
      draft.current = "";
      return splitThreadPageSpeech({
        transcript,
        heard: [],
        startedAt: began,
        endedAt,
        heldSince: heldMs === undefined ? undefined : endedAt - heldMs,
      });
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
  useImperativeHandle(props.ref, () => ({ take: (heldMs) => latestTake.current(heldMs) }), []);

  if (!isAvailable && phase === "idle") return null;
  const off = muted || phase === "error";
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: !off }}
      accessibilityLabel={
        off ? gt`Turn on the thread page microphone` : gt`Mute the thread page microphone`
      }
      hitSlop={8}
      style={{ top: props.top }}
      className="absolute end-3 h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-card"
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
  );
}
