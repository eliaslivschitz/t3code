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
  open: OpenCaptions,
  show: (text: string) => void,
): NativeVoiceRecorder<RecordingStatus, RecorderState> | null {
  if (!recorder.prepareVoiceMessageAsync) {
    recorder.release();
    return null;
  }
  const prepare = recorder.prepareVoiceMessageAsync.bind(recorder);
  let uri: string | null = null;
  let listener: ((status: RecordingStatus) => void) | undefined;
  let active: AbortController | null = null;
  const capture = async (controller: AbortController) => {
    const { signal } = controller;
    if (signal.aborted) return;
    let text = "";
    let stream: StepsPageStream | undefined;
    try {
      stream = open({
        signal,
        onUpdate({ add, tentative }) {
          if (signal.aborted) return;
          text = [text, add.trim()].filter(Boolean).join(" ");
          show([text, tentative.trim()].filter(Boolean).join(" "));
        },
        onError: () => controller.abort(),
      });
    } catch {
      controller.abort();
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
          controller.abort();
        }
      }
    } catch (error) {
      if (active === controller) {
        listener?.({
          id: uri ?? "",
          isFinished: true,
          hasError: true,
          error: String(error),
          url: uri,
        });
      }
    } finally {
      controller.abort();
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
      recorder.start();
      const controller = new AbortController();
      active = controller;
      void capture(controller);
    },
    async stop() {
      active?.abort();
      active = null;
      await recorder.stop();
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
