import type { TakenPicture, ThreadRecordingNotification } from "./liveDuplexAudio";
import { RecorderSilence } from "@t3tools/client-runtime/voice-input/microphone-silence";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import {
  VoiceInputController,
  isFloatingDictation,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputControllerDependencies,
  type VoiceRecordingHandler,
  type VoiceInputPhase,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-react-native";

import {
  DictationPictures,
  type DictationPicture,
  type DictationPictureTarget,
} from "./dictationPictures";
import { normalizeVoiceInputDecibels, VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { resolvePendingDictationSend } from "./voiceInputPresentation";

const VOICE_METERING_INTERVAL_MS = 80;
/** Nobody sees the level then, but the time and a phone call still reach the notification. */
const BACKGROUND_METERING_INTERVAL_MS = 1_000;
const STORAGE_CHECK_SECONDS = 30;
export const STORAGE_LOW = msg(
  "This phone's storage is almost full, so dictation stopped. What you said is saved.",
);
const NO_SPEECH_NOTE_MS = 2_500;
const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const SILENT_LEVELS: ReadonlyArray<number> = Array<number>(VOICE_WAVEFORM_SAMPLE_COUNT).fill(0);

export type VoiceInputTarget = {
  readonly notification?: ThreadRecordingNotification | undefined;
  readonly ownerKey: string;
  readonly label?: string;
  /** Brings the draft being dictated into back on screen. */
  readonly open?: () => void;
  readonly readDraft: () => VoiceDraftSnapshot | null;
  readonly waitForDraft?: VoiceInputControllerDependencies["waitForDraft"];
  /** Editable drafts can change text during dictation, but a reset still invalidates the recording. */
  readonly readResetGeneration?: (() => number) | undefined;
  /** `pictures` are named in the text, and the draft may not have them yet. */
  readonly commitDraft: (
    ...args: [
      ...Parameters<VoiceInputControllerDependencies["commitDraft"]>,
      pictures?: ReadonlyArray<DictationPicture>,
    ]
  ) => void;
  readonly pictures?: DictationPictureTarget | null | undefined;
  readonly recordingHandler?:
    | ((
        ...args: [...Parameters<VoiceRecordingHandler>, caption?: string, previewPcm?: Uint8Array]
      ) => ReturnType<VoiceRecordingHandler>)
    | null;
};

export type VoiceInputSnapshot = {
  readonly state: VoiceInputState;
  readonly ownerKey: string | null;
  readonly label: string | null;
  readonly elapsedSeconds: number;
  readonly focusedOwners: ReadonlySet<string>;
  /** The owner waiting for a transcript or recording before sending. */
  readonly pendingSendOwnerKey: string | null;
  /** The draft already held text when this recording began, so its meter must not cover it. */
  readonly draftHadText: boolean;
  readonly rawAudio: boolean;
  readonly caption?: string | undefined;
  readonly captionUnavailable?: boolean;
  /** A phone call has the microphone. */
  readonly paused?: boolean;
  /** The microphone is on and sends nothing. The recording goes on. */
  readonly silentMicrophone?: boolean;
};

export type VoiceRecordingSample = {
  readonly durationMillis: number;
  readonly metering: number | undefined;
  readonly lastSoundMillis?: number | undefined;
  readonly paused?: boolean | undefined;
};

export type VoiceInputSessionDependencies = Omit<
  VoiceInputControllerDependencies,
  | "readDraft"
  | "waitForDraft"
  | "commitDraft"
  | "onDraftCommitted"
  | "onStateChange"
  | "getRecordingHandler"
  | "canStart"
  | "recordingParts"
> & {
  readonly canStart: (rawAudio: boolean) => boolean;
  /** Reads the live recorder, or null when it is not capturing. */
  readonly sampleRecording: () => VoiceRecordingSample | null;
  /** Levels change every metering tick, so they bypass React state. */
  readonly publishAudioLevels: (levels: ReadonlyArray<number>) => void;
  /** Holds the screen awake while recording; returns the release. */
  readonly keepAwake: () => () => void;
  readonly isStorageLow?: () => boolean;
};

export function createVoiceInputTarget(
  ownerKey: string,
  readText: () => string | null,
  commitDraft: VoiceInputTarget["commitDraft"],
  selection: VoiceDraftSnapshot["selection"] | (() => VoiceDraftSnapshot["selection"]),
): VoiceInputTarget {
  return {
    ownerKey,
    readDraft: () => {
      const text = readText();
      if (text === null) return null;
      return {
        ownerKey,
        text,
        selection: typeof selection === "function" ? selection() : selection,
      };
    },
    commitDraft,
  };
}

/**
 * The app's single voice input: it owns the controller, the recording-only
 * side effects (keep-awake, metering) and publishes what the UI renders.
 */
export class VoiceInputSession {
  readonly controller: VoiceInputController;
  private readonly dependencies: VoiceInputSessionDependencies;
  private target: VoiceInputTarget | null = null;
  private nextTranscriptId = 0;
  private transcript: {
    id: number;
    text: string;
    rebase: NonNullable<Parameters<VoiceInputTarget["commitDraft"]>[2]>;
  } | null = null;
  private startRevision: string | number | null = null;
  private pictures: DictationPictures | null = null;
  /** A recording can be let go of after another draft took over. */
  private readonly labels = new Map<string, string | null>();
  private reachedDraft = false;
  private pendingSend: {
    readonly ownerKey: string;
    readonly send: () => void;
    committed: boolean;
  } | null = null;
  private snapshot: VoiceInputSnapshot = {
    state: IDLE_STATE,
    ownerKey: null,
    label: null,
    elapsedSeconds: 0,
    focusedOwners: new Set(),
    pendingSendOwnerKey: null,
    draftHadText: false,
    rawAudio: false,
  };
  private readonly listeners = new Set<() => void>();
  private audioLevels = SILENT_LEVELS;
  private releaseKeepAwake: (() => void) | null = null;
  private meteringInterval: ReturnType<typeof setInterval> | null = null;
  private inBackground = false;
  private silence = new RecorderSilence();
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(dependencies: VoiceInputSessionDependencies) {
    this.dependencies = dependencies;
    this.controller = new VoiceInputController({
      ...dependencies,
      retryFailedRecording: true,
      preparesRetry: true,
      canStart: () => dependencies.canStart(this.snapshot.rawAudio),
      getRecordingHandler: () => {
        const handler = this.target?.recordingHandler;
        // An empty caption is deliberate. Only a missing one can be recovered from the file.
        return handler
          ? (uri, options) => {
              const caption = this.captionEdited ? "" : this.snapshot.caption;
              const pcm = this.previewPcm;
              this.previewPcm = undefined;
              return pcm ? handler(uri, options, caption, pcm) : handler(uri, options, caption);
            }
          : null;
      },
      onStateChange: (state) => this.handleStateChange(state),
      waitForDraft: (signal) => this.target?.waitForDraft?.(signal),
      readDraft: () => {
        const draft = this.target?.readDraft() ?? null;
        const revision = this.target?.readResetGeneration?.() ?? draft?.text;
        return revision === this.startRevision ? draft : null;
      },
      commitDraft: (text, selection, rebase) => {
        // Native events can outlive the hook that started the recording, including after navigation.
        if (rebase && this.target?.readResetGeneration) {
          this.transcript = { id: ++this.nextTranscriptId, text, rebase };
        }
        this.target?.commitDraft(
          text,
          selection,
          rebase,
          ...(this.pictures ? [this.pictures.list] : []),
        );
        this.pictures?.land(text);
      },
      recordingParts: () => {
        this.pictures?.forgetRemoved();
        const spoken = this.pictures?.spoken;
        return spoken?.waiting
          ? { cutsMillis: spoken.cuts(), join: (parts) => spoken.join(parts) }
          : null;
      },
      onDraftCommitted: () => {
        this.reachedDraft = true;
        if (this.pendingSend?.ownerKey === this.ownerKey) this.pendingSend.committed = true;
      },
    });
  }

  dictationEditFor(ownerKey: string | null) {
    const current = () =>
      ownerKey !== null &&
      this.ownerKey === ownerKey &&
      this.target?.readResetGeneration?.() === this.startRevision
        ? this.transcript
        : null;
    return {
      idFor: (value: string) => {
        const pending = current();
        return pending?.text === value ? pending.id : undefined;
      },
      rebase: (event: {
        value: string;
        selection: VoiceDraftSnapshot["selection"];
        dictationId?: number;
      }) => {
        const pending = current();
        if (!pending || !ownerKey) return;
        if (
          event.dictationId === undefined ||
          event.dictationId === pending.id ||
          pending.text !== this.target?.readDraft()?.text
        ) {
          this.transcript = null;
          return;
        }
        const result = pending.rebase(
          { ownerKey, text: event.value, selection: event.selection },
          "text" in event ? "paste" : undefined,
        );
        if (result.kind !== "commit") return;
        pending.text = result.text;
        return { value: result.text, selection: result.selection };
      },
    };
  }

  get ownerKey(): string | null {
    return this.target?.ownerKey ?? null;
  }

  get label(): string | null {
    return this.target?.label ?? null;
  }

  labelOf(ownerKey: string): string | null {
    return this.labels.get(ownerKey) ?? null;
  }

  get requestsBackgroundRecording() {
    return this.target?.notification !== undefined;
  }

  get notification() {
    return this.snapshot.state.phase === "recording" ? this.target?.notification : undefined;
  }

  openDraft(): void {
    this.target?.open?.();
  }

  get pictureTarget() {
    return this.target?.pictures ?? null;
  }

  /** False when no dictation takes it any more. */
  addPicture(taken: TakenPicture): boolean {
    if (!this.pictures || !this.sameDraft()) return false;
    this.pictures.add(taken, this.dependencies.sampleRecording());
    return true;
  }

  private sameDraft() {
    return (this.target?.readResetGeneration?.() ?? this.startRevision) === this.startRevision;
  }

  releasePicture(picture: string, atMillis: number): void {
    this.pictures?.release(picture, atMillis, this.dependencies.sampleRecording());
  }

  /** Pictures without a place among the words still reach the draft they were taken for. */
  private settlePictures(cancelled: boolean): void {
    const { pictures, target } = this;
    this.pictures = null;
    if (!pictures) return;
    if (cancelled) return pictures.discard();
    pictures.forgetRemoved();
    const rest = this.snapshot.rawAudio ? pictures.restWithTimes() : pictures.rest();
    if (!rest) return;
    const draft = target?.readDraft();
    if (!draft || !this.sameDraft()) return;
    const text = `${draft.text}${/\S$/.test(draft.text) ? " " : ""}${rest} `;
    target?.commitDraft(text, { start: text.length, end: text.length }, undefined, pictures.list);
  }

  private captionEdited = false;
  private previewPcm: Uint8Array | undefined;

  keepPreview(pcm: Uint8Array) {
    if (this.snapshot.rawAudio) this.previewPcm = pcm;
  }

  editCaption(owner: string) {
    if (this.ownerKey !== owner || !this.snapshot.rawAudio) return;
    this.captionEdited = true;
    this.publish({ ...this.snapshot, caption: undefined });
  }

  captionUnavailable() {
    if (!this.captionEdited && this.snapshot.rawAudio)
      this.publish({ ...this.snapshot, captionUnavailable: true });
  }

  showCaption(caption: string) {
    if (
      !this.captionEdited &&
      this.snapshot.rawAudio &&
      (this.snapshot.state.phase === "recording" || this.snapshot.state.phase === "transcribing") &&
      caption !== this.snapshot.caption
    ) {
      this.publish({ ...this.snapshot, caption });
    }
  }

  appMovedToBackground(keepRecording = false) {
    if (this.pendingSend) {
      this.pendingSend = null;
      this.publish({ ...this.snapshot, pendingSendOwnerKey: null });
    }
    const recording = this.snapshot.state.phase === "recording";
    if (keepRecording && recording) return;
    // Android gives the microphone only to an app with a notification. What was said still counts.
    return recording ? this.controller.stop() : this.controller.appMovedToBackground();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): VoiceInputSnapshot => this.snapshot;

  setOwnerFocused(ownerKey: string, focused: boolean): void {
    // A draft the user left never sends on its own; its transcript still lands in it.
    const dropsSend = !focused && this.pendingSend?.ownerKey === ownerKey;
    if (dropsSend) this.pendingSend = null;
    if (this.snapshot.focusedOwners.has(ownerKey) === focused && !dropsSend) return;
    const focusedOwners = new Set(this.snapshot.focusedOwners);
    if (focused) focusedOwners.add(ownerKey);
    else focusedOwners.delete(ownerKey);
    this.publish({
      ...this.snapshot,
      focusedOwners,
      pendingSendOwnerKey: this.pendingSend?.ownerKey ?? null,
    });
  }

  cancel(ownerKey: string | null): void {
    if (ownerKey !== null && this.ownerKey === ownerKey) this.controller.cancel();
  }

  // The first visible note starts the deadline. Moving between the composer and pill
  // must not restart it or announce the same result twice.
  showSilenceNote(): boolean {
    const { state } = this.snapshot;
    if (state.errorCode !== "no-speech" || this.silenceTimer !== undefined) return false;
    this.silenceTimer = setTimeout(() => {
      if (this.snapshot.state === state) this.controller.cancel();
    }, NO_SPEECH_NOTE_MS);
    return true;
  }

  retry(): Promise<void> {
    // A fresh recording needs the composer's current model and attachment limits.
    if (!this.target || this.target.recordingHandler || this.snapshot.state.phase !== "error")
      return Promise.resolve();
    return this.start(this.target);
  }

  /** Finish recording and send once the audio or transcript is in the owner's draft. */
  queueSend(ownerKey: string, send: () => void): boolean {
    const phase = this.controller.currentState.phase;
    if (
      this.ownerKey !== ownerKey ||
      this.pendingSend !== null ||
      (phase !== "recording" && phase !== "transcribing" && phase !== "post-processing")
    ) {
      return false;
    }
    this.pendingSend = { ownerKey, send, committed: false };
    this.publish({ ...this.snapshot, pendingSendOwnerKey: ownerKey });
    if (phase === "recording") void this.controller.stop();
    return true;
  }

  /** Puts a recording that never reached this draft into it now. */
  startFromRecording(target: VoiceInputTarget, uri: string, fromMillis: number): boolean {
    if (
      !this.dependencies.canStart(Boolean(target.recordingHandler)) ||
      voiceInputBlocksSubmission(this.controller.currentState)
    )
      return false;
    void this.start(target, () => this.controller.startFromRecording(uri, fromMillis));
    return true;
  }

  start(
    target: VoiceInputTarget,
    begin: () => Promise<void> = () => this.controller.start(),
  ): Promise<void> {
    const rawAudio = Boolean(target.recordingHandler);
    if (!this.dependencies.canStart(rawAudio)) return Promise.resolve();
    if (voiceInputBlocksSubmission(this.controller.currentState)) return Promise.resolve();
    this.pendingSend = null;
    this.transcript = null;
    this.target = target;
    this.labels.set(target.ownerKey, target.label ?? null);
    this.pictures = target.pictures ? new DictationPictures(target.pictures) : null;
    this.reachedDraft = false;
    this.captionEdited = false;
    this.previewPcm = undefined;
    const draft = target.readDraft();
    this.startRevision = target.readResetGeneration?.() ?? draft?.text ?? null;
    this.publish({
      ...this.snapshot,
      rawAudio,
      caption: undefined,
      captionUnavailable: false,
      paused: false,
      draftHadText: (draft?.text.trim().length ?? 0) > 0,
    });
    return begin();
  }

  dispose(): void {
    clearTimeout(this.silenceTimer);
    this.pendingSend = null;
    this.settlePictures(false);
    this.controller.dispose();
    this.stopRecordingActivity();
    this.listeners.clear();
  }

  private handleStateChange(state: VoiceInputState): void {
    if (this.silenceTimer !== undefined && this.snapshot.state !== state) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = undefined;
    }
    if (state.phase === "error" || state.phase === "idle")
      this.settlePictures(state.phase === "idle" && !this.reachedDraft);
    const previousPhase = this.snapshot.state.phase;
    let elapsedSeconds = this.snapshot.elapsedSeconds;
    if (state.phase !== previousPhase) {
      if (previousPhase === "recording") this.stopRecordingActivity();
      if (capturesAudio(state.phase)) {
        if (this.audioLevels.some((level) => level !== 0)) this.setAudioLevels(SILENT_LEVELS);
        elapsedSeconds = 0;
      }
    }
    const pendingSend = this.pendingSend;
    const sendStep = pendingSend
      ? resolvePendingDictationSend({
          phase: state.phase,
          committed: pendingSend.committed,
          sameOwner: pendingSend.ownerKey === this.ownerKey,
        })
      : null;
    if (sendStep === "send" || sendStep === "clear") this.pendingSend = null;
    if (
      state.phase === "idle" &&
      (this.target?.recordingHandler || isFloatingDictation(this.target?.ownerKey))
    ) {
      this.target = null;
      this.previewPcm = undefined;
      this.transcript = null;
    }
    this.publish({
      ...this.snapshot,
      state,
      rawAudio: Boolean(this.target?.recordingHandler),
      caption:
        state.phase === "recording" || state.phase === "transcribing"
          ? this.snapshot.caption
          : undefined,
      ownerKey: this.ownerKey,
      label: this.label,
      elapsedSeconds,
      silentMicrophone: false,
      pendingSendOwnerKey: this.pendingSend?.ownerKey ?? null,
    });
    if (sendStep === "send") pendingSend?.send();
    if (state.phase === "recording" && previousPhase !== "recording") {
      this.startRecordingActivity();
    }
  }

  private startRecordingActivity(): void {
    this.releaseKeepAwake = this.dependencies.keepAwake();
    // One recording is one file, and it is transcribed at the end, so the microphone stays as it is.
    this.silence = new RecorderSilence();
    this.sampleRecording();
    this.meter();
  }

  private meter(): void {
    if (this.meteringInterval !== null) clearInterval(this.meteringInterval);
    this.meteringInterval = setInterval(
      () => this.sampleRecording(),
      this.inBackground ? BACKGROUND_METERING_INTERVAL_MS : VOICE_METERING_INTERVAL_MS,
    );
  }

  setInBackground(inBackground: boolean): void {
    if (this.inBackground === inBackground) return;
    this.inBackground = inBackground;
    if (this.meteringInterval !== null) this.meter();
  }

  private stopRecordingActivity(): void {
    if (this.meteringInterval !== null) clearInterval(this.meteringInterval);
    this.meteringInterval = null;
    this.releaseKeepAwake?.();
    this.releaseKeepAwake = null;
  }

  private sampleRecording(): void {
    if (this.controller.currentState.phase !== "recording") return;
    const sample = this.dependencies.sampleRecording();
    if (!sample) return;

    const level = normalizeVoiceInputDecibels(sample.metering);
    if (level !== 0 || this.audioLevels.some((sample) => sample !== 0)) {
      this.setAudioLevels([...this.audioLevels.slice(1), level]);
    }

    const elapsedSeconds = Math.max(0, Math.floor(sample.durationMillis / 1_000));
    const paused = sample.paused === true;
    const silentMicrophone = this.silence.look(sample, performance.now());
    if (
      silentMicrophone !== (this.snapshot.silentMicrophone === true) ||
      elapsedSeconds !== this.snapshot.elapsedSeconds ||
      paused !== (this.snapshot.paused === true)
    ) {
      this.publish({ ...this.snapshot, elapsedSeconds, paused, silentMicrophone });
      if (elapsedSeconds % STORAGE_CHECK_SECONDS === 1 && this.dependencies.isStorageLow?.())
        void this.controller.interruptRecording(translatableMessage(STORAGE_LOW));
    }
  }

  private setAudioLevels(levels: ReadonlyArray<number>): void {
    this.audioLevels = levels;
    this.dependencies.publishAudioLevels(levels);
  }

  private publish(snapshot: VoiceInputSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}

function capturesAudio(phase: VoiceInputPhase): boolean {
  return phase === "preparing" || phase === "recording";
}
