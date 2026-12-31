import {
  float32ToPcm16Bytes,
  getEnvironmentSpeechStreamUrl,
  openHexLiveStream,
  openRecoveringStream,
  voiceInputBlocksSubmission,
  type LiveDraftUpdate,
  type RecoveringStream,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { MicrophoneSilenceEvent } from "@t3tools/client-runtime/voice-input/microphone-silence";
import { onlyPlace, reheardPlaces } from "@t3tools/client-runtime/voice-input/rehearing";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SpeechReheard } from "@t3tools/contracts/speech";
import { translatableError } from "@t3tools/client-runtime/errors";
import { useEffect, useSyncExternalStore } from "react";
import { mSource, msg } from "gt-react";

import { getComposerDraftGeneration } from "~/composerDraftStore";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import { holdMicrophone, isMicrophoneEvent, type HeldMicrophone } from "./heldMicrophone";
import workletUrl from "./pcmWorklet.ts?worker&url";
import { requestMicrophone } from "./requestMicrophone";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { bindAudioGrant } from "./voiceConsent";

/** 100ms chunks at 16 kHz keep first-word latency low in Hex Live mode. */
const HEX_LIVE_WORKLET_CHUNK_SAMPLES = 1_600;
/** A busy page gets the last chunks late, and the confirmation comes behind them. */
const CAPTURE_STOP_TIMEOUT_MS = 5_000;
/** The sound waits only in memory here. The stream itself lets go of it after ten minutes. */
const LONGEST_OUTAGE_MS = 9.5 * 60_000;
const HEX_JOURNAL_PREFIX = "t3.hex.live.journal.v1.";

export type HexLiveEditorBridge = {
  readonly start: () => boolean;
  /**
   * Settles once the keyboard is done composing a word, and is undefined when it composes none.
   * Meanwhile the draft must not change, so nothing else here may be called but `cancel`.
   */
  readonly composition: () => Promise<void> | undefined;
  readonly update: (payload: {
    readonly add: string;
    readonly tentative: string;
    /** A phrase that `tentative` showed ended without words, so no `add` closes it. */
    readonly unsaid?: boolean;
  }) => void;
  /** Puts words that were heard again over the ones it has, and gives back those without a place. */
  readonly reheard: (words: ReadonlyArray<SpeechReheard>) => ReadonlyArray<SpeechReheard>;
  readonly finish: () => {
    readonly committed: boolean;
    readonly text: string;
    readonly ranges?: ReadonlyArray<{
      readonly from: number;
      readonly to: number;
      readonly text: string;
    }>;
    readonly correctionId?: number | null;
  };
  readonly applyCorrection: (
    id: number,
    replacement: string,
    undoId?: string,
    onInvalidated?: () => void,
  ) => boolean;
  readonly undoCorrection: (id: string) => boolean;
  readonly cancel: () => void;
  readonly isActive: () => boolean;
  /** Where the draft's text holds the phrase that is still open. */
  readonly openPhrase: () => HexLiveOpenPhrase | null;
};

export type HexLiveOpenPhrase = {
  readonly text: string;
  readonly from: number;
  readonly to: number;
};

export type HexLiveTarget = {
  readonly ownerKey: string;
  readonly isEditorLive: () => boolean;
  /** Keeps the words out of the draft until the end. */
  readonly entersAtOnce?: boolean;
  readonly getEditorBridge: () => HexLiveEditorBridge | null;
  readonly readDraftText: () => string | null;
  /** The same computer's connection now, or null while it is away. */
  readonly readConnection?: (environmentId: EnvironmentId) => PreparedConnection | null;
  /** Reconciles late tail text into the stored draft (replacing any previously published tentative text). */
  readonly appendStoredTail: (tail: string, expectedTentative?: string) => boolean;
  /** Takes the open phrase out of the stored draft, unless that draft changed. */
  readonly cutStoredPhrase?: (phrase: HexLiveOpenPhrase) => void;
  readonly correctCommittedSpan?: (input: {
    readonly span: string;
    readonly draft: string;
    readonly generation: number;
    readonly apply: (replacement: string, undoId?: string, onInvalidated?: () => void) => boolean;
  }) => Promise<VoiceCorrectionState> | VoiceCorrectionState | void;
  readonly onCorrectionState?: (state: VoiceCorrectionState) => void;
};

export type VoiceCorrectionState = "correcting" | "applied" | "skipped" | "cancelled" | "failed";

export type HexLiveSessionSnapshot = {
  readonly state: VoiceInputState;
  readonly ownerKey: string | null;
  readonly recordingStartedAt: number | null;
  readonly statusMessage: string | null;
  readonly correctionState?: VoiceCorrectionState | null;
};

