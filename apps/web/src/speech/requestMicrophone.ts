export type MicrophoneProcessingConstraints = {
  readonly echoCancellation?: boolean;
  readonly noiseSuppression?: boolean;
  readonly autoGainControl?: boolean;
};

function audioConstraints(
  microphoneId: string,
  processing: MicrophoneProcessingConstraints | undefined,
): MediaStreamConstraints {
  const track: MediaTrackConstraints = {};
  if (processing?.echoCancellation !== undefined) {
    track.echoCancellation = processing.echoCancellation;
  }
  if (processing?.noiseSuppression !== undefined) {
    track.noiseSuppression = processing.noiseSuppression;
  }
  if (processing?.autoGainControl !== undefined) {
    track.autoGainControl = processing.autoGainControl;
  }
  const hasProcessing =
    track.echoCancellation !== undefined ||
    track.noiseSuppression !== undefined ||
    track.autoGainControl !== undefined;
  if (microphoneId) return { audio: { deviceId: { exact: microphoneId }, ...track } };
  return { audio: hasProcessing ? track : true };
}

let opened: MediaStream[] = [];
/** Whether something listens now, such as dictation. */
export const microphoneInUse = () => {
  opened = opened.filter((stream) => stream.active);
  return opened.length > 0;
};

export async function requestMicrophone(
  microphoneId: string,
  signal?: AbortSignal,
  processing?: MicrophoneProcessingConstraints,
): Promise<MediaStream> {
  const constraints = audioConstraints(microphoneId, processing);
  const open = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
      if (!microphoneId || (name !== "OverconstrainedError" && name !== "NotFoundError"))
        throw error;
      signal?.throwIfAborted();
      stream = await navigator.mediaDevices.getUserMedia(audioConstraints("", processing));
    }
    if (signal?.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
    }
    opened.push(stream);
    return stream;
  };
  try {
    return await open();
  } catch (error) {
    const desktop = window.desktopBridge;
    if (
      signal?.aborted ||
      !(error instanceof DOMException) ||
      (error.name !== "NotFoundError" && error.name !== "NotReadableError") ||
      desktop?.getClientPlatform() !== "linux" ||
      !(await desktop.restartAudioService?.().catch(() => false))
    )
      throw error;
    signal?.throwIfAborted();
    return open();
  }
}
