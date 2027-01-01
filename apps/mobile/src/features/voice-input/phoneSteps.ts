import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { translatableError } from "@t3tools/client-runtime/errors";
import {
  encodePcm16Base64,
  entersAtOnce,
  getEnvironmentHexStatus,
  openStepsPageStream,
  rehearingOf,
  rewriteEnvironmentTranscript,
  trySpeechSteps,
  type FromStepsPage,
  type LiveDraftUpdate,
  type StepsPageProblem,
  type StepsPageStreamInput,
  type StepsPageRewrite,
  type ToStepsPage,
} from "@t3tools/client-runtime/voice-input";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { SpeechSteps, SpeechStepActivity } from "@t3tools/contracts/speechSteps";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { hasNativeHexPcmRecorder } from "../../native/hexPcmRecorder";
import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { createEnvironmentTranscriber } from "./environmentTranscriber";
import { liteStepsAtom } from "./liteDictation";
import type { HexLiveMobileRoute } from "./hexLiveMobileSession";
import {
  decodeRecording,
  hasEnvironmentVoiceCapture,
  runSpeech,
  voiceGrantAtom,
  voiceGrantLoadedAtom,
  wordsConnectionAtom,
} from "./voiceDestination";

/** The models take a few seconds to load, so they stay for the next sentence. */
const KEEP_MS = 5 * 60_000;
const START_LIMIT_MS = 20_000;

/** Whether this app can hand the microphone's sound to the page that runs the steps. */
export const runsDrawnSteps = hasNativeHexPcmRecorder() || hasEnvironmentVoiceCapture;

/**
 * The way that was drawn in the studio, while "This device" is chosen, and a computer for what
 * this phone cannot do with the words. The computers keep the way the same between them, so one
 * that is there tells it. What is remembered of the others can be old.
 */
const drawnWayAtom = Atom.make((get) => {
  const all = [...get(environmentServerConfigsAtom)].map(([id, { environment, settings }]) => ({
    steps: settings.speechSteps ?? null,
    shares: environment.capabilities.userSettingsSync === true,
    prepared: get(wordsConnectionAtom(id)),
  }));
  const there = all.filter((computer) => computer.prepared !== null);
  return (
    there.find((computer) => computer.shares) ??
    there.find((computer) => computer.steps) ??
    all.find((computer) => computer.steps) ??
    null
  );
});
// Wait for the saved route before choosing a default pipeline.
const studioRouteReadyAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return false;
  const way = get(drawnWayAtom);
  if (way) return !way.steps || runsDrawnSteps;
  const configs = get(environmentServerConfigsAtom);
  for (const id of enabledEnvironmentIds(catalog)) {
    if (!configs.has(id)) return false;
  }
  return true;
});

export const floatingRouteReadyAtom = Atom.make((get) => {
  if (!get(voiceGrantLoadedAtom)) return false;
  return !!get(voiceGrantAtom) || get(studioRouteReadyAtom);
});

// Explicit local playback and private captions use the studio filters even
// when live dictation is routed to a computer.
export const localRecordingStepsAtom = Atom.make((get) => {
  if (!runsDrawnSteps) return null;
  const local = get(liteStepsAtom);
  if (local !== undefined) return deviceDictationSteps(local);
  if (!get(studioRouteReadyAtom)) return null;
  return deviceDictationSteps(get(drawnWayAtom)?.steps);
});

export const drawnStepsAtom = Atom.make((get) => {
  if (get(voiceGrantAtom) || !get(voiceGrantLoadedAtom)) return null;
  return get(localRecordingStepsAtom);
}).pipe(Atom.withLabel("mobile:voice-input:drawn-steps"));

const helperAtom = Atom.make((get) => get(drawnWayAtom)?.prepared ?? null).pipe(
  Atom.withLabel("mobile:voice-input:steps-helper"),
);

