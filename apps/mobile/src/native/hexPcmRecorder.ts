export type HexPcmRecorderStatus = {
  readonly canRecord: boolean;
  readonly isRecording: boolean;
  readonly durationMillis: number;
  readonly metering: number;
  /** A phone call has the microphone, so nothing is recorded now. */
  readonly paused?: boolean;
};

export type HexPcmRecorderInput = {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
};

export type HexPcmRecorderHandle = {
  prepareToRecordAsync(): Promise<void>;
  prepareVoiceMessageAsync?(): Promise<string>;
  /** Also writes the sound to a file that stays readable if Android stops the app. */
  keepCopy?(uri: string): void;
  start(): void;
  readFrame(): Promise<Uint8Array | null>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  getStatus(): HexPcmRecorderStatus;
  getAvailableInputs(): ReadonlyArray<HexPcmRecorderInput>;
  setInput(uid: string): Promise<void>;
  cancelInputSelection(): void;
  release(): void;
};

export function hasNativeHexPcmRecorder(): boolean {
  return false;
}

export function createHexPcmRecorder(): HexPcmRecorderHandle | null {
  return null;
}
