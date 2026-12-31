import type { RecorderState, RecordingStatus } from "expo-audio";
import type { LiveDraftUpdate, StepsPageStream } from "@t3tools/client-runtime/voice-input";
import type { HexPcmRecorderHandle } from "../../native/hexPcmRecorder";
import type { NativeVoiceRecorder } from "./lazyVoiceRecorder";

type OpenCaptions = (options: {
  signal: AbortSignal;
  onUpdate: (update: LiveDraftUpdate) => void;
  onError: () => void;
}) => StepsPageStream;

/** The native recorder owns the M4A independently of the best-effort local caption. */
export function voiceMessageRecorder(
  recorder: HexPcmRecorderHandle,
  open?: OpenCaptions,
  show?: (text: string) => void,
  unavailable?: () => void,
  preview?: (pcm: Uint8Array) => void,
  beforeStart?: (uri: string) => void,
): NativeVoiceRecorder<
  RecordingStatus,
  RecorderState & { readonly paused?: boolean; readonly lastSoundMillis?: number }
> | null {
  if (!recorder.prepareVoiceMessageAsync) {
    recorder.release();
    return null;
  }
  const prepare = recorder.prepareVoiceMessageAsync.bind(recorder);
  let uri: string | null = null;
  let listener: ((status: RecordingStatus) => void) | undefined;
  let active: AbortController | null = null;
  let reading: Promise<void> | undefined;
  const capture = async (controller: AbortController) => {
    const { signal } = controller;
    if (signal.aborted) return;
    let text = "";
    const failed = () => {
      if (!signal.aborted && active === controller) unavailable?.();
      controller.abort();
    };
    let stream: StepsPageStream | undefined;
    try {
      stream = open?.({
        signal,
        onUpdate({ add, tentative }) {
          if (signal.aborted) return;
          text = [text, add.trim()].filter(Boolean).join(" ");
          show?.([text, tentative.trim()].filter(Boolean).join(" "));
        },
        onError: failed,
      });
    } catch {
      failed();
    }
    try {
      // Keep listening for native recording failures even if local recognition failed.
      while (active === controller) {
        const frame = await recorder.readFrame();
        if (!frame) break;
        if (!stream || signal.aborted) continue;
        try {
          stream.feedPcm16le(frame);
        } catch {
          failed();
        }
      }
    } catch (error) {
      controller.abort();
      if (active === controller) {
        listener?.({
          id: uri ?? "",
          isFinished: true,
          hasError: true,
          error: String(error),
          url: uri,
        });
      }
      return;
    }
    // stop() closes the native queue after the last PCM frame. Drain it before
    // asking for the final words, including utterances shorter than one chunk.
    if (stream && !signal.aborted && active === controller) {
      try {
        const result = await stream.finish();
        if (!signal.aborted && active === controller) {
          show?.(result.text);
          if (result.previewPcm) preview?.(result.previewPcm);
        }
      } catch {
        // The audio file is independent of the local caption.
      }
    }
  };
  return {
    get uri() {
      return uri;
    },
    async prepareToRecordAsync() {
      active?.abort();
      uri = null;
      uri = await prepare();
    },
    record() {
      if (uri) beforeStart?.(uri);
      recorder.start();
      const controller = new AbortController();
      active = controller;
      reading = capture(controller);
    },
    async stop() {
      const controller = active;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await recorder.stop();
        if (controller && active === controller && !controller.signal.aborted) {
          // A slow model must never prevent the recording from being attached.
          const limit = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2500);
          });
          await Promise.race([reading, limit]);
        }
      } finally {
        clearTimeout(timer);
        controller?.abort();
        if (active === controller) {
          active = null;
          reading = undefined;
        }
      }
    },
    getStatus: () => ({
      ...recorder.getStatus(),
      url: uri,
      fileSize: 0,
      mediaServicesDidReset: false,
    }),
    addListener(_event, notify) {
      listener = notify;
      return {
        remove: () => {
          listener = undefined;
        },
      };
    },
    getAvailableInputs: () => recorder.getAvailableInputs(),
    setInput: (uid) => recorder.setInput(uid),
    cancelInputSelection: () => recorder.cancelInputSelection(),
    release() {
      active?.abort();
      active = null;
      recorder.release();
    },
  };
}