const decodeModel = Schema.decodeUnknownSync(Schema.NullOr(ModelSelection));
/** The words go to a model that a computer reaches, without their sound. */
async function rewrite({ text, wants, model }: StepsPageRewrite, signal: AbortSignal) {
  if (!wants) throw translatableError(msg("This step does not say what to do with the text."));
  const prepared = appAtomRegistry.get(helperAtom);
  if (!prepared) throw translatableError(msg("The computer with the text model is not connected."));
  const canSend = () => appAtomRegistry.get(helperAtom) === prepared;
  const answer = await runSpeech(
    rewriteEnvironmentTranscript(
      prepared,
      text,
      { ask: wants, model: decodeModel(model) },
      canSend,
    ),
    signal,
    canSend,
  );
  if (!answer.text.trim()) throw translatableError(msg("The model answered nothing."));
  return answer.text;
}

/** A computer that hears with Hex. The sound of a way that asks for that goes to it, and to no other. */
export const hexConnectionAtom = Atom.make((get) => {
  for (const [id, { environment, settings }] of get(environmentServerConfigsAtom)) {
    if (environment.capabilities.hexVoice !== true || settings.speechEngine !== "hex") continue;
    const prepared = get(wordsConnectionAtom(id));
    if (prepared) return prepared;
  }
  return null;
}).pipe(Atom.withLabel("mobile:voice-input:hex-connection"));

/** Hex takes seconds to load, so it begins while the person speaks. */
function readyToRehear() {
  const prepared = appAtomRegistry.get(hexConnectionAtom);
  if (prepared) void runSpeech(getEnvironmentHexStatus(prepared)).catch(() => {});
}
/** Its failure is told to nobody: the words that this phone wrote stay. */
async function rehear(sound: Uint8Array, steps: SpeechSteps | null, signal: AbortSignal) {
  const prepared = appAtomRegistry.get(hexConnectionAtom);
  if (!prepared) throw new Error("The computer with Hex is not connected.");
  const isCurrent = () => appAtomRegistry.get(hexConnectionAtom) === prepared;
  const { text, cards } = await runSpeech(
    trySpeechSteps(prepared, { sound, steps }, isCurrent),
    signal,
    isCurrent,
  );
  // An older server leaves out a card that it does not know, and the marks it writes with it.
  if (cards.some(({ failed }) => failed !== undefined)) throw new Error("A step was left out.");
  return text;
}

export type StepProblems = {
  readonly steps: SpeechSteps;
  readonly list: ReadonlyArray<StepsPageProblem>;
};
type Snapshot = {
  readonly native: boolean;
  readonly floating: string | null;
  /** The page to show, by number. A new number replaces a page that broke. */
  readonly page: number | null;
  /** How much of the models came from the internet, from 0 to 1, while somebody waits for them. */
  readonly loading: number | null;
  /** The steps that the last dictation went on without. */
  readonly problems: StepProblems | null;
};

const stopped = () => translatableError(msg("Transcription on this device stopped. Try again."));

