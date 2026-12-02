import { requireOptionalNativeModule } from "expo";
import type { HexPcmRecorderHandle } from "./hexPcmRecorder";

export type {
  HexPcmRecorderHandle,
  HexPcmRecorderInput,
  HexPcmRecorderStatus,
} from "./hexPcmRecorder";

type HexPcmNativeModule = {
  readonly HexPcmRecorder?: new () => HexPcmRecorderHandle;
};

const native = requireOptionalNativeModule<HexPcmNativeModule>("T3VoiceTranscription");

export function hasNativeHexPcmRecorder(): boolean {
  return typeof native?.HexPcmRecorder === "function";
}

export function createHexPcmRecorder(): HexPcmRecorderHandle | null {
  return typeof native?.HexPcmRecorder === "function" ? new native.HexPcmRecorder() : null;
}
