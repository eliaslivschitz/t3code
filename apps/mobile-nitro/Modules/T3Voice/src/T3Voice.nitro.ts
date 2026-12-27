import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/T3Voice";

export interface VoiceRecordingSample {
  readonly durationMillis: number;
  /** Average power in dBFS, about -160 (silence) to 0. */
  readonly metering: number;
}

/** An audio input route reported by the OS (port types match apps/mobile's microphonePriority). */
export interface VoiceAudioInput {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
}

/** Dictation for the composer: a recorder, PCM decoder and audio route picker. */
@iOS({ language: "swift", implementation: { className: "HybridT3Voice" } })
@Android({ language: "kotlin", implementation: { className: "HybridT3Voice" } })
export declare class T3Voice extends HybridObject {
  public constructor();

  supportsFloatingDictation(): boolean;
  openDictationSettings(): void;
  setDictationListener(listener: ((id: string, action: string) => void) | undefined): void;
  updateDictation(id: string, phase: string, value: string): void;

  /** `granted`, `denied` (Settings only) or `undetermined`. */
  microphonePermission(): string;
  /** Asks once; resolves whether access is granted. */
  requestMicrophonePermission(): Promise<boolean>;

  /** Activates the recording audio session so external/Bluetooth routes can be queried and selected. */
  configureRecordingSession(allowBluetooth: boolean): Promise<void>;
  /** Connected microphone inputs; on iOS, call after `configureRecordingSession` to include Bluetooth/wired routes. */
  availableInputs(): VoiceAudioInput[];
  /** Routes recording to `uid` (empty string resets to system default). */
  setPreferredInput(uid: string): Promise<void>;
  /** Keeps the display awake while recording. */
  setKeepAwake(enabled: boolean): void;

  /** Prepares a new recording file; resolves its path. */
  prepareRecording(): Promise<string>;
  /** Starts capturing into the prepared file until `stopRecording`. */
  startRecording(): void;
  stopRecording(): Promise<void>;
  /** The live recording's length and level, or `undefined` when not capturing. */
  sampleRecording(): VoiceRecordingSample | undefined;
  /** Deactivates the record session so other audio resumes. */
  releaseRecording(): Promise<void>;
  deleteRecording(path: string): void;
  /** Original recording bytes for hosts accepting the native format. */
  readRecording(path: string): Promise<ArrayBuffer>;
  /** Decodes a finished recording file into 16 kHz mono signed 16-bit little-endian PCM bytes. */
  decodeRecording(path: string): Promise<ArrayBuffer>;

  /** The user's preferred languages, most preferred first. */
  preferredLocales(): string[];
}