/** The hidden page that runs drawn steps on this phone, and the dictations in it. */
class PhoneSteps {
  private snapshot: Snapshot = {
    floating: null,
    native: false,
    page: null,
    loading: null,
    problems: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly streams = new Map<string, ReturnType<typeof openStepsPageStream>>();
  private candidate?: { key: string; owner: string; text: string } | undefined;
  private pages = 0;
  private dictations = 0;
  private post: ((message: ToStepsPage) => void) | null = null;
  private queue: ToStepsPage[] = [];
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSnapshot = () => this.snapshot;
  private publish(next: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }

  // There can be two React roots, but only one WebView can own the transcription stream.
  claimFloatingHost(ticket: string) {
    if (this.snapshot.floating !== null || this.streams.size !== 0) return null;
    this.leave(ticket);
    return () => {
      if (this.snapshot.floating !== ticket) return;
      this.leave(null);
    };
  }

  drafted(key: string, owner: string, text: string) {
    if (
      !this.snapshot.floating &&
      key === `dictation-${this.dictations}` &&
      this.snapshot.page !== null
    )
      this.candidate = { key, owner, text };
  }

  accepted(owner: string, text: string) {
    const draft = this.candidate;
    if (!draft || draft.owner !== owner) return;
    this.candidate = undefined;
    if (draft.text === text) this.send({ op: "accepted", key: draft.key });
  }

  private send(message: ToStepsPage) {
    if (this.snapshot.page === null) return;
    if (this.post) this.post(message);
    else if (message.op === "close")
      // Cancelled before the page was there, so the page never needs to hear of it.
      this.queue = this.queue.filter(
        (waiting) => !("key" in waiting) || waiting.key !== message.key,
      );
    else this.queue.push(message);
  }

  open(input: {
    readonly steps: SpeechSteps;
    readonly assistant?: StepsPageStreamInput["assistant"];
    readonly previewAudio?: boolean;
    readonly tried?: boolean;
    readonly localOnly?: boolean;
    readonly signal: AbortSignal;
    readonly onUpdate: (update: LiveDraftUpdate) => void;
    readonly onActivity?: (wires: readonly SpeechStepActivity[]) => void;
    readonly onLoading?: (share: number | null, over?: true) => void;
    readonly onQuietLimit?: () => void;
    readonly stopOnQuiet?: boolean;
    readonly onError: (error: Error) => void;
  }) {
    input.signal.throwIfAborted();
    this.candidate = undefined;
    const key = `dictation-${++this.dictations}`;
    const { steps, tried = false } = input;
    const problems: StepsPageProblem[] = [];
    clearTimeout(this.idleTimer);
    const native = steps.nodes.some(
      (n) =>
        n.type === "gtcrn" ||
        n.type === "voiceprint" ||
        n.type === "diarize" ||
        n.type === "clear" ||
        n.type === "who" ||
        n.type === "ear" ||
        n.type === "tinyasr",
    );
    if (!this.streams.size && this.snapshot.page !== null && this.snapshot.native !== native)
      this.leave();
    if (this.snapshot.page === null) {
      this.publish({ page: ++this.pages, native });
      this.startTimer = setTimeout(
        () => this.broken(this.pages, "The page did not start."),
        native ? START_LIMIT_MS + 20_000 : START_LIMIT_MS,
      );
    }
    const { page } = this.snapshot;
    if (!input.localOnly && !input.assistant && rehearingOf(steps)) readyToRehear();
    const opened = openStepsPageStream({
      key,
      steps,
      ...(input.previewAudio && { previewAudio: true }),
      ...(input.assistant && { assistant: input.assistant }),
      tried,
      signal: input.signal,
      post: (message) => {
        this.send(message);
        if (message.op !== "close") return;
        const own = problems.length ? { steps, list: problems } : null;
        // A way that is only tried says nothing about the last dictation.
        this.closed(key, tried || input.assistant ? this.snapshot.problems : own);
      },
      stopOnQuiet: input.stopOnQuiet === true,
      encodeBase64: encodePcm16Base64,
      rewrite: input.localOnly ? async ({ text }) => text : rewrite,
      ...(!input.localOnly && { rehear }),
      onUpdate: input.onUpdate,
      ...(input.onActivity && { onActivity: input.onActivity }),
      onQuietLimit: () => input.onQuietLimit?.(),
      onLoading: (loading, over) => {
        if (loading !== this.snapshot.loading) this.publish({ loading });
        input.onLoading?.(loading, over);
      },
      onProblem: (problem) => void problems.push(problem),
      onError: input.onError,
    });
    // The page can turn out to be gone when it is told to open.
    if (page === this.snapshot.page) this.streams.set(key, opened);
    else void Promise.resolve().then(() => opened.fail(stopped()));
    return opened.stream;
  }
  /** Takes a whole recording through a way that need not be saved. */
  async hear(
    { sound, steps }: { readonly sound: Uint8Array; readonly steps: SpeechSteps },
    signal: AbortSignal,
  ) {
    let began = Date.now(),
      coming = false;
    const stream = this.open({
      steps,
      tried: true,
      signal,
      onUpdate: () => {},
      // How long the models took to download says nothing about how heavy this way is.
      onLoading: (share, over) => {
        if (coming && share === null && !over) began = Date.now();
        coming = share !== null;
      },
      // Its failure also ends `finish`, which is what this waits for.
      onError: () => {},
    });
    stream.feedPcm16le(sound);
    const { text, cards = [], perf, sure } = await stream.finish();
    return { text, cards, ms: Date.now() - began, ...(perf && { perf }), ...(sure && { sure }) };
  }
  private closed(key: string, problems: StepProblems | null) {
    this.streams.delete(key);
    if (problems || this.snapshot.problems) this.publish({ problems });
    if (this.streams.size || this.snapshot.page === null) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.leave(), KEEP_MS);
  }
  private leave(floating = this.snapshot.floating) {
    clearTimeout(this.idleTimer);
    clearTimeout(this.startTimer);
    this.candidate = undefined;
    this.post = null;
    this.queue = [];
    this.publish({ floating, page: null, loading: null });
  }

