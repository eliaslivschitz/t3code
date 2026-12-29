import type { ThreadRecordingNotification } from "./liveDuplexAudio";
import {
  getEnvironmentSpeechStreamUrl,
  openHexLiveStream,
  type LiveDraftUpdate,
  type StepsPageStream,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { mSource as m, msg } from "gt-react-native";

import {
  createHexPcmRecorder,
  type HexPcmRecorderHandle,
  type HexPcmRecorderInput,
} from "../../native/hexPcmRecorder";
import {
  applyMobileLiveUpdate,
  cancelMobileLiveDictation,
  createMobileLiveDictationState,
  finishMobileLiveDictation,
  type MobileLiveDictationState,
  type TextSpan,
} from "./mobileLiveDictation";
import { normalizeVoiceInputDecibels, VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { clearComposerCorrectionUndo, composerCorrectionUndo } from "./composerRangeReplace";
import {
  scheduleDraftCorrection,
  type DraftCorrectionPreview,
  type DraftCorrectionState,
} from "./scheduleDraftCorrection";
import { runSpeech } from "./voiceDestination";

const VOICE_METERING_INTERVAL_MS = 80;
const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const SILENT_LEVELS: ReadonlyArray<number> = Array<number>(VOICE_WAVEFORM_SAMPLE_COUNT).fill(0);

type LiveStreamInput = {
  readonly signal: AbortSignal;
  readonly onUpdate: (update: LiveDraftUpdate) => void;
  readonly onQuietLimit: () => void;
  readonly stopOnQuiet?: boolean;
  readonly onError: (error: Error) => void;
};
export type HexLiveMobileRoute = {
  readonly canSend: () => boolean;
  /** Keeps the words out of the draft until the end. */
  readonly atOnce: boolean;
  readonly onDraft?: (sessionId: string, ownerKey: string, text: string) => void;
} & (
  | { readonly prepared: PreparedConnection; readonly open?: undefined }
  | {
      /** The computer that corrects the words. */
      readonly prepared: PreparedConnection | null;
      /** Opens the dictation somewhere else than on that computer. */
      readonly open: (input: LiveStreamInput) => StepsPageStream;
    }
);

const joined = (...parts: ReadonlyArray<string>) =>
  parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");

async function openStream(route: HexLiveMobileRoute, input: LiveStreamInput) {
  if (route.open) return route.open(input);
  const { prepared, canSend } = route;
  const url = await runSpeech(getEnvironmentSpeechStreamUrl(prepared), input.signal, canSend);
  input.signal.throwIfAborted();
  return openHexLiveStream({ ...input, url, canSend });
}

export type HexLiveMobileTarget = {
  readonly notification?: ThreadRecordingNotification | undefined;
  readonly open?: () => void;
  readonly sendAfterQuiet?: (text: string) => void;
  readonly ownerKey: string;
  readonly label?: string;
  readonly readText: () => string | null;
  readonly readSelection: () => TextSpan;
  readonly readResetGeneration: () => number;
  readonly previewDraft?: (text: string) => void;
  readonly commitDraft: (text: string, selection: TextSpan) => void;
};

export type HexLiveMobileSnapshot = {
  readonly preview?: string;
  readonly state: VoiceInputState;
  readonly ownerKey: string | null;
  readonly label: string | null;
  readonly elapsedSeconds: number;
  readonly correctionState?: DraftCorrectionState | null;
  readonly correctionOwnerKey?: string;
  readonly correctionResetGeneration?: number;
  readonly correctionPreview?: DraftCorrectionPreview;
};

export type HexLiveMobileSessionDependencies = {
  readonly getRoute: () => HexLiveMobileRoute | null;
  readonly requestPermission: () => Promise<boolean>;
  readonly configureRecording: () => Promise<() => Promise<void>>;
  readonly selectInput: (inputs: ReadonlyArray<HexPcmRecorderInput>) => string | null;
  readonly publishAudioLevels: (levels: ReadonlyArray<number>) => void;
  readonly keepAwake: () => () => void;
};

type ActiveRun = {
  readonly target: HexLiveMobileTarget;
  readonly route: HexLiveMobileRoute;
  readonly initialResetGen: number;
  readonly abortController: AbortController;
  recorder: HexPcmRecorderHandle | null;
  stream: StepsPageStream | null;
  pullPromise: Promise<void> | null;
  liveState: MobileLiveDictationState;
  quietStop: boolean;
  leftDraft: boolean;
  ending: "finish" | "cancel" | null;
  finishPromise: Promise<boolean> | null;
  failurePromise: Promise<void> | null;
  pendingSubmit: (() => void) | null;
  sendState: "idle" | "draining" | "submitted";
  releaseRecording: (() => Promise<void>) | null;
  lastSeq: number;
  sessionId: string;
  /** What came so far and waits for the end. */
  held: { readonly add: string; readonly tentative: string };
};

/**
 * Live dictation on Android: streams 100 ms 16 kHz PCM16 frames from `HexPcmRecorder` to where the
 * route transcribes them, a computer over `/ws/voice` or this phone, and updates the composer live.
 */
export class HexLiveMobileSession {
  private readonly deps: HexLiveMobileSessionDependencies;
  private run: ActiveRun | null = null;
  private snapshot: HexLiveMobileSnapshot = {
    state: IDLE_STATE,
    ownerKey: null,
    label: null,
    elapsedSeconds: 0,
  };
  private readonly listeners = new Set<() => void>();
  private audioLevels = SILENT_LEVELS;
  private releaseKeepAwake: (() => void) | null = null;
  private meteringInterval: ReturnType<typeof setInterval> | null = null;
  private openTarget?: () => void;
  private correctionToken = 0;
  private dismissedCorrectionToken: number | null = null;

  constructor(deps: HexLiveMobileSessionDependencies) {
    this.deps = deps;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): HexLiveMobileSnapshot => this.snapshot;

  get isActive(): boolean {
    return this.run !== null;
  }

  /** The dictation that runs now needs no computer to hear it. */
  get hearsHere(): boolean {
    return this.run?.route.open !== undefined;
  }

  get ownerKey(): string | null {
    return this.run?.target.ownerKey ?? this.snapshot.ownerKey;
  }

  private publish(next: HexLiveMobileSnapshot): void {
    if (next.state.phase === "idle") this.openTarget = undefined;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  private setAudioLevels(levels: ReadonlyArray<number>): void {
    this.audioLevels = levels;
    this.deps.publishAudioLevels(levels);
  }

  private startRecordingActivity(run: ActiveRun): void {
    this.releaseKeepAwake = this.deps.keepAwake();
    this.sampleRecording(run);
    this.meteringInterval = setInterval(
      () => this.sampleRecording(run),
      VOICE_METERING_INTERVAL_MS,
    );
  }

  private stopRecordingActivity(): void {
    if (this.meteringInterval !== null) clearInterval(this.meteringInterval);
    this.meteringInterval = null;
    this.releaseKeepAwake?.();
    this.releaseKeepAwake = null;
    if (this.audioLevels.some((level) => level !== 0)) {
      this.setAudioLevels(SILENT_LEVELS);
    }
  }

  private sampleRecording(run: ActiveRun): void {
    if (this.run !== run || this.snapshot.state.phase !== "recording") return;
    const status = run.recorder?.getStatus();
    if (!status?.isRecording) return;
    const level = normalizeVoiceInputDecibels(status.metering);
    if (level !== 0 || this.audioLevels.some((v) => v !== 0)) {
      this.setAudioLevels([...this.audioLevels.slice(1), level]);
    }
    // Hex Live has no 5-minute duration clamp.
    const elapsedSeconds = Math.max(0, Math.floor(status.durationMillis / 1_000));
    if (elapsedSeconds !== this.snapshot.elapsedSeconds) {
      this.publish({ ...this.snapshot, elapsedSeconds });
    }
  }

  private async releaseRunResources(run: ActiveRun, cancelRecorder: boolean): Promise<void> {
    if (this.run === run) this.stopRecordingActivity();
    const recorder = run.recorder;
    run.recorder = null;
    const releaseRecording = run.releaseRecording;
    run.releaseRecording = null;
    if (recorder) {
      try {
        if (cancelRecorder) await recorder.cancel();
      } catch {
        // Ignore cleanup errors.
      }
      try {
        recorder.release();
      } catch {
        // Ignore already-released native object.
      }
    }
    await releaseRecording?.().catch(() => {});
  }

  private handleUpdate(run: ActiveRun, update: LiveDraftUpdate): void {
    if (this.run !== run || run.ending === "cancel") return;
    if (run.sessionId && update.sessionId && update.sessionId !== run.sessionId) return;
    if (update.seq <= run.lastSeq) return;
    run.sessionId = update.sessionId;
    run.lastSeq = update.seq;
    if (run.route.atOnce) {
      run.held = { add: joined(run.held.add, update.add), tentative: update.tentative };
      // The IME can show a composing span without committing a single word of a held draft.
      const preview = joined(run.held.add, run.held.tentative);
      run.target.previewDraft?.(preview);
      this.publish({ ...this.snapshot, preview });
      return;
    }
    this.writeDraft(run, update);
  }

  private writeDraft(
    run: ActiveRun,
    update: Pick<LiveDraftUpdate, "add" | "tentative" | "unsaid">,
  ): void {
    if (run.target.readResetGeneration() !== run.initialResetGen) return;
    const currentText = run.target.readText();
    if (currentText === null) return;
    const currentSelection = run.target.readSelection();
    const applied = applyMobileLiveUpdate(
      run.liveState,
      { add: update.add, tentative: update.tentative, unsaid: update.unsaid === true },
      currentText,
      currentSelection,
    );
    run.liveState = applied.nextState;
    if (applied.changed) {
      run.target.commitDraft(applied.nextText, applied.nextSelection);
    }
  }

  private failRun(run: ActiveRun, message: string): Promise<void> | null {
    if (this.run !== run || run.ending === "cancel") return run.failurePromise;
    // Words that were heard stay, as they do when they enter one by one.
    const heard = joined(run.held.add, run.held.tentative);
    if (heard) this.writeDraft(run, { add: heard, tentative: "" });
    run.ending = "cancel";
    run.abortController.abort();
    run.stream?.cancel();
    run.stream = null;
    run.pendingSubmit = null;
    run.sendState = "idle";
    run.failurePromise = this.releaseRunResources(run, true).then(() => {
      if (this.run !== run) return;
      this.run = null;
      this.publish({
        state: {
          phase: "error",
          error: message,
          errorAction: "retry",
          errorCode: "transcription-failed",
        },
        ownerKey: run.target.ownerKey,
        label: run.target.label ?? null,
        elapsedSeconds: 0,
      });
    });
    return run.failurePromise;
  }

  async start(target: HexLiveMobileTarget): Promise<void> {
    if (this.run) return;
    const route = this.deps.getRoute();
    if (!route) return;
    const recorder = createHexPcmRecorder();
    if (!recorder) return;

    const initialText = target.readText();
    if (initialText === null) {
      recorder.release();
      return;
    }
    const initialSelection = target.readSelection();
    const abortController = new AbortController();
    const run: ActiveRun = {
      target,
      route,
      initialResetGen: target.readResetGeneration(),
      abortController,
      recorder,
      stream: null,
      pullPromise: null,
      liveState: createMobileLiveDictationState(initialText, initialSelection),
      quietStop: false,
      leftDraft: false,
      ending: null,
      finishPromise: null,
      failurePromise: null,
      pendingSubmit: null,
      sendState: "idle",
      releaseRecording: null,
      lastSeq: 0,
      sessionId: "",
      held: { add: "", tentative: "" },
    };
    this.openTarget = target.open;
    this.run = run;
    this.correctionToken += 1;
    clearComposerCorrectionUndo({ ownerKey: target.ownerKey });
    this.publish({
      state: { phase: "preparing", error: null, errorAction: null },
      ownerKey: target.ownerKey,
      label: target.label ?? null,
      elapsedSeconds: 0,
      correctionState: null,
      correctionOwnerKey: undefined,
      correctionResetGeneration: undefined,
      correctionPreview: undefined,
    });

    try {
      const granted = await this.deps.requestPermission();
      if (this.run !== run || abortController.signal.aborted) {
        await this.releaseRunResources(run, true);
        return;
      }
      if (!granted) {
        await this.releaseRunResources(run, true);
        if (this.run === run) {
          this.run = null;
          this.publish({
            state: {
              phase: "error",
              error: m(msg("Microphone access is required for dictation.")),
              errorAction: "retry",
            },
            ownerKey: target.ownerKey,
            label: target.label ?? null,
            elapsedSeconds: 0,
          });
        }
        return;
      }

      run.releaseRecording = await this.deps.configureRecording();
      if (this.run !== run || abortController.signal.aborted) {
        await this.releaseRunResources(run, true);
        return;
      }

      await recorder.prepareToRecordAsync();
      try {
        const inputs = recorder.getAvailableInputs();
        const preferredUid = this.deps.selectInput(inputs);
        if (preferredUid) {
          await recorder.setInput(preferredUid).catch(() => {
            // Fall back to default microphone if preferred headset is unavailable.
          });
        }
      } catch {
        // Ignore input enumeration errors and use default mic.
      }
      if (this.run !== run || abortController.signal.aborted) {
        await this.releaseRunResources(run, true);
        return;
      }

      if (run.ending !== null) return;
      recorder.start();
      this.publish({
        state: { phase: "recording", error: null, errorAction: null },
        ownerKey: target.ownerKey,
        label: target.label ?? null,
        elapsedSeconds: 0,
        correctionState: null,
        correctionOwnerKey: undefined,
        correctionResetGeneration: undefined,
        correctionPreview: undefined,
      });
      this.startRecordingActivity(run);

      const isCancelled = () => run.ending === "cancel";
      run.pullPromise = (async () => {
        try {
          const stream = await openStream(route, {
            signal: abortController.signal,
            onUpdate: (update) => this.handleUpdate(run, update),
            stopOnQuiet: !!target.sendAfterQuiet && !initialText && !!route.onDraft,
            onQuietLimit: () => {
              if (this.run !== run || run.ending !== null) return;
              run.quietStop = true;
              void this.stop();
            },
            onError: (error) => {
              void this.failRun(run, error.message || m(msg("Hex live dictation failed.")));
            },
          });
          if (abortController.signal.aborted || this.run !== run) return stream.cancel();
          run.stream = stream;

          for (;;) {
            if (abortController.signal.aborted || isCancelled()) break;
            const frame = await recorder.readFrame();
            if (frame === null) break;
            if (abortController.signal.aborted || isCancelled()) break;
            stream.feedPcm16le(frame);
          }
        } catch (error) {
          if (this.run === run && !isCancelled() && !abortController.signal.aborted) {
            void this.failRun(
              run,
              error instanceof Error && error.message
                ? error.message
                : m(msg("Microphone capture failed.")),
            );
          }
        }
      })();
    } catch (error) {
      if (this.run !== run) return;
      const wasCancelled = run.ending === "cancel";
      run.abortController.abort();
      run.stream?.cancel();
      run.stream = null;
      await this.releaseRunResources(run, true);
      if (this.run !== run) return;
      this.run = null;
      if (wasCancelled) {
        this.publish({ state: IDLE_STATE, ownerKey: null, label: null, elapsedSeconds: 0 });
        return;
      }
      this.publish({
        state: {
          phase: "error",
          error:
            error instanceof Error && error.message
              ? error.message
              : m(msg("Could not start Hex live dictation.")),
          errorAction: "retry",
          errorCode: "start-failed",
        },
        ownerKey: target.ownerKey,
        label: target.label ?? null,
        elapsedSeconds: 0,
        correctionState: null,
        correctionOwnerKey: undefined,
        correctionResetGeneration: undefined,
        correctionPreview: undefined,
      });
    }
  }

  /** Stops mic capture, drains queued PCM frames and Hex final tail, and finalizes the draft. */
  stop(): Promise<boolean> {
    const run = this.run;
    if (!run) return Promise.resolve(false);
    if (run.finishPromise) return run.finishPromise;
    if (run.ending === "cancel") return Promise.resolve(false);

    run.ending = "finish";
    const isCancelled = () => run.ending === "cancel" || run.abortController.signal.aborted;
    this.stopRecordingActivity();
    this.publish({
      state: { phase: "transcribing", error: null, errorAction: null },
      ...(this.snapshot.preview ? { preview: this.snapshot.preview } : {}),
      ownerKey: run.target.ownerKey,
      label: run.target.label ?? null,
      elapsedSeconds: this.snapshot.elapsedSeconds,
    });

    run.finishPromise = (async (): Promise<boolean> => {
      try {
        await run.recorder?.stop();
        await run.pullPromise;
      } catch (error) {
        if (this.run === run && !isCancelled()) {
          await this.failRun(
            run,
            error instanceof Error && error.message
              ? error.message
              : m(msg("Could not stop the microphone.")),
          );
        }
        await run.failurePromise;
        return false;
      }
      if (this.run !== run || isCancelled()) {
        await run.failurePromise;
        return false;
      }

      let finalAdd = "";
      let unsaid = false;
      let verifiedText = "";
      try {
        if (run.stream) {
          const drained = await run.stream.finish();
          run.sessionId = drained.sessionId;
          if (run.quietStop && drained.verifiedQuiet) verifiedText = drained.text;
          finalAdd = joined(run.held.add, drained.add);
          unsaid = drained.unsaid === true;
        }
      } catch (error) {
        if (this.run === run && !isCancelled()) {
          await this.failRun(
            run,
            error instanceof Error && error.message
              ? error.message
              : m(msg("Could not finish Hex live dictation.")),
          );
        }
        await run.failurePromise;
        return false;
      }

      await this.releaseRunResources(run, false);
      if (this.run !== run || isCancelled()) return false;

      let writeConfirmed = false;
      let finishedDictation: ReturnType<typeof finishMobileLiveDictation> | null = null;
      if (run.target.readResetGeneration() === run.initialResetGen) {
        const currentText = run.target.readText();
        if (currentText !== null) {
          const finished = finishMobileLiveDictation(
            run.liveState,
            finalAdd,
            currentText,
            run.target.readSelection(),
            unsaid,
          );
          finishedDictation = finished;
          if (finished.changed) {
            run.target.commitDraft(finished.nextText, finished.nextSelection);
          }
          writeConfirmed = true;
        }
      }

      let submit = run.pendingSubmit;
      let correctionState: DraftCorrectionState = "skipped";

      const { prepared } = run.route;
      if (prepared && finishedDictation && writeConfirmed) {
        const token = this.correctionToken;
        this.dismissedCorrectionToken = null;
        correctionState = await scheduleDraftCorrection({
          prepared,
          canSend: run.route.canSend,
          ownerKey: run.target.ownerKey,
          resetGeneration: run.initialResetGen,
          readResetGeneration: () => run.target.readResetGeneration(),
          text: finishedDictation.nextText,
          spans: finishedDictation.ownedSpans,
          readText: () => run.target.readText(),
          isCurrent: () =>
            this.run === run &&
            !isCancelled() &&
            this.correctionToken === token &&
            run.target.readResetGeneration() === run.initialResetGen,
          commitText: (text) => {
            if (
              this.run !== run ||
              isCancelled() ||
              this.correctionToken !== token ||
              run.target.readResetGeneration() !== run.initialResetGen ||
              run.target.readText() !== finishedDictation.nextText
            )
              return false;
            run.target.commitDraft(text, run.target.readSelection());
            return (
              this.run === run &&
              !isCancelled() &&
              run.target.readResetGeneration() === run.initialResetGen &&
              run.target.readText() === text
            );
          },
          commitUndoText: (text) => {
            if (run.target.readResetGeneration() !== run.initialResetGen) return false;
            run.target.commitDraft(text, run.target.readSelection());
            return run.target.readText() === text;
          },
          onState: (state) => {
            if (
              this.run !== run ||
              this.correctionToken !== token ||
              this.dismissedCorrectionToken === token
            )
              return;
            if (state === "skipped") {
              if (this.snapshot.correctionState === "correcting") {
                this.publish({
                  ...this.snapshot,
                  correctionState: null,
                  correctionOwnerKey: undefined,
                  correctionResetGeneration: undefined,
                  correctionPreview: undefined,
                });
              }
              return;
            }
            this.publish({
              ...this.snapshot,
              correctionState: state,
              correctionOwnerKey: run.target.ownerKey,
              correctionResetGeneration: run.initialResetGen,
            });
          },
          onApplied: (correctionPreview) => {
            if (
              this.run === run &&
              !isCancelled() &&
              this.correctionToken === token &&
              this.dismissedCorrectionToken !== token &&
              run.target.readResetGeneration() === run.initialResetGen
            ) {
              this.publish({
                ...this.snapshot,
                correctionPreview,
                correctionOwnerKey: run.target.ownerKey,
                correctionResetGeneration: run.initialResetGen,
              });
            }
          },
        });
        if (correctionState === "failed" || correctionState === "cancelled") {
          run.pendingSubmit = null;
          run.sendState = "idle";
        }
      }

      if (this.run !== run || isCancelled()) return false;
      if (
        run.route.onDraft &&
        finishedDictation?.ownedSpans.length &&
        run.target.readResetGeneration() === run.initialResetGen &&
        correctionState !== "failed" &&
        correctionState !== "cancelled"
      ) {
        const text = run.target.readText();
        if (text?.trim() && text === finishedDictation.nextText)
          run.route.onDraft(run.sessionId, run.target.ownerKey, text);
      }
      const shouldSubmit =
        correctionState !== "failed" &&
        correctionState !== "cancelled" &&
        run.sendState === "draining" &&
        run.pendingSubmit !== null &&
        writeConfirmed &&
        run.target.readResetGeneration() === run.initialResetGen;
      if (shouldSubmit) {
        submit = run.pendingSubmit;
        run.sendState = "submitted";
      } else submit = null;
      run.pendingSubmit = null;
      this.run = null;
      this.publish({
        state: IDLE_STATE,
        ownerKey: null,
        label: null,
        elapsedSeconds: 0,
        correctionState: this.snapshot.correctionState ?? null,
        correctionOwnerKey: this.snapshot.correctionOwnerKey,
        correctionResetGeneration: this.snapshot.correctionResetGeneration,
        correctionPreview: this.snapshot.correctionPreview,
      });
      if (shouldSubmit && submit) submit();
      else if (
        !run.leftDraft &&
        verifiedText.trim() &&
        run.sendState === "idle" &&
        writeConfirmed &&
        correctionState !== "failed" &&
        correctionState !== "cancelled" &&
        run.target.readResetGeneration() === run.initialResetGen &&
        run.target.readText() === verifiedText
      )
        run.target.sendAfterQuiet?.(verifiedText);
      return writeConfirmed;
    })();

    return run.finishPromise;
  }

  /** Atomic Send while dictating: drains capture + Hex WS, commits final text, then submits once. */
  queueSubmission(ownerKey: string, submit: () => void): boolean {
    const run = this.run;
    if (!run || run.target.ownerKey !== ownerKey || run.ending === "cancel") return false;
    if (run.sendState !== "idle") return true;
    run.sendState = "draining";
    run.pendingSubmit = submit;
    void this.stop();
    return true;
  }

  isSubmissionQueued(ownerKey: string): boolean {
    return this.run?.target.ownerKey === ownerKey && this.run.pendingSubmit !== null;
  }

  get notification() {
    return this.snapshot.state.phase === "recording" ? this.run?.target?.notification : undefined;
  }

  openDraft(): void {
    if (this.snapshot.ownerKey !== null) this.openTarget?.();
  }

  ownerBlurred(ownerKey: string): void {
    const run = this.run;
    if (!run || run.target.ownerKey !== ownerKey) return;
    run.leftDraft = true;
    run.pendingSubmit = null;
    run.sendState = "idle";
  }

  appMovedToBackground(keepRecording = false): void {
    if (!this.run) return;
    this.ownerBlurred(this.run.target.ownerKey);
    if (keepRecording || this.run.ending !== null) return;
    void this.stop();
  }

  dismissCorrection(ownerKey?: string | null, correctionId?: string | null): void {
    if (ownerKey != null && this.snapshot.correctionOwnerKey !== ownerKey) return;
    if (correctionId != null && this.snapshot.correctionPreview?.id !== correctionId) return;
    // Hiding the preview keeps an in-flight correction and any queued send intact.
    this.dismissedCorrectionToken = this.correctionToken;
    clearComposerCorrectionUndo({
      ownerKey: ownerKey ?? this.snapshot.correctionOwnerKey,
      correctionId: correctionId ?? undefined,
    });
    this.publish({
      ...this.snapshot,
      correctionState: null,
      correctionOwnerKey: undefined,
      correctionResetGeneration: undefined,
      correctionPreview: undefined,
    });
  }

  async undoCorrection(ownerKey: string, correctionId: string): Promise<boolean> {
    const entry = composerCorrectionUndo();
    if (
      !entry ||
      entry.ownerKey !== ownerKey ||
      entry.correctionId !== correctionId ||
      (this.snapshot.correctionResetGeneration !== undefined &&
        entry.resetGeneration !== this.snapshot.correctionResetGeneration)
    ) {
      this.dismissCorrection(ownerKey, correctionId);
      return false;
    }
    const reverted = await entry.run();
    this.dismissCorrection(ownerKey, correctionId);
    return reverted;
  }

  cancel(ownerKey?: string | null): void {
    const run = this.run;
    if (!run) {
      if (
        this.snapshot.state.phase === "error" ||
        ownerKey == null ||
        this.snapshot.correctionOwnerKey === ownerKey
      ) {
        this.correctionToken += 1;
        clearComposerCorrectionUndo({ ownerKey: ownerKey ?? undefined });
        this.publish({
          state: IDLE_STATE,
          ownerKey: null,
          label: null,
          elapsedSeconds: 0,
          correctionState: null,
          correctionOwnerKey: undefined,
          correctionResetGeneration: undefined,
          correctionPreview: undefined,
        });
      }
      return;
    }
    if (ownerKey !== undefined && ownerKey !== null && run.target.ownerKey !== ownerKey) return;
    run.ending = "cancel";
    this.correctionToken += 1;
    clearComposerCorrectionUndo({ ownerKey: run.target.ownerKey });
    run.pendingSubmit = null;
    run.sendState = "idle";
    run.abortController.abort();
    run.stream?.cancel();
    run.stream = null;

    if (run.target.readResetGeneration() === run.initialResetGen) {
      const currentText = run.target.readText();
      if (currentText !== null) {
        const reverted = cancelMobileLiveDictation(
          run.liveState,
          currentText,
          run.target.readSelection(),
        );
        if (reverted.changed) {
          run.target.commitDraft(reverted.nextText, reverted.nextSelection);
        }
      }
    }

    void this.releaseRunResources(run, true);
    this.run = null;
    this.publish({
      state: IDLE_STATE,
      ownerKey: null,
      label: null,
      elapsedSeconds: 0,
      correctionState: null,
      correctionOwnerKey: undefined,
      correctionResetGeneration: undefined,
      correctionPreview: undefined,
    });
  }

  dispose(): void {
    this.cancel();
    this.publish({
      state: IDLE_STATE,
      ownerKey: null,
      label: null,
      elapsedSeconds: 0,
      correctionState: null,
      correctionOwnerKey: undefined,
      correctionResetGeneration: undefined,
      correctionPreview: undefined,
    });
    this.listeners.clear();
  }
}
