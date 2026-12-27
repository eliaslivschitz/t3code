export type HexPcmRecorderStatus = {
  readonly canRecord: boolean;
  readonly isRecording: boolean;
  readonly durationMillis: number;
  readonly metering: number;
};

export type HexPcmRecorderInput = {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
};

export type HexPcmRecorderHandle = {
  prepareToRecordAsync(): Promise<void>;
  prepareVoiceMessageAsync?(): Promise<string>;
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