  receive(page: number, message: FromStepsPage, post: (message: ToStepsPage) => void) {
    if (page !== this.snapshot.page) return;
    if (message.op === "broken") return this.broken(page, message.message);
    if (message.op !== "here") {
      for (const { receive } of this.streams.values()) receive(message);
      return;
    }
    // It began again, and knows nothing of what is being dictated.
    if (this.post && this.streams.size) return this.broken(page, "It was loaded again.");
    clearTimeout(this.startTimer);
    this.post = post;
    for (const waiting of this.queue.splice(0)) post(waiting);
  }
  /** The system can take a page's memory away, and the page with it. */
  broken(page: number, reason: string) {
    if (page !== this.snapshot.page) return;
    console.warn("[voice] the page that transcribes on this phone broke", reason);
    const streams = [...this.streams.values()];
    this.streams.clear();
    this.leave();
    const error = stopped();
    for (const { fail } of streams) fail(error);
  }
}
export const phoneSteps = new PhoneSteps();

/** Live dictation through the drawn way on this phone, for apps that can stream the microphone. */
export const phoneStepsRouteAtom = Atom.make((get): HexLiveMobileRoute | null => {
  const steps = get(drawnStepsAtom);
  if (!steps || !hasNativeHexPcmRecorder()) return null;
  const prepared = get(helperAtom);
  const { registry } = get;
  return {
    prepared,
    atOnce: entersAtOnce(steps),
    canSend: () => registry.get(helperAtom) === prepared,
    open: (input) => phoneSteps.open({ steps, ...input }),
    ...(steps.nodes.some(
      (n) => n.type === "voiceprint" && n.params.verify === true && n.params.learn === true,
    )
      ? {
          onDraft: (key: string, owner: string, text: string) =>
            phoneSteps.drafted(key, owner, text),
        }
      : {}),
  };
});

/** The same for a whole recording, where the text does not come while speaking. */
function recordingTranscriber(steps: SpeechSteps | null, localOnly: boolean) {
  if (!steps || !hasEnvironmentVoiceCapture) return null;
  return createEnvironmentTranscriber({
    canSend: () => true,
    prepare: async () => "auto",
    decode: decodeRecording,
    upload: async (recording, signal) => {
      if (!("s16le" in recording)) throw new Error("Expected decoded sound");
      // Its failure also ends `finish`, which is what this waits for.
      const stream = phoneSteps.open({
        steps,
        signal,
        localOnly,
        onUpdate: () => {},
        onError: () => {},
      });
      stream.feedPcm16le(recording.s16le);
      return (await stream.finish()).text;
    },
  });
}

export const phoneStepsTranscriberAtom = Atom.make((get) =>
  recordingTranscriber(get(drawnStepsAtom), false),
);
export const localCaptionTranscriberAtom = Atom.make((get) =>
  recordingTranscriber(get(localRecordingStepsAtom), true),
);