type JournalEntry = {
  readonly sessionId: string;
  readonly seq: number;
  readonly generation: number;
  readonly text: string;
};

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const IDLE_SNAPSHOT: HexLiveSessionSnapshot = {
  state: IDLE_STATE,
  ownerKey: null,
  recordingStartedAt: null,
  statusMessage: null,
};

function readJournal(ownerKey: string): JournalEntry | null {
  try {
    const raw = window.localStorage.getItem(HEX_JOURNAL_PREFIX + ownerKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<JournalEntry>;
    if (
      typeof parsed.sessionId === "string" &&
      typeof parsed.seq === "number" &&
      typeof parsed.generation === "number" &&
      typeof parsed.text === "string" &&
      parsed.text.trim().length > 0
    ) {
      return parsed as JournalEntry;
    }
    return null;
  } catch {
    return null;
  }
}

function writeJournal(ownerKey: string, entry: JournalEntry | null): void {
  try {
    if (entry && entry.text.trim().length > 0) {
      window.localStorage.setItem(HEX_JOURNAL_PREFIX + ownerKey, JSON.stringify(entry));
    } else {
      window.localStorage.removeItem(HEX_JOURNAL_PREFIX + ownerKey);
    }
  } catch {
    // Storage full or unavailable; live dictation continues normally.
  }
}

export function readUnrecoveredHexDictation(ownerKey: string): string | null {
  const entry = readJournal(ownerKey);
  if (!entry) return null;
  // Never resurrect text from a cleared or deleted draft generation.
  if (entry.generation !== getComposerDraftGeneration(ownerKey)) {
    writeJournal(ownerKey, null);
    return null;
  }
  return entry.text;
}

export function clearUnrecoveredHexDictation(ownerKey: string): void {
  writeJournal(ownerKey, null);
}

type ActiveRun = {
  target: HexLiveTarget;
  readonly generation: number;
  readonly abortController: AbortController;
  readonly atOnce: boolean;
  stream: RecoveringStream | null;
  microphone: HeldMicrophone | null;
  audioContext: AudioContext | null;
  worklet: AudioWorkletNode | null;
  workletStopped: { readonly resolve: (complete: boolean) => void } | null;
  captureStopped: boolean;
  ending: "finish" | "fail" | "cancel" | null;
  sendState: "idle" | "draining" | "submitted";
  pendingSubmit: ((text: string) => void) | null;
  sessionId: string;
  lastSeq: number;
  /** The final words that no draft has yet. Nobody else keeps them. */
  waiting: string;
  /**
   * How much of `waiting` ends the phrase that the editor showed when a composition began. The user
   * may have edited that phrase, and then only those words are dropped.
   */
  phraseEnd: number | null;
  /** The end of a composition will bring the words that wait. */
  composing: boolean;
  lastTentative: string;
  publishedTentative: string;
  /** A phrase ended without words and the editor has not heard of it. */
  unsaid: boolean;
  /** Words that were heard again and found no place. It may be free later. */
  reheard: ReadonlyArray<SpeechReheard>;
  editorStarted: boolean;
  /** The editor that has this dictation's words, even while React already took it away. */
  editor: HexLiveEditorBridge | null;
  finishPromise: Promise<void> | null;
};

type SessionKey = {
  readonly prepared: PreparedConnection;
  readonly grantId: string;
};

function joinText(a: string, b: string): string {
  const left = a.trim();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

/** Leaves the final words as one Undo step, and takes the open phrase out. */
function closeDictation(editor: HexLiveEditorBridge): void {
  editor.update({ add: "", tentative: "", unsaid: true });
  editor.finish();
}

export class HexLiveSession {
  readonly key: SessionKey;
  private readonly hasAudioConsent: () => boolean;
  private run: ActiveRun | null = null;
  private snapshot: HexLiveSessionSnapshot = IDLE_SNAPSHOT;
  private level = 0;
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<() => void>();
  private disposed = false;

  constructor(key: SessionKey) {
    this.key = key;
    this.hasAudioConsent = bindAudioGrant(key.grantId);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): HexLiveSessionSnapshot => this.snapshot;

  readonly subscribeLevel = (listener: () => void): (() => void) => {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  };

  readonly getLevel = (): number => this.level;

  get activeOwnerKey(): string | null {
    return this.run?.target.ownerKey ?? null;
  }

  get state(): VoiceInputState {
    return this.snapshot.state;
  }

  setCorrectionState(state: VoiceCorrectionState): void {
    if (this.disposed) return;
    this.publish({ ...this.snapshot, correctionState: state });
  }

  private publish(next: HexLiveSessionSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  private publishLevel(next: number): void {
    if (next === this.level) return;
    this.level = next;
    for (const listener of this.levelListeners) listener();
  }

  private cleanupAudio(run: ActiveRun): void {
    run.captureStopped = true;
    run.worklet?.disconnect();
    run.worklet?.port.close();
    run.worklet = null;
    run.microphone?.release();
    run.microphone = null;
    void run.audioContext?.close();
    run.audioContext = null;
    run.workletStopped?.resolve(false);
    run.workletStopped = null;
    this.publishLevel(0);
  }

  /** False when the worklet never confirmed, so the last words may not have come out of it. */
  private async stopCaptureGracefully(run: ActiveRun): Promise<boolean> {
    if (run.captureStopped) return true;
    run.captureStopped = true;
    const worklet = run.worklet;
    if (!worklet) {
      this.cleanupAudio(run);
      return true;
    }
    const stopped = new Promise<boolean>((resolve) => {
      run.workletStopped = { resolve };
    });
    const timeout = window.setTimeout(
      () => run.workletStopped?.resolve(false),
      CAPTURE_STOP_TIMEOUT_MS,
    );
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
      worklet.port.postMessage("stop");
      return await stopped;
    } finally {
      window.clearTimeout(timeout);
      this.cleanupAudio(run);
    }
  }

  /**
   * The draft's editor closes, or goes away. Only final words stay in the draft, so nothing comes
   * twice later. A phrase whose place is unknown stays too: a repeat is better than a lost word.
   */
  leaveEditor(editorStays: boolean): void {
    const run = this.run;
    const editor = run?.editor;
    if (!run || !editor || run.ending === "cancel") return;
    run.editor = null;
    run.editorStarted = false;
    if (getComposerDraftGeneration(run.target.ownerKey) !== run.generation) return;
    if (editorStays && !editor.composition()) closeDictation(editor);
    else {
      const phrase = editor.openPhrase();
      if (phrase) run.target.cutStoredPhrase?.(phrase);
    }
    run.publishedTentative = "";
    run.phraseEnd = null;
    run.reheard = this.heardAgain(run, run.reheard);
    this.keepUnpublished(run);
  }

  /** The draft is on screen again, maybe in another editor. */
  adopt(target: HexLiveTarget): void {
    const run = this.run;
    if (!run || run.ending === "cancel" || run.target.ownerKey !== target.ownerKey) return;
    run.target = target;
    this.restartEditor(run);
  }

  private restartEditor(run: ActiveRun): void {
    const bridge = run.target.isEditorLive() ? run.target.getEditorBridge() : null;
    // Words that an earlier editor still showed as open would come twice.
    if (!bridge || run.publishedTentative || (run.editorStarted && bridge.isActive())) return;
    // An editor that was put back can still be in the dictation it was left in.
    if (bridge.isActive()) {
      if (bridge.composition()) return;
      closeDictation(bridge);
    }
    this.startEditor(run, bridge);
  }

  private startEditor(run: ActiveRun, bridge: HexLiveEditorBridge): void {
    run.editorStarted = bridge.start();
    run.editor = run.editorStarted ? bridge : null;
  }

  private keepUnpublished(run: ActiveRun): void {
    writeJournal(run.target.ownerKey, {
      sessionId: run.sessionId,
      seq: run.lastSeq,
      generation: run.generation,
      text: joinText(run.waiting, run.lastTentative),
    });
  }

  /** What the words have to wait for while the keyboard composes one in the draft's editor. */
  private composition(run: ActiveRun): Promise<void> | undefined {
    const bridge = run.target.isEditorLive() ? run.target.getEditorBridge() : null;
    const composition = bridge?.composition();
    if (composition && run.phraseEnd === null && (run.waiting || run.unsaid))
      run.phraseEnd = run.waiting.length;
    return composition;
  }

  /** False when the dictation is over before the keyboard is done. */
  private async composed(run: ActiveRun): Promise<boolean> {
    const { ending } = run;
    let composition = this.composition(run);
    while (composition) {
      this.keepUnpublished(run);
      await composition;
      if (this.run !== run || run.ending !== ending) return false;
      composition = this.composition(run);
    }
    return true;
  }

  /** Writes all that was heard into an editor that has this dictation. */
  private write(run: ActiveRun, bridge: HexLiveEditorBridge): void {
    const end = run.phraseEnd ?? run.waiting.length;
    const rest = run.waiting.slice(end).trim();
    const tentative = run.lastTentative;
    bridge.update({
      add: run.waiting.slice(0, end),
      tentative: rest ? "" : tentative,
      unsaid: run.unsaid,
    });
    if (rest) bridge.update({ add: rest, tentative });
    run.waiting = "";
    run.phraseEnd = null;
    run.unsaid = false;
    run.publishedTentative = tentative;
    writeJournal(run.target.ownerKey, null);
    run.reheard = bridge.reheard(run.reheard);
  }

  /** Changes the words that no editor has yet, and gives back what was heard of the others. */
  private heardAgain(run: ActiveRun, words: ReadonlyArray<SpeechReheard> = []) {
    return words.filter((each) => {
      const { waiting, phraseEnd } = run;
      const everywhere = { start: 0, end: waiting.length };
      const place = onlyPlace(reheardPlaces(waiting, each, [everywhere]));
      // The editor changes words on both sides of that end, once it has them.
      if (!place || (phraseEnd !== null && place.start < phraseEnd && place.end > phraseEnd))
        return true;
      run.waiting = waiting.slice(0, place.start) + place.text + waiting.slice(place.end);
      if (phraseEnd !== null && place.end <= phraseEnd)
        run.phraseEnd = phraseEnd + run.waiting.length - waiting.length;
      return false;
    });
  }

  private handleStreamUpdate(run: ActiveRun, update: LiveDraftUpdate): void {
    if (this.run !== run || run.ending === "cancel" || run.ending === "fail") return;
    run.sessionId = update.sessionId;
    run.lastSeq = update.seq;

    const add = update.add.trim();
    const tentative = update.tentative.trim();
    if (add) run.waiting = joinText(run.waiting, add);
    run.lastTentative = tentative;
    // Once words wait behind the phrase that the editor shows, only a later one can end unsaid.
    if (update.unsaid && run.phraseEnd === null) run.unsaid = true;
    run.reheard = [...run.reheard, ...this.heardAgain(run, update.reheard)];
    this.publishWords(run);
  }

  private publishWords(run: ActiveRun): void {
    const bridge = !run.atOnce && run.target.isEditorLive() ? run.target.getEditorBridge() : null;
    if (bridge && getComposerDraftGeneration(run.target.ownerKey) === run.generation) {
      const composition = this.composition(run);
      if (!composition) {
        if (run.waiting || run.lastTentative) this.restartEditor(run);
        if (run.editorStarted && bridge.isActive()) return this.write(run, bridge);
      } else if (!run.composing) {
        run.composing = true;
        void composition.then(() => {
          run.composing = false;
          // The end of a dictation writes its words itself.
          if (this.run === run && run.ending === null) this.publishWords(run);
        });
      }
    }

    // Words that wait for the end or for a composition, or an editor that is unavailable or rebuilt without active dictation state:
    // keep unpublished text in the journal until the editor or store confirms the write.
    this.keepUnpublished(run);
  }

  private async handleStreamError(run: ActiveRun, error: Error): Promise<void> {
    if (this.run !== run || run.ending === "cancel" || run.ending === "fail") return;
    run.ending = "fail";
    const message = error.message || mSource(msg("Hex live dictation failed."));
    run.abortController.abort();
    run.stream?.cancel();
    run.stream = null;
    this.cleanupAudio(run);
    run.pendingSubmit = null;
    run.sendState = "idle";

    if (this.composition(run)) {
      this.publishFinishing(run, message);
      if (!(await this.composed(run))) return;
    }

    // Preserve everything already received (including tentative) in the editor or stored draft.
    let draftText: string | null = null;
    const generationValid = getComposerDraftGeneration(run.target.ownerKey) === run.generation;
    if (generationValid) {
      const bridge = run.target.isEditorLive() ? run.target.getEditorBridge() : null;
      if (bridge && run.editorStarted && bridge.isActive()) {
        // The words that waited for the end or for a composition are not in the editor yet.
        this.write(run, bridge);
        draftText = bridge.finish().text;
      } else {
        const unpublished = joinText(run.waiting, run.lastTentative);
        if (unpublished && run.target.appendStoredTail(unpublished, run.publishedTentative))
          writeJournal(run.target.ownerKey, null);
        draftText = run.target.readDraftText();
      }
    } else {
      writeJournal(run.target.ownerKey, null);
    }

    // A Send from before the failure was dropped above. This one came while its message showed.
    const submit = this.run.pendingSubmit;
    this.run = null;
    this.publish({
      state: {
        phase: "error",
        error: message,
        errorAction: "retry",
        errorCode: "transcription-failed",
      },
      ownerKey: run.target.ownerKey,
      recordingStartedAt: null,
      statusMessage: null,
      correctionState: null,
    });
    if (draftText !== null) submit?.(draftText);
  }

  async start(target: HexLiveTarget): Promise<void> {
    if (this.disposed) return;
    if (this.run) return;
    if (!this.hasAudioConsent()) {
      this.publish({
        state: {
          phase: "error",
          error: mSource(msg("Voice consent is required in Settings → Voice.")),
          errorAction: "settings",
          errorCode: "unavailable",
        },
        ownerKey: target.ownerKey,
        recordingStartedAt: null,
        statusMessage: null,
      });
      return;
    }

    const abortController = new AbortController();
    const generation = getComposerDraftGeneration(target.ownerKey);
    const run: ActiveRun = {
      target,
      generation,
      abortController,
      atOnce: target.entersAtOnce === true,
      stream: null,
      microphone: null,
      audioContext: null,
      worklet: null,
      workletStopped: null,
      captureStopped: false,
      ending: null,
      sendState: "idle",
      pendingSubmit: null,
      sessionId: "",
      lastSeq: 0,
      waiting: "",
      phraseEnd: null,
      composing: false,
      lastTentative: "",
      publishedTentative: "",
      unsaid: false,
      reheard: [],
      editorStarted: false,
      editor: null,
      finishPromise: null,
    };
    this.run = run;

    // Anchor live dictation range immediately at current cursor/selection before mic finishes opening.
    const initialBridge = target.isEditorLive() ? target.getEditorBridge() : null;
    if (initialBridge) {
      this.startEditor(run, initialBridge);
    }

    this.publish({
      state: { phase: "preparing", error: null, errorAction: null },
      ownerKey: target.ownerKey,
      recordingStartedAt: null,
      statusMessage: null,
    });

    try {
      const { signal } = abortController;
      const openStream = async () => {
        // A computer that never answered is an error to show. One that did is worth waiting for.
        let answered = false;
        const opened = Promise.withResolvers<void>();
        run.stream = openRecoveringStream({
          signal,
          onUpdate: (update) => this.handleStreamUpdate(run, update),
          onConnected: (connected) => {
            if (this.run !== run || run.ending !== null) return;
            this.publish({
              ...this.snapshot,
              statusMessage: connected ? null : mSource(msg("Reconnecting…")),
            });
          },
          open: async (handlers) => {
            try {
              const { readConnection } = run.target;
              const prepared =
                answered && readConnection
                  ? readConnection(this.key.prepared.environmentId)
                  : this.key.prepared;
              if (!prepared)
                throw translatableError(msg("The computer that transcribes is not connected."));
              const url = await runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(prepared), {
                signal,
              });
              signal.throwIfAborted();
              const stream = openHexLiveStream({
                url,
                clientKey: this.key.grantId,
                signal,
                canSend: this.hasAudioConsent,
                onReady: () => {
                  answered = true;
                },
                onUpdate: handlers.onUpdate,
                onError: (error) => {
                  if (answered && this.hasAudioConsent()) handlers.onError(error);
                  else void this.handleStreamError(run, error);
                },
              });
              opened.resolve();
              return stream;
            } catch (error) {
              opened.reject(error);
              throw error;
            }
          },
        });
        await opened.promise;
      };
      const openMicrophone = async () => {
        const open = async (openSignal: AbortSignal, chosenId?: string) => {
          const microphoneId = chosenId ?? (await chooseRecordingMicrophone());
          openSignal.throwIfAborted();
          return requestMicrophone(microphoneId, openSignal);
        };
        const media = await open(signal);
        if (this.run !== run || run.ending !== null) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        run.microphone = holdMicrophone({
          stream: media,
          open: (heldSignal, chosenId) => open(AbortSignal.any([signal, heldSignal]), chosenId),
          onEnded: () => {
            if (this.run === run && run.ending === null)
              void this.handleStreamError(
                run,
                new Error(mSource(msg("The microphone disconnected."))),
              );
          },
        });
      };
      await Promise.all([openStream(), openMicrophone()]);
      if (this.run !== run || run.ending !== null || !run.microphone || !run.stream) return;
      const { microphone } = run;
      const stream = run.stream;

      const context = new AudioContext();
      run.audioContext = context;
      await context.audioWorklet.addModule(workletUrl);
      abortController.signal.throwIfAborted();

      if (this.run !== run || run.ending !== null) return;

      const node = new AudioWorkletNode(context, "t3-pcm-capture", {
        channelCount: 1,
        processorOptions: {
          chunkSamples: HEX_LIVE_WORKLET_CHUNK_SAMPLES,
          unlimitedDuration: true,
          watchSilence: true,
        },
      });
      run.worklet = node;

      node.port.onmessage = ({
        data,
      }: MessageEvent<
        Float32Array<ArrayBuffer> | number | "stopped" | "limit" | MicrophoneSilenceEvent
      >) => {
        if (abortController.signal.aborted || this.run !== run) return;
        if (isMicrophoneEvent(data)) {
          if (!run.captureStopped) microphone.handle(data);
          return;
        }
        if (data === "stopped") {
          run.workletStopped?.resolve(true);
          return;
        }
        if (typeof data === "number") {
          this.publishLevel(data);
          return;
        }
        if (data === "limit") return;
        stream.feedPcm16le(float32ToPcm16Bytes(data));
        if (stream.unheardMillis() > LONGEST_OUTAGE_MS)
          void this.handleStreamError(
            run,
            translatableError(
              msg(
                "The connection was gone for ten minutes. Words you said since then are missing.",
              ),
            ),
          );
      };
      node.onprocessorerror = () => {
        void this.handleStreamError(run, new Error(mSource(msg("Microphone processing failed."))));
      };
      microphone.connect(context, node);
      node.connect(context.destination);
      await context.resume();
      abortController.signal.throwIfAborted();

      if (this.run !== run || run.ending !== null) return;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
      node.port.postMessage("start");

      this.publish({
        state: { phase: "recording", error: null, errorAction: null },
        ownerKey: run.target.ownerKey,
        recordingStartedAt: Date.now(),
        statusMessage: null,
      });
    } catch (error) {
      if (this.run !== run || run.ending === "fail") return;
      run.abortController.abort();
      run.stream?.cancel();
      run.stream = null;
      this.cleanupAudio(run);
      if (run.editorStarted) {
        const bridge = run.target.isEditorLive() ? run.target.getEditorBridge() : null;
        bridge?.cancel();
      }
      this.run = null;
      if (run.ending === "cancel") {
        this.publish(IDLE_SNAPSHOT);
        return;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : mSource(msg("Could not start Hex live dictation."));
      this.publish({
        state: {
          phase: "error",
          error: message,
          errorAction: "retry",
          errorCode: "start-failed",
        },
        ownerKey: target.ownerKey,
        recordingStartedAt: null,
        statusMessage: null,
      });
    }
  }

  private publishFinishing(run: ActiveRun, message = mSource(msg("Finishing…"))): void {
    this.publish({
      state: { phase: "transcribing", error: null, errorAction: null },
      ownerKey: run.target.ownerKey,
      recordingStartedAt: null,
      statusMessage: message,
    });
  }

  /** Stops the microphone, drains the final phrase from Hex, collapses Undo cleanly, and leaves the draft. */
  stop(): Promise<void> {
    const run = this.run;
    if (!run) return Promise.resolve();
    if (run.finishPromise) return run.finishPromise;
    if (run.ending !== null) return Promise.resolve();

    run.ending = "finish";
    const isCancelled = () => run.ending !== "finish";
    this.publishFinishing(run);

    run.finishPromise = (async () => {
      const heardAll = await this.stopCaptureGracefully(run);
      if (this.run !== run || isCancelled()) return;
      let complete = heardAll;

      let finalAdd = "";
      let lastReheard: ReadonlyArray<SpeechReheard> | undefined;
      try {
        if (run.stream) {
          const { result, missingFromMillis, error } = await run.stream.finish();
          if (this.run !== run || isCancelled()) return;
          if (!result)
            throw (
              error ??
              translatableError(msg("The voice connection closed. Already received text was kept."))
            );
          finalAdd = result.add.trim();
          if (result.unsaid) run.unsaid = true;
          lastReheard = result.reheard;
          if (missingFromMillis !== undefined) complete = false;
        }
      } catch (error) {
        // Error handler already preserved received text & cleared pendingSubmit.
        if (this.run === run) {
          await this.handleStreamError(
            run,
            error instanceof Error ? error : new Error(mSource(msg("Could not finish dictation."))),
          );
        }
        return;
      }

      if (this.run !== run || isCancelled()) return;

      if (finalAdd) run.waiting = joinText(run.waiting, finalAdd);
      run.lastTentative = "";
      run.reheard = [...run.reheard, ...this.heardAgain(run, lastReheard)];

      if (!(await this.composed(run)) || this.run !== run || isCancelled()) return;

      const generationValid = getComposerDraftGeneration(run.target.ownerKey) === run.generation;
      const unpublished = run.waiting;
      let confirmedDraftText: string | null = null;
      let writeConfirmed = false;
      let correctionState: VoiceCorrectionState = "skipped";

      if (generationValid) {
        const bridge = run.target.isEditorLive() ? run.target.getEditorBridge() : null;
        const bridgeHasActivePlugin = bridge !== null && run.editorStarted && bridge.isActive();
        if (bridge && (!run.editorStarted || bridgeHasActivePlugin)) {
          if (!run.editorStarted && unpublished) {
            run.editorStarted = bridge.start();
          }
          if (run.editorStarted && bridge.isActive()) {
            if (unpublished || run.unsaid) this.write(run, bridge);
            else bridge.reheard(run.reheard);
            const finalized = bridge.finish();
            run.publishedTentative = "";
            confirmedDraftText = finalized.text;
            writeConfirmed = true;
            writeJournal(run.target.ownerKey, null);
            const span = finalized.ranges?.length === 1 ? finalized.ranges[0] : null;
            if (complete && span && finalized.correctionId != null) {
              const correctionId = finalized.correctionId;
              const correct = run.target.correctCommittedSpan;
              run.target.onCorrectionState?.("correcting");
              try {
                correctionState = correct
                  ? ((await correct({
                      span: span.text,
                      draft: finalized.text,
                      generation: run.generation,
                      apply: (replacement, undoId, onInvalidated) => {
                        if (
                          this.run !== run ||
                          isCancelled() ||
                          getComposerDraftGeneration(run.target.ownerKey) !== run.generation ||
                          run.target.readDraftText() !== finalized.text
                        )
                          return false;
                        const live = run.target.isEditorLive()
                          ? run.target.getEditorBridge()
                          : null;
                        return (
                          live?.applyCorrection(correctionId, replacement, undoId, onInvalidated) ??
                          false
                        );
                      },
                    })) ?? "skipped")
                  : "skipped";
              } catch {
                correctionState = "failed";
              }
              if (this.run !== run || isCancelled()) return;
              run.target.onCorrectionState?.(correctionState);
            }
          } else if (!unpublished && !run.publishedTentative) {
            confirmedDraftText = run.target.readDraftText() ?? "";
            writeConfirmed = true;
            writeJournal(run.target.ownerKey, null);
          } else {
            writeConfirmed = run.target.appendStoredTail(unpublished, run.publishedTentative);
            if (writeConfirmed) {
              run.waiting = "";
              run.publishedTentative = "";
              confirmedDraftText = run.target.readDraftText();
              writeJournal(run.target.ownerKey, null);
            }
          }
        } else {
          // Editor switched away (or rebuilt without active dictation state on return):
          // reconcile any published tentative text + final tail against the stored draft.
          const needsWrite = Boolean(unpublished || run.publishedTentative);
          writeConfirmed = needsWrite
            ? run.target.appendStoredTail(unpublished, run.publishedTentative)
            : true;
          if (writeConfirmed) {
            run.waiting = "";
            run.publishedTentative = "";
            confirmedDraftText = run.target.readDraftText();
            writeJournal(run.target.ownerKey, null);
          } else if (unpublished) {
            writeJournal(run.target.ownerKey, {
              sessionId: run.sessionId,
              seq: run.lastSeq,
              generation: run.generation,
              text: unpublished,
            });
          }
        }
      } else {
        writeJournal(run.target.ownerKey, null);
      }

      // A send requested during dictation uses the committed draft after any correction.
      if (run.sendState === "draining" && confirmedDraftText !== null && writeConfirmed) {
        confirmedDraftText = run.target.readDraftText();
      }
      if (correctionState === "failed" || correctionState === "cancelled") {
        run.pendingSubmit = null;
        run.sendState = "idle";
      }
      const submit = run.pendingSubmit;
      const shouldSubmit =
        complete &&
        run.sendState === "draining" &&
        submit !== null &&
        writeConfirmed &&
        confirmedDraftText !== null &&
        getComposerDraftGeneration(run.target.ownerKey) === run.generation;

      if (shouldSubmit) {
        run.sendState = "submitted";
      }
      run.pendingSubmit = null;
      this.run = null;
      this.publish(
        complete
          ? { ...IDLE_SNAPSHOT, correctionState: this.snapshot.correctionState ?? null }
          : {
              ...IDLE_SNAPSHOT,
              state: {
                phase: "error",
                error: mSource(
                  heardAll
                    ? msg("The connection was gone for too long, so some words are missing.")
                    : msg("The microphone did not finish, so your last words may be missing."),
                ),
                errorAction: "retry",
                errorCode: "finish-failed",
              },
              ownerKey: run.target.ownerKey,
            },
      );

      if (shouldSubmit && submit && confirmedDraftText !== null) {
        submit(confirmedDraftText);
      }
    })();

    return run.finishPromise;
  }

  /** Atomic Send while dictating: closes mic, drains tail, confirms draft write, and submits once. */
  queueSubmission(ownerKey: string, submit: (text: string) => void): boolean {
    const run = this.run;
    if (!run || run.target.ownerKey !== ownerKey || run.ending === "cancel") return false;
    if (run.sendState !== "idle") return true; // Ignore duplicate Send clicks while draining/submitted.
    run.sendState = "draining";
    run.pendingSubmit = submit;
    void this.stop();
    return true;
  }

  /** Cancels active dictation: closes mic, removes only dictation-owned text, restores replaced selection. */
  cancel(): void {
    const run = this.run;
    if (!run) {
      if (this.snapshot.state.phase === "error") {
        this.publish(IDLE_SNAPSHOT);
      }
      return;
    }
    run.ending = "cancel";
    run.pendingSubmit = null;
    run.sendState = "idle";
    run.abortController.abort();
    run.stream?.cancel();
    this.cleanupAudio(run);
    if (run.editorStarted && run.target.isEditorLive()) {
      run.target.getEditorBridge()?.cancel();
    }
    writeJournal(run.target.ownerKey, null);
    this.run = null;
    this.publish(IDLE_SNAPSHOT);
  }

  /** Thread switched away: closes mic immediately and finishes draining tail to the original draft. */
  onOwnerChanged(previousOwnerKey: string): void {
    const run = this.run;
    if (!run || run.target.ownerKey !== previousOwnerKey) return;
    if (run.ending === null) {
      void this.stop();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.listeners.clear();
    this.levelListeners.clear();
  }
}

const hexSessions = new Map<HexLiveSession, number>();
const hexRegistryListeners = new Set<() => void>();

function sameHexKey(session: HexLiveSession, key: SessionKey): boolean {
  return session.key.prepared === key.prepared && session.key.grantId === key.grantId;
}

function findHexSession(key: SessionKey): HexLiveSession | null {
  for (const session of hexSessions.keys()) if (sameHexKey(session, key)) return session;
  return null;
}

function retainHexLiveSession(key: SessionKey): () => void {
  const session = findHexSession(key) ?? new HexLiveSession(key);
  hexSessions.set(session, (hexSessions.get(session) ?? 0) + 1);
  for (const listener of hexRegistryListeners) listener();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (hexSessions.get(session) ?? 1) - 1;
    if (count > 0) {
      hexSessions.set(session, count);
      return;
    }
    hexSessions.delete(session);
    session.dispose();
    for (const listener of hexRegistryListeners) listener();
  };
}

/** True while any editor's live dictation holds the microphone. */
export function hexLiveActive(): boolean {
  for (const session of hexSessions.keys())
    if (voiceInputBlocksSubmission(session.state)) return true;
  return false;
}

function subscribeHexRegistry(listener: () => void): () => void {
  hexRegistryListeners.add(listener);
  return () => hexRegistryListeners.delete(listener);
}

const noSubscription = () => () => {};

export function useRetainedHexLiveSession(input: {
  readonly enabled: boolean;
  readonly prepared: PreparedConnection | null;
  readonly grantId: string | null;
}): HexLiveSession | null {
  const { enabled, prepared, grantId } = input;
  const ready = enabled && prepared !== null && grantId !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains the shared Hex live session for this destination while mounted
  useEffect(() => {
    if (!ready || !prepared || !grantId || typeof navigator === "undefined") return;
    return retainHexLiveSession({ prepared, grantId });
  }, [ready, prepared, grantId]);
  return useSyncExternalStore(subscribeHexRegistry, () =>
    ready && prepared && grantId ? findHexSession({ prepared, grantId }) : null,
  );
}

export function useHexLiveSessionSnapshot(session: HexLiveSession | null): HexLiveSessionSnapshot {
  return useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session ? session.getSnapshot : () => IDLE_SNAPSHOT,
  );
}

export function useHexLiveSessionLevel(
  session: HexLiveSession | null,
  ownerKey: string | null,
): number {
  const owns = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    () => session !== null && ownerKey !== null && session.activeOwnerKey === ownerKey,
  );
  return useSyncExternalStore(owns && session ? session.subscribeLevel : noSubscription, () =>
    owns && session ? session.getLevel() : 0,
  );
}
